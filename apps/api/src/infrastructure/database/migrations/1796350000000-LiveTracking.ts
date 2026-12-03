import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Consented live tracking for one viewing. Satisfies: TRK-016 to TRK-042,
 * DAT-002. Evidence: INV-C1 to INV-C10. ADR-0003.
 *
 * The schema makes the safe behaviour the only one:
 *
 * - one open session per viewing, and a session that has ended never resumes;
 * - consent belongs to exactly one session, must have been affirmed, and
 *   once revoked stays revoked (TRK-018, INV-C1);
 * - a sample is refused by the database itself unless its session is live,
 *   its consent unrevoked and unexpired at the moment it arrives, so no path
 *   through the code, however careless, records a position after any of the
 *   seven causes has ended the session (INV-C8);
 * - a sample is never changed, and a sample's sequence is used once;
 * - every read of a position is logged, and the log outlives the samples it
 *   describes, so it names a sample without referencing it (TRK-040).
 *
 * Samples carry no organization column: they are reached only through a
 * session the caller was authorized for, and never by any scoped query.
 */
export class LiveTracking1796350000000 implements MigrationInterface {
  name = 'LiveTracking1796350000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE tracking_sessions (
        id                    uuid         PRIMARY KEY,
        organization_id       uuid         NOT NULL REFERENCES organizations (id),
        viewing_id            uuid         NOT NULL REFERENCES viewings (id),
        sharer_user_id        uuid         NOT NULL REFERENCES users (id),
        requested_by          uuid         NOT NULL REFERENCES users (id),
        status                text         NOT NULL,
        expires_at            timestamptz,
        last_sequence         integer      NOT NULL DEFAULT 0,
        last_recorded_at      timestamptz,
        declined_at           timestamptz,
        terminated_at         timestamptz,
        termination_cause     text,
        samples_purged_at     timestamptz,
        samples_purged_count  integer,
        created_at            timestamptz  NOT NULL,
        updated_at            timestamptz  NOT NULL,
        CONSTRAINT tracking_sessions_status_valid
          CHECK (status IN ('requested', 'consented', 'active', 'terminated', 'declined')),
        CONSTRAINT tracking_sessions_cause_valid CHECK (termination_cause IS NULL OR termination_cause IN (
          'consent_revoked', 'expired', 'task_completed', 'task_cancelled', 'reassigned',
          'account_suspended', 'organization_suspended'
        )),
        CONSTRAINT tracking_sessions_terminated_has_cause CHECK (
          (status = 'terminated') = (terminated_at IS NOT NULL AND termination_cause IS NOT NULL)
        ),
        CONSTRAINT tracking_sessions_declined_recorded CHECK ((status = 'declined') = (declined_at IS NOT NULL)),
        CONSTRAINT tracking_sessions_live_has_expiry
          CHECK (status NOT IN ('consented', 'active') OR expires_at IS NOT NULL),
        CONSTRAINT tracking_sessions_sequence_valid CHECK (last_sequence >= 0),
        CONSTRAINT tracking_sessions_purge_after_end CHECK (
          samples_purged_at IS NULL OR status IN ('terminated', 'declined')
        ),
        CONSTRAINT tracking_sessions_purge_counted
          CHECK ((samples_purged_at IS NULL) = (samples_purged_count IS NULL))
      )
    `);
    // TRK-016: a session exists for one task, and a task has one open session.
    await queryRunner.query(`
      CREATE UNIQUE INDEX tracking_sessions_one_open_per_viewing ON tracking_sessions (viewing_id)
        WHERE status IN ('requested', 'consented', 'active')
    `);
    await queryRunner.query(
      `CREATE INDEX tracking_sessions_organization_idx ON tracking_sessions (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_sessions_viewing_idx ON tracking_sessions (viewing_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_sessions_sharer_idx ON tracking_sessions (sharer_user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_sessions_requested_by_idx ON tracking_sessions (requested_by)`,
    );
    await queryRunner.query(`
      CREATE INDEX tracking_sessions_live_expiry_idx ON tracking_sessions (expires_at)
        WHERE status IN ('consented', 'active')
    `);
    await queryRunner.query(`
      CREATE INDEX tracking_sessions_purge_due_idx ON tracking_sessions (terminated_at)
        WHERE samples_purged_at IS NULL AND status IN ('terminated', 'declined')
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_tracking_sessions_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a tracking session is kept, without location, after it ends'
            USING ERRCODE = '0A000';
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.viewing_id <> OLD.viewing_id OR NEW.sharer_user_id <> OLD.sharer_user_id
           OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'a tracking session''s parties never change' USING ERRCODE = '0A000';
        END IF;
        -- INV-C: an ended session never resumes, and how it ended never changes.
        IF OLD.status IN ('terminated', 'declined') AND (
             NEW.status <> OLD.status
             OR NEW.terminated_at IS DISTINCT FROM OLD.terminated_at
             OR NEW.termination_cause IS DISTINCT FROM OLD.termination_cause
             OR NEW.declined_at IS DISTINCT FROM OLD.declined_at
             OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
             OR NEW.last_sequence <> OLD.last_sequence) THEN
          RAISE EXCEPTION 'an ended tracking session never resumes' USING ERRCODE = '0A000';
        END IF;
        IF OLD.samples_purged_at IS NOT NULL AND (
             NEW.samples_purged_at IS DISTINCT FROM OLD.samples_purged_at
             OR NEW.samples_purged_count IS DISTINCT FROM OLD.samples_purged_count) THEN
          RAISE EXCEPTION 'a purge is recorded once' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER tracking_sessions_guarded BEFORE UPDATE OR DELETE ON tracking_sessions
        FOR EACH ROW EXECUTE FUNCTION pmtp_tracking_sessions_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE tracking_consents (
        id                 uuid         PRIMARY KEY,
        organization_id    uuid         NOT NULL REFERENCES organizations (id),
        session_id         uuid         NOT NULL REFERENCES tracking_sessions (id),
        granted_by         uuid         NOT NULL REFERENCES users (id),
        purpose            text         NOT NULL,
        recipients         uuid[]       NOT NULL,
        capture_mechanism  text         NOT NULL,
        affirmed           boolean      NOT NULL,
        granted_at         timestamptz  NOT NULL,
        expires_at         timestamptz  NOT NULL,
        revoked_at         timestamptz,
        revoked_by         uuid         REFERENCES users (id),
        -- TRK-018: one consent, for one session; it never carries to another.
        CONSTRAINT tracking_consents_one_per_session UNIQUE (session_id),
        CONSTRAINT tracking_consents_purpose_valid CHECK (purpose IN ('viewing_journey')),
        CONSTRAINT tracking_consents_mechanism_valid CHECK (capture_mechanism IN ('in_app_affirmation')),
        -- Never implied: a consent row can only record an affirmative act.
        CONSTRAINT tracking_consents_affirmed CHECK (affirmed),
        CONSTRAINT tracking_consents_named_recipients
          CHECK (cardinality(recipients) BETWEEN 1 AND 10 AND array_position(recipients, NULL) IS NULL),
        CONSTRAINT tracking_consents_expiry_after_grant CHECK (expires_at > granted_at),
        CONSTRAINT tracking_consents_revocation_complete
          CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX tracking_consents_organization_idx ON tracking_consents (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_consents_granted_by_idx ON tracking_consents (granted_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_consents_revoked_by_idx ON tracking_consents (revoked_by)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_tracking_consents_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a consent record is kept' USING ERRCODE = '0A000';
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.session_id <> OLD.session_id OR NEW.granted_by <> OLD.granted_by
           OR NEW.purpose <> OLD.purpose OR NEW.recipients <> OLD.recipients
           OR NEW.capture_mechanism <> OLD.capture_mechanism OR NEW.affirmed <> OLD.affirmed
           OR NEW.granted_at <> OLD.granted_at OR NEW.expires_at <> OLD.expires_at THEN
          RAISE EXCEPTION 'a consent is never amended; only revoked' USING ERRCODE = '0A000';
        END IF;
        IF OLD.revoked_at IS NOT NULL AND (
             NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
             OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by) THEN
          RAISE EXCEPTION 'a revoked consent stays revoked' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER tracking_consents_guarded BEFORE UPDATE OR DELETE ON tracking_consents
        FOR EACH ROW EXECUTE FUNCTION pmtp_tracking_consents_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE tracking_samples (
        id               uuid          PRIMARY KEY,
        session_id       uuid          NOT NULL REFERENCES tracking_sessions (id),
        sequence         integer       NOT NULL,
        latitude         numeric(9,6)  NOT NULL,
        longitude        numeric(9,6)  NOT NULL,
        accuracy_metres  numeric(8,2)  NOT NULL,
        recorded_at      timestamptz   NOT NULL,
        received_at      timestamptz   NOT NULL,
        CONSTRAINT tracking_samples_sequence_once UNIQUE (session_id, sequence),
        CONSTRAINT tracking_samples_sequence_positive CHECK (sequence >= 1),
        CONSTRAINT tracking_samples_latitude_valid CHECK (latitude BETWEEN -90 AND 90),
        CONSTRAINT tracking_samples_longitude_valid CHECK (longitude BETWEEN -180 AND 180),
        CONSTRAINT tracking_samples_accuracy_positive CHECK (accuracy_metres > 0)
      )
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_tracking_samples_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        live boolean;
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          RAISE EXCEPTION 'a location sample is never changed' USING ERRCODE = '0A000';
        END IF;
        -- INV-C8: only a live session, under an unrevoked, unexpired consent,
        -- takes a sample. Shares the session row, so a termination committing
        -- at the same moment is either seen here or waits for this insert.
        SELECT true INTO live
          FROM tracking_sessions s
          JOIN tracking_consents c ON c.session_id = s.id
         WHERE s.id = NEW.session_id
           AND s.status IN ('consented', 'active')
           AND s.expires_at > NEW.received_at
           AND c.revoked_at IS NULL
           AND c.expires_at > NEW.received_at
           FOR SHARE OF s;
        IF live IS NULL THEN
          RAISE EXCEPTION 'the tracking session is not live; the sample is refused'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'tracking_samples_session_live';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER tracking_samples_guarded BEFORE INSERT OR UPDATE ON tracking_samples
        FOR EACH ROW EXECUTE FUNCTION pmtp_tracking_samples_guard()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE tracking_samples IS
        'Raw precise positions. Hard-deleted 24 hours after their session ends, by a recorded job (TRK-037, TRK-038). Never in a log, an event or another table.'
    `);

    await queryRunner.query(`
      CREATE TABLE tracking_access_log (
        id                uuid         PRIMARY KEY,
        session_id        uuid         NOT NULL REFERENCES tracking_sessions (id),
        accessor_user_id  uuid         NOT NULL REFERENCES users (id),
        access_kind       text         NOT NULL,
        sample_id         uuid         NOT NULL,
        accessed_at       timestamptz  NOT NULL,
        CONSTRAINT tracking_access_log_kind_valid
          CHECK (access_kind IN ('session_read', 'stream_delivery'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX tracking_access_log_session_idx ON tracking_access_log (session_id, accessed_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX tracking_access_log_accessor_idx ON tracking_access_log (accessor_user_id)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER tracking_access_log_append_only BEFORE UPDATE OR DELETE ON tracking_access_log
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE tracking_access_log IS
        'Every read of a position: who, which session, which sample, when. Outlives the samples (TRK-040), so sample_id names one without referencing it.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS tracking_access_log`);
    await queryRunner.query(`DROP TABLE IF EXISTS tracking_samples`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_tracking_samples_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS tracking_consents`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_tracking_consents_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS tracking_sessions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_tracking_sessions_guard()`);
  }
}
