import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moderation: reports, flags in a queue, decisions, takedowns and appeals.
 *
 * Satisfies: TRU-026 to TRU-033, and ADM-006 to ADM-011 for the moderation
 * queue. Also widens `organization_notices.kind` for the two moderation
 * notices (TRU-029, TRU-031).
 *
 * Each row carries the organization whose content it concerns, so every
 * table is organization-owned and reached through TenantScopedRepository;
 * moderators reach them with a platform-wide scope, the content's
 * organization reads its decisions, and no route gives it the reports.
 */
export class Moderation1796270000000 implements MigrationInterface {
  name = 'Moderation1796270000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ---------------------------------------------------------- content_flags */

    // TRU-026, TRU-027. One open flag per piece of content, however many
    // reports. `queue_key` orders the queue in one column, most severe first
    // and oldest first within a severity: the first report's time, pushed
    // back a century per step of severity.
    await queryRunner.query(`
      CREATE TABLE content_flags (
        id                 uuid        PRIMARY KEY,
        organization_id    uuid        NOT NULL REFERENCES organizations (id),
        content_type       text        NOT NULL,
        content_id         uuid        NOT NULL,
        severity           text        NOT NULL,
        reasons            text[]      NOT NULL,
        status             text        NOT NULL DEFAULT 'open',
        report_count       integer     NOT NULL DEFAULT 1,
        first_reported_at  timestamptz NOT NULL,
        last_reported_at   timestamptz NOT NULL,
        queue_key          timestamptz NOT NULL,
        claimed_by         uuid        NULL REFERENCES users (id),
        claimed_until      timestamptz NULL,
        decided_at         timestamptz NULL,
        CONSTRAINT content_flags_content_type_valid
          CHECK (content_type IN ('listing', 'media', 'review', 'profile')),
        CONSTRAINT content_flags_severity_valid
          CHECK (severity IN ('low', 'medium', 'high', 'critical')),
        CONSTRAINT content_flags_status_valid CHECK (status IN ('open', 'actioned', 'dismissed')),
        CONSTRAINT content_flags_reasons_valid
          CHECK (cardinality(reasons) > 0 AND reasons <@ ARRAY['fraud', 'illegal_content',
            'personal_data', 'misleading', 'offensive', 'spam', 'other']::text[]),
        CONSTRAINT content_flags_count_positive CHECK (report_count >= 1),
        CONSTRAINT content_flags_claim_consistent
          CHECK ((claimed_by IS NULL) = (claimed_until IS NULL)
            AND (claimed_by IS NULL OR status = 'open')),
        CONSTRAINT content_flags_decided_unless_open CHECK ((status = 'open') = (decided_at IS NULL))
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX content_flags_open_uniq ON content_flags (content_type, content_id)
        WHERE status = 'open';
    `);
    await queryRunner.query(`
      CREATE INDEX content_flags_queue_idx ON content_flags (queue_key, id) WHERE status = 'open';
    `);
    await queryRunner.query(
      `CREATE INDEX content_flags_organization_idx ON content_flags (organization_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX content_flags_claimed_by_idx ON content_flags (claimed_by) WHERE claimed_by IS NOT NULL;
    `);

    /* -------------------------------------------------------- content_reports */

    // Who reported what. Moderators only; the content's organization never
    // learns who reported it. Append-only. One report per person per flag,
    // so nobody raises a flag's count or severity by repeating themselves.
    await queryRunner.query(`
      CREATE TABLE content_reports (
        id               uuid        PRIMARY KEY,
        flag_id          uuid        NOT NULL REFERENCES content_flags (id),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        reporter_id      uuid        NOT NULL REFERENCES users (id),
        reason           text        NOT NULL,
        details          text        NULL,
        reported_at      timestamptz NOT NULL,
        CONSTRAINT content_reports_details_length
          CHECK (details IS NULL OR char_length(details) <= 1000)
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX content_reports_one_per_reporter_uniq ON content_reports (flag_id, reporter_id);
    `);
    await queryRunner.query(
      `CREATE INDEX content_reports_organization_idx ON content_reports (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX content_reports_reporter_idx ON content_reports (reporter_id)`,
    );

    /* --------------------------------------------------- moderation_decisions */

    // TRU-028, TRU-031: every decision, with its moderator and reason.
    await queryRunner.query(`
      CREATE TABLE moderation_decisions (
        id               uuid        PRIMARY KEY,
        flag_id          uuid        NULL REFERENCES content_flags (id),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        content_type     text        NOT NULL,
        content_id       uuid        NOT NULL,
        action           text        NOT NULL,
        reason           text        NOT NULL,
        decided_by       uuid        NOT NULL REFERENCES users (id),
        decided_at       timestamptz NOT NULL,
        CONSTRAINT moderation_decisions_action_valid
          CHECK (action IN ('dismiss', 'take_down', 'restore')),
        CONSTRAINT moderation_decisions_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX moderation_decisions_organization_idx
        ON moderation_decisions (organization_id, decided_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX moderation_decisions_flag_idx ON moderation_decisions (flag_id) WHERE flag_id IS NOT NULL;
    `);
    await queryRunner.query(
      `CREATE INDEX moderation_decisions_decided_by_idx ON moderation_decisions (decided_by)`,
    );

