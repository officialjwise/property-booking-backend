import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Viewing the site as a user. ADM-025 to ADM-027.
 *
 * `support_impersonation_consents`: the requester of a support case agrees
 * that support may view the site as them, for that case. One consent in force
 * per case (`_one_live`); a withdrawal is a time set on it, never a deletion.
 * The consent is the case's requester's, and nobody else's: the pair
 * `(case_id, user_id)` must be a case and its requester
 * (`_requester`, against `support_cases_id_requester_key`).
 *
 * `support_impersonations`: one member of staff viewing the site as one user,
 * under one case and its consent. The database holds:
 * - `_requester` and `_consent`: the user is the case's requester, and the
 *   consent is that case's;
 * - `_not_own`: never oneself;
 * - `_time_limited`: it ends after it starts, and within 30 minutes;
 * - `_ended`: an early end says who and when, both or neither.
 * Whether the consent still stands, the case is still open, and the people are
 * still who they were is checked on every request, not stored.
 */
export class SupportImpersonation1797630000000 implements MigrationInterface {
  name = 'SupportImpersonation1797630000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE support_cases
        ADD CONSTRAINT support_cases_id_requester_key UNIQUE (id, requester_id)
    `);

    await queryRunner.query(`
      CREATE TABLE support_impersonation_consents (
        id            uuid        PRIMARY KEY,
        case_id       uuid        NOT NULL,
        user_id       uuid        NOT NULL REFERENCES users (id),
        granted_at    timestamptz NOT NULL,
        withdrawn_at  timestamptz,
        CONSTRAINT support_impersonation_consents_requester
          FOREIGN KEY (case_id, user_id) REFERENCES support_cases (id, requester_id),
        CONSTRAINT support_impersonation_consents_id_case_key UNIQUE (id, case_id),
        CONSTRAINT support_impersonation_consents_withdrawn
          CHECK (withdrawn_at IS NULL OR withdrawn_at >= granted_at)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX support_impersonation_consents_one_live
         ON support_impersonation_consents (case_id) WHERE withdrawn_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonation_consents_case_idx ON support_impersonation_consents (case_id, user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonation_consents_user_idx ON support_impersonation_consents (user_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE support_impersonations (
        id                uuid        PRIMARY KEY,
        case_id           uuid        NOT NULL,
        consent_id        uuid        NOT NULL,
        user_id           uuid        NOT NULL REFERENCES users (id),
        started_by        uuid        NOT NULL REFERENCES users (id),
        staff_session_id  uuid        NOT NULL REFERENCES sessions (id),
        reason            text        NOT NULL,
        started_at        timestamptz NOT NULL,
        expires_at        timestamptz NOT NULL,
        ended_at          timestamptz,
        ended_by          uuid        REFERENCES users (id),
        CONSTRAINT support_impersonations_requester
          FOREIGN KEY (case_id, user_id) REFERENCES support_cases (id, requester_id),
        CONSTRAINT support_impersonations_consent
          FOREIGN KEY (consent_id, case_id) REFERENCES support_impersonation_consents (id, case_id),
        CONSTRAINT support_impersonations_not_own CHECK (started_by <> user_id),
        CONSTRAINT support_impersonations_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        CONSTRAINT support_impersonations_time_limited
          CHECK (expires_at > started_at AND expires_at <= started_at + interval '30 minutes'),
        CONSTRAINT support_impersonations_ended
          CHECK (
            (ended_at IS NULL) = (ended_by IS NULL)
            AND (ended_at IS NULL OR ended_at >= started_at)
          )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX support_impersonations_case_idx ON support_impersonations (case_id, user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonations_consent_idx ON support_impersonations (consent_id, case_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonations_user_idx ON support_impersonations (user_id, started_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonations_started_by_idx ON support_impersonations (started_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonations_staff_session_idx ON support_impersonations (staff_session_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_impersonations_ended_by_idx ON support_impersonations (ended_by) WHERE ended_by IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS support_impersonations`);
    await queryRunner.query(`DROP TABLE IF EXISTS support_impersonation_consents`);
    await queryRunner.query(
      `ALTER TABLE support_cases DROP CONSTRAINT IF EXISTS support_cases_id_requester_key`,
    );
  }
}
