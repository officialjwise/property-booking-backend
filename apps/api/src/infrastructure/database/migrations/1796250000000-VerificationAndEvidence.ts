import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Verification cases, their evidence and decisions, the log of every link
 * issued to an evidence file, advisory pre-checks, and the record of
 * scheduled job runs.
 *
 * Satisfies: TRU-001 to TRU-021, ADM-006 to ADM-011, and the recorded runs
 * that bound expiry detection for INV-D2 and INV-D3.
 */
export class VerificationAndEvidence1796250000000 implements MigrationInterface {
  name = 'VerificationAndEvidence1796250000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* -------------------------------------------------------------- job_runs */

    // TRU-013, INV-D2, INV-D3: a scheduled job that fails quietly is a stale
    // approval or mandate left in force. Every run is recorded with what it
    // examined and changed, so its absence or failure is visible.
    await queryRunner.query(`
      CREATE TABLE job_runs (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        job          text        NOT NULL,
        started_at   timestamptz NOT NULL,
        finished_at  timestamptz NULL,
        outcome      text        NOT NULL DEFAULT 'running',
        examined     integer     NOT NULL DEFAULT 0,
        affected     integer     NOT NULL DEFAULT 0,
        error        text        NULL,
        CONSTRAINT job_runs_outcome_valid CHECK (outcome IN ('running', 'succeeded', 'failed')),
        CONSTRAINT job_runs_finished_when_done
          CHECK ((outcome = 'running') = (finished_at IS NULL)),
        CONSTRAINT job_runs_counts_non_negative CHECK (examined >= 0 AND affected >= 0)
      );
    `);
    await queryRunner.query(`CREATE INDEX job_runs_job_idx ON job_runs (job, started_at DESC)`);

    /* ---------------------------------------------------- verification_cases */

    await queryRunner.query(`
      CREATE TABLE verification_cases (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        subject_type     text        NOT NULL,
        subject_id       uuid        NOT NULL,
        status           text        NOT NULL DEFAULT 'draft',
        level            text        NULL,
        opened_by        uuid        NULL REFERENCES users (id),
        opened_at        timestamptz NOT NULL,
        submitted_at     timestamptz NULL,
        decided_at       timestamptz NULL,
        valid_from       timestamptz NULL,
        valid_until      timestamptz NULL,
        decision_reason  text        NULL,
        claimed_by       uuid        NULL REFERENCES users (id),
        claimed_until    timestamptz NULL,
        updated_at       timestamptz NOT NULL,
        CONSTRAINT verification_cases_subject_type_valid
          CHECK (subject_type IN ('individual_identity', 'organization_legal', 'agency_licence',
                                  'property_authority', 'payout_beneficiary')),
        CONSTRAINT verification_cases_status_valid
          CHECK (status IN ('draft', 'submitted', 'in_review', 'more_information_requested',
                            'approved', 'rejected', 'expired')),
        CONSTRAINT verification_cases_level_valid
          CHECK (level IS NULL OR level IN ('documents_examined', 'confirmed_with_issuer')),
        -- TRU-004: an approval always carries its validity period.
        CONSTRAINT verification_cases_approval_has_validity
          CHECK (status NOT IN ('approved', 'expired') OR (level IS NOT NULL
            AND valid_from IS NOT NULL AND valid_until IS NOT NULL AND valid_until > valid_from)),
        CONSTRAINT verification_cases_claim_consistent
          CHECK ((claimed_by IS NULL) = (claimed_until IS NULL)),
        -- ADM-007: only work waiting for an officer can be claimed.
        CONSTRAINT verification_cases_claim_only_in_queue
          CHECK (claimed_by IS NULL OR status IN ('submitted', 'in_review'))
      );
    `);
    // TRU-006: two cases of the same type cannot be open for one subject.
    await queryRunner.query(`
      CREATE UNIQUE INDEX verification_cases_one_open_uniq
        ON verification_cases (subject_type, subject_id)
        WHERE status IN ('draft', 'submitted', 'in_review', 'more_information_requested');
    `);
    await queryRunner.query(`
      CREATE INDEX verification_cases_organization_idx
        ON verification_cases (organization_id, opened_at DESC, id DESC);
    `);
    // The officers' queue: oldest submission first (ADM-006).
    await queryRunner.query(`
      CREATE INDEX verification_cases_queue_idx ON verification_cases (submitted_at, id)
        WHERE status IN ('submitted', 'in_review');
    `);
    // The expiry sweep (TRU-004) and "is this subject verified now".
    await queryRunner.query(`
      CREATE INDEX verification_cases_approved_until_idx ON verification_cases (valid_until)
        WHERE status = 'approved';
    `);
    await queryRunner.query(`
      CREATE INDEX verification_cases_subject_idx
        ON verification_cases (subject_type, subject_id, decided_at DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_cases_opened_by_idx ON verification_cases (opened_by)
        WHERE opened_by IS NOT NULL;
    `);
    await queryRunner.query(`
      CREATE INDEX verification_cases_claimed_by_idx ON verification_cases (claimed_by)
        WHERE claimed_by IS NOT NULL;
    `);