    /* ------------------------------------------------------ content_takedowns */

    // TRU-029: what is taken down now. Public surfaces read this when they
    // serve, so a takedown is unavailable from the moment it commits.
    await queryRunner.query(`
      CREATE TABLE content_takedowns (
        id                 uuid        PRIMARY KEY,
        organization_id    uuid        NOT NULL REFERENCES organizations (id),
        content_type       text        NOT NULL,
        content_id         uuid        NOT NULL,
        decision_id        uuid        NOT NULL REFERENCES moderation_decisions (id),
        taken_down_at      timestamptz NOT NULL,
        restored_at        timestamptz NULL,
        restored_by        uuid        NULL REFERENCES moderation_decisions (id),
        CONSTRAINT content_takedowns_restoration_consistent
          CHECK ((restored_at IS NULL) = (restored_by IS NULL))
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX content_takedowns_live_uniq ON content_takedowns (content_type, content_id)
        WHERE restored_at IS NULL;
    `);
    await queryRunner.query(
      `CREATE INDEX content_takedowns_organization_idx ON content_takedowns (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX content_takedowns_decision_idx ON content_takedowns (decision_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX content_takedowns_restored_by_idx ON content_takedowns (restored_by)
        WHERE restored_by IS NOT NULL;
    `);

    /* ----------------------------------------------------- moderation_appeals */

    // TRU-030: one appeal per decision, decided by someone other than the
    // moderator who made the decision. Both are constraints.
    await queryRunner.query(`
      CREATE TABLE moderation_appeals (
        id                   uuid        PRIMARY KEY,
        decision_id          uuid        NOT NULL REFERENCES moderation_decisions (id),
        organization_id      uuid        NOT NULL REFERENCES organizations (id),
        appellant_id         uuid        NOT NULL REFERENCES users (id),
        statement            text        NOT NULL,
        original_decider_id  uuid        NOT NULL REFERENCES users (id),
        status               text        NOT NULL DEFAULT 'pending',
        created_at           timestamptz NOT NULL,
        decided_by           uuid        NULL REFERENCES users (id),
        decided_at           timestamptz NULL,
        decision_reason      text        NULL,
        CONSTRAINT moderation_appeals_one_per_decision UNIQUE (decision_id),
        CONSTRAINT moderation_appeals_status_valid CHECK (status IN ('pending', 'upheld', 'overturned')),
        CONSTRAINT moderation_appeals_decided_consistent
          CHECK ((status = 'pending') = (decided_at IS NULL)
            AND (decided_at IS NULL) = (decided_by IS NULL)
            AND (decided_at IS NULL) = (decision_reason IS NULL)),
        CONSTRAINT moderation_appeals_another_decides
          CHECK (decided_by IS NULL OR decided_by <> original_decider_id),
        CONSTRAINT moderation_appeals_statement_length
          CHECK (char_length(btrim(statement)) BETWEEN 3 AND 1000)
      );
    `);
    await queryRunner.query(
      `CREATE INDEX moderation_appeals_organization_idx ON moderation_appeals (organization_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX moderation_appeals_pending_idx ON moderation_appeals (created_at, id) WHERE status = 'pending';
    `);
    for (const column of ['appellant_id', 'original_decider_id', 'decided_by']) {
      await queryRunner.query(
        `CREATE INDEX moderation_appeals_${column}_idx ON moderation_appeals (${column}) WHERE ${column} IS NOT NULL`,
      );
    }

    /* ------------------------------------------------------------- integrity */

    for (const table of ['content_reports', 'moderation_decisions']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }
    for (const table of ['content_flags', 'content_takedowns', 'moderation_appeals']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }
    await queryRunner.query(`
      COMMENT ON TABLE content_takedowns IS
        'Content taken down now; public surfaces read it as they serve. TRU-029.';
    `);

    /* ---------------------------------------------- organization_notices kinds */

    // TRU-029, TRU-031: the organization is told when its content is taken
    // down and how its appeal was decided, with the reason.
    await queryRunner.query(`
      ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid;
    `);
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired', 'content_taken_down', 'moderation_appeal_decided'));
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Notices are append-only, so any of the new kinds stay; the narrower
    // check is restored for new rows only.
    await queryRunner.query(`
      ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid;
    `);
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired')) NOT VALID;
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS moderation_appeals`);
    await queryRunner.query(`DROP TABLE IF EXISTS content_takedowns`);
    await queryRunner.query(`DROP TABLE IF EXISTS moderation_decisions`);
    await queryRunner.query(`DROP TABLE IF EXISTS content_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS content_flags`);
  }
}
