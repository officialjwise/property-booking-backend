import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Staff enforcement, first part.
 *
 * `mfa_reset_requests` (ACC-030). Resetting someone's two-step verification
 * takes two people: a member of staff asks, and a different administrator,
 * having checked the person's identity out of band, completes it. The rule is
 * the database's, not only the use-case's:
 * - `_two_people`: whoever completes a request is neither its requester nor
 *   the person it is about;
 * - `_checked`: a completed request says how the identity was checked;
 * - `_in_time`: a request is completed or refused before it lapses, and a
 *   lapsed one is closed at the instant it lapsed;
 * - `_one_pending`: one request waits per account.
 *
 * `moderation_decisions.reason_code` (ADM-019, ADM-022): the category a
 * take-down is told under. `_takedown_coded` makes every take-down carry
 * one. It is `NOT VALID` on purpose: the take-downs decided before today were
 * told without a category, and a decision is a record, never edited. Never
 * `VALIDATE` it.
 */
export class StaffMfaResetsAndTakedownCodes1797610000000 implements MigrationInterface {
  name = 'StaffMfaResetsAndTakedownCodes1797610000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE mfa_reset_requests (
        id              uuid        PRIMARY KEY,
        user_id         uuid        NOT NULL REFERENCES users (id),
        status          text        NOT NULL DEFAULT 'pending',
        reason          text        NOT NULL,
        requested_by    uuid        NOT NULL REFERENCES users (id),
        requested_at    timestamptz NOT NULL,
        expires_at      timestamptz NOT NULL,
        decided_by      uuid        NULL REFERENCES users (id),
        decided_at      timestamptz NULL,
        identity_check  text        NULL,
        refusal_reason  text        NULL,
        CONSTRAINT mfa_reset_requests_status_valid
          CHECK (status IN ('pending', 'completed', 'refused', 'expired')),
        CONSTRAINT mfa_reset_requests_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        CONSTRAINT mfa_reset_requests_not_own
          CHECK (requested_by <> user_id),
        CONSTRAINT mfa_reset_requests_lapses
          CHECK (expires_at > requested_at),
        CONSTRAINT mfa_reset_requests_decided
          CHECK ((status = 'pending') = (decided_at IS NULL)),
        CONSTRAINT mfa_reset_requests_decider
          CHECK ((status IN ('completed', 'refused')) = (decided_by IS NOT NULL)),
        CONSTRAINT mfa_reset_requests_two_people
          CHECK (
            decided_by IS NULL
            OR (decided_by <> user_id AND (status <> 'completed' OR decided_by <> requested_by))
          ),
        CONSTRAINT mfa_reset_requests_checked
          CHECK (
            (status = 'completed') = (identity_check IS NOT NULL)
            AND (identity_check IS NULL OR char_length(btrim(identity_check)) BETWEEN 3 AND 500)
          ),
        CONSTRAINT mfa_reset_requests_refusal_reasoned
          CHECK (
            (status = 'refused') = (refusal_reason IS NOT NULL)
            AND (refusal_reason IS NULL OR char_length(btrim(refusal_reason)) BETWEEN 3 AND 500)
          ),
        CONSTRAINT mfa_reset_requests_in_time
          CHECK (
            decided_at IS NULL
            OR (status = 'expired' AND decided_at = expires_at)
            OR (status <> 'expired' AND decided_at >= requested_at AND decided_at < expires_at)
          )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX mfa_reset_requests_one_pending
        ON mfa_reset_requests (user_id) WHERE status = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX mfa_reset_requests_user_idx
        ON mfa_reset_requests (user_id, requested_at, id)
    `);
    await queryRunner.query(`
      CREATE INDEX mfa_reset_requests_queue_idx
        ON mfa_reset_requests (status, requested_at, id)
    `);
    await queryRunner.query(
      `CREATE INDEX mfa_reset_requests_requested_by_idx ON mfa_reset_requests (requested_by)`,
    );
    await queryRunner.query(`
      CREATE INDEX mfa_reset_requests_decided_by_idx
        ON mfa_reset_requests (decided_by) WHERE decided_by IS NOT NULL
    `);
    await queryRunner.query(`
      COMMENT ON TABLE mfa_reset_requests IS
        'Staff resets of two-step verification: one asks, a different administrator completes after an out-of-band identity check. ACC-030.'
    `);

    await queryRunner.query(`ALTER TABLE moderation_decisions ADD COLUMN reason_code text NULL`);
    await queryRunner.query(`
      ALTER TABLE moderation_decisions
        ADD CONSTRAINT moderation_decisions_reason_code_valid
        CHECK (reason_code IS NULL OR reason_code IN
               ('fraud', 'illegal_content', 'personal_data', 'misleading', 'offensive', 'spam', 'other'))
    `);
    await queryRunner.query(`
      ALTER TABLE moderation_decisions
        ADD CONSTRAINT moderation_decisions_takedown_coded
        CHECK (action <> 'take_down' OR reason_code IS NOT NULL) NOT VALID
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE moderation_decisions DROP CONSTRAINT moderation_decisions_takedown_coded`,
    );
    await queryRunner.query(
      `ALTER TABLE moderation_decisions DROP CONSTRAINT moderation_decisions_reason_code_valid`,
    );
    await queryRunner.query(`ALTER TABLE moderation_decisions DROP COLUMN reason_code`);
    await queryRunner.query(`DROP TABLE mfa_reset_requests`);
  }
}