    /* ----------------------------------------- verification_case_transitions */

    // TRU-003: every transition, with actor and reason. Append-only.
    await queryRunner.query(`
      CREATE TABLE verification_case_transitions (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id          uuid        NOT NULL REFERENCES verification_cases (id),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        from_status      text        NULL,
        to_status        text        NOT NULL,
        actor_type       text        NOT NULL,
        actor_id         uuid        NULL REFERENCES users (id),
        reason           text        NULL,
        occurred_at      timestamptz NOT NULL,
        -- Insertion order: transitions in one transaction share an instant.
        sequence         bigint      GENERATED ALWAYS AS IDENTITY,
        CONSTRAINT verification_case_transitions_actor_valid
          CHECK (actor_type IN ('user', 'system')
            AND (actor_type = 'system') = (actor_id IS NULL))
      );
    `);
    await queryRunner.query(`
      CREATE INDEX verification_case_transitions_case_idx
        ON verification_case_transitions (case_id, sequence);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_case_transitions_organization_idx
        ON verification_case_transitions (organization_id);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_case_transitions_actor_idx
        ON verification_case_transitions (actor_id) WHERE actor_id IS NOT NULL;
    `);

    /* ----------------------------------------------- verification_decisions */

    // The product of a case. No field read from a document is stored here or
    // anywhere: the decision is the product, the evidence is not.
    await queryRunner.query(`
      CREATE TABLE verification_decisions (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id          uuid        NOT NULL REFERENCES verification_cases (id),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        outcome          text        NOT NULL,
        level            text        NULL,
        reason           text        NOT NULL,
        valid_from       timestamptz NULL,
        valid_until      timestamptz NULL,
        decided_by       uuid        NOT NULL REFERENCES users (id),
        decided_at       timestamptz NOT NULL,
        CONSTRAINT verification_decisions_outcome_valid
          CHECK (outcome IN ('approved', 'rejected', 'more_information_requested')),
        CONSTRAINT verification_decisions_approval_complete
          CHECK ((outcome = 'approved') = (level IS NOT NULL AND valid_from IS NOT NULL
            AND valid_until IS NOT NULL) AND (valid_until IS NULL OR valid_until > valid_from)),
        CONSTRAINT verification_decisions_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX verification_decisions_case_idx ON verification_decisions (case_id, decided_at DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_decisions_organization_idx ON verification_decisions (organization_id);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_decisions_decided_by_idx ON verification_decisions (decided_by);
    `);

    // TRU-007: an approval is made by a person who holds the verification
    // officer role, never automatically. A decision row is refused unless its
    // decider holds the role at that moment, and a case cannot become
    // approved without such a decision on it. With no code path writing
    // approvals but the officer's own, this makes an automated approval
    // impossible rather than merely absent.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_verification_decided_by_officer() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM user_platform_roles
                        WHERE user_id = NEW.decided_by AND role = 'verification_officer') THEN
          RAISE EXCEPTION 'A verification decision is made by a verification officer'
            USING ERRCODE = '23514', CONSTRAINT = 'verification_decisions_by_officer';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE TRIGGER verification_decisions_by_officer
        BEFORE INSERT ON verification_decisions
        FOR EACH ROW EXECUTE FUNCTION pmtp_verification_decided_by_officer();
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_verification_approval_has_decision() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'approved' AND OLD.status <> 'approved' AND NOT EXISTS (
          SELECT 1 FROM verification_decisions
           WHERE case_id = NEW.id AND outcome = 'approved'
             AND valid_until = NEW.valid_until) THEN
          RAISE EXCEPTION 'A case is approved only by an officer''s decision'
            USING ERRCODE = '23514', CONSTRAINT = 'verification_cases_approved_by_decision';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE TRIGGER verification_cases_approved_by_decision
        BEFORE UPDATE ON verification_cases
        FOR EACH ROW EXECUTE FUNCTION pmtp_verification_approval_has_decision();
    `);

    /* -------------------------------------------------- verification_evidence */

    // TRU-009 to TRU-013. The content lives in private storage under
    // storage_key, never at a public address. Quarantined until scanned
    // clean; content type detected from the bytes; location and device
    // metadata stripped from images before anything is stored.
    await queryRunner.query(`
      CREATE TABLE verification_evidence (
        id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id                uuid        NOT NULL REFERENCES verification_cases (id),
        organization_id        uuid        NOT NULL REFERENCES organizations (id),
        kind                   text        NOT NULL,
        status                 text        NOT NULL DEFAULT 'quarantined',
        content_type           text        NOT NULL,
        size_bytes             integer     NOT NULL,
        sha256                 text        NOT NULL,
        metadata_stripped      boolean     NOT NULL,
        storage_key            text        NULL,
        uploaded_by            uuid        NOT NULL REFERENCES users (id),
        uploaded_at            timestamptz NOT NULL,
        scanned_at             timestamptz NULL,
        rejection_reason       text        NULL,
        retain_until           timestamptz NOT NULL,
        deleted_at             timestamptz NULL,
        deleted_by_run         uuid        NULL REFERENCES job_runs (id),
        CONSTRAINT verification_evidence_kind_valid
          CHECK (kind IN ('identity_document', 'registration_certificate', 'licence_certificate',
                          'title_document', 'authority_letter', 'bank_statement', 'other')),
        CONSTRAINT verification_evidence_status_valid
          CHECK (status IN ('quarantined', 'clean', 'rejected', 'deleted')),
        -- TRU-011: only the types the content sniffer recognises.
        CONSTRAINT verification_evidence_content_type_valid
          CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
        CONSTRAINT verification_evidence_size_limited
          CHECK (size_bytes > 0 AND size_bytes <= 10485760),
        CONSTRAINT verification_evidence_sha256_format CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        -- Content exists exactly while the evidence is quarantined or clean.
        CONSTRAINT verification_evidence_content_while_live
          CHECK ((storage_key IS NOT NULL) = (status IN ('quarantined', 'clean'))),
        CONSTRAINT verification_evidence_scanned_unless_quarantined
          CHECK (status = 'quarantined' OR scanned_at IS NOT NULL OR status = 'deleted'),
        CONSTRAINT verification_evidence_deletion_consistent
          CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
      );
    `);
    await queryRunner.query(`
      CREATE INDEX verification_evidence_case_idx ON verification_evidence (case_id, uploaded_at);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_evidence_organization_idx ON verification_evidence (organization_id);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_evidence_uploaded_by_idx ON verification_evidence (uploaded_by);
    `);
    // The retention sweep (TRU-013).
    await queryRunner.query(`
      CREATE INDEX verification_evidence_retention_idx ON verification_evidence (retain_until)
        WHERE status <> 'deleted';
    `);
    await queryRunner.query(`
      CREATE INDEX verification_evidence_deleted_by_run_idx ON verification_evidence (deleted_by_run)
        WHERE deleted_by_run IS NOT NULL;
    `);

    /* ------------------------------------------------ evidence_access_grants */

    // TRU-010: every link issued to an evidence file, with officer, case,
    // file and time. Append-only. Platform staff tooling only; not
    // organization-owned, and no organization ever reads it.
    await queryRunner.query(`
      CREATE TABLE evidence_access_grants (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        evidence_id     uuid        NOT NULL REFERENCES verification_evidence (id),
        case_id         uuid        NOT NULL REFERENCES verification_cases (id),
        officer_id      uuid        NOT NULL REFERENCES users (id),
        issued_at       timestamptz NOT NULL,
        expires_at      timestamptz NOT NULL,
        correlation_id  text        NOT NULL,
        CONSTRAINT evidence_access_grants_short_lived
          CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes')
      );
    `);
    await queryRunner.query(`
      CREATE INDEX evidence_access_grants_evidence_idx ON evidence_access_grants (evidence_id, issued_at);
    `);
    await queryRunner.query(`
      CREATE INDEX evidence_access_grants_case_idx ON evidence_access_grants (case_id);
    `);
    await queryRunner.query(`
      CREATE INDEX evidence_access_grants_officer_idx ON evidence_access_grants (officer_id, issued_at);
    `);

    /* --------------------------------------------------- verification_prechecks */

    // TRU-008, TRU-020: automated checks score and flag, and are advisory
    // only. One that could not complete says so and proves nothing.
    await queryRunner.query(`
      CREATE TABLE verification_prechecks (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id          uuid        NOT NULL REFERENCES verification_cases (id),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        check_name       text        NOT NULL,
        outcome          text        NOT NULL,
        detail           text        NOT NULL,
        source_event_id  uuid        NOT NULL,
        ran_at           timestamptz NOT NULL,
        CONSTRAINT verification_prechecks_outcome_valid
          CHECK (outcome IN ('consistent', 'inconsistent', 'not_found', 'unavailable'))
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX verification_prechecks_source_uniq
        ON verification_prechecks (case_id, check_name, source_event_id);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_prechecks_organization_idx ON verification_prechecks (organization_id);
    `);

    /* ------------------------------------------------------------- integrity */

    for (const table of [
      'verification_case_transitions',
      'verification_decisions',
      'evidence_access_grants',
      'verification_prechecks',
    ]) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }
    for (const table of ['verification_cases', 'verification_evidence', 'job_runs']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }

    await queryRunner.query(`
      COMMENT ON TABLE verification_evidence IS
        'Evidence metadata. Content in private storage only, reached by logged short-lived links. TRU-009 to TRU-014.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE evidence_access_grants IS
        'Every link issued to an evidence file: officer, case, file, time. Append-only. TRU-010.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE job_runs IS
        'Every run of a scheduled job, with what it examined and changed. TRU-013, INV-D2, INV-D3.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS verification_prechecks`);
    await queryRunner.query(`DROP TABLE IF EXISTS evidence_access_grants`);
    await queryRunner.query(`DROP TABLE IF EXISTS verification_evidence`);
    await queryRunner.query(`DROP TABLE IF EXISTS verification_decisions`);
    await queryRunner.query(`DROP TABLE IF EXISTS verification_case_transitions`);
    await queryRunner.query(`DROP TABLE IF EXISTS verification_cases`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_verification_approval_has_decision()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_verification_decided_by_officer()`);
    await queryRunner.query(`DROP TABLE IF EXISTS job_runs`);
  }
}
