import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Multi-factor authentication, and the rule that every platform staff role
 * stands on an active second factor.
 *
 * Satisfies: ACC-025 to ACC-028, ADM-001, ADM-002.
 */
export class MfaFactorsAndStaffRoles1796216991309 implements MigrationInterface {
  name = 'MfaFactorsAndStaffRoles1796216991309';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* --------------------------------------------------------- mfa_factors */

    // A TOTP authenticator. The secret is sealed with AES-256-GCM under a key
    // the database never sees, and bound to this row, so a copy of the table
    // gives nobody codes. A removed factor keeps its row, for the audit trail,
    // but loses its secret.
    await queryRunner.query(`
      CREATE TABLE mfa_factors (
        id                 uuid        PRIMARY KEY,
        user_id            uuid        NOT NULL REFERENCES users (id),
        type               text        NOT NULL,
        status             text        NOT NULL,
        secret_ciphertext  text        NULL,
        last_used_step     bigint      NULL,
        created_at         timestamptz NOT NULL,
        activated_at       timestamptz NULL,
        removed_at         timestamptz NULL,
        CONSTRAINT mfa_factors_type_valid CHECK (type IN ('totp')),
        CONSTRAINT mfa_factors_status_valid CHECK (status IN ('pending', 'active', 'removed')),
        CONSTRAINT mfa_factors_secret_while_usable
          CHECK ((status = 'removed') = (secret_ciphertext IS NULL)),
        CONSTRAINT mfa_factors_activation_recorded
          CHECK (status <> 'active' OR activated_at IS NOT NULL),
        CONSTRAINT mfa_factors_removal_recorded
          CHECK ((status = 'removed') = (removed_at IS NOT NULL)),
        CONSTRAINT mfa_factors_step_non_negative
          CHECK (last_used_step IS NULL OR last_used_step >= 0)
      );
    `);
    // One active authenticator of a kind per person. Two concurrent
    // activations cannot both succeed.
    await queryRunner.query(`
      CREATE UNIQUE INDEX mfa_factors_one_active_per_type_uniq
        ON mfa_factors (user_id, type) WHERE status = 'active';
    `);
    // One enrolment in progress per person. Starting another supersedes the
    // first under the account lock; this is the backstop for two at once.
    await queryRunner.query(`
      CREATE UNIQUE INDEX mfa_factors_one_pending_per_user_uniq
        ON mfa_factors (user_id) WHERE status = 'pending';
    `);
    // Listing a person's factors, and the user_id foreign key.
    await queryRunner.query(`
      CREATE INDEX mfa_factors_user_created_idx ON mfa_factors (user_id, created_at DESC, id DESC);
    `);

    /* -------------------------------------------------- mfa_recovery_codes */

    // ACC-028. Keyed digests only; the codes exist on the person's paper.
    await queryRunner.query(`
      CREATE TABLE mfa_recovery_codes (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      uuid        NOT NULL REFERENCES users (id),
        code_digest  text        NOT NULL,
        created_at   timestamptz NOT NULL,
        used_at      timestamptz NULL,
        CONSTRAINT mfa_recovery_codes_digest_format CHECK (code_digest ~ '^[0-9a-f]{64}$')
      );
    `);
    // Also serves as the user_id foreign key index.
    await queryRunner.query(`
      CREATE UNIQUE INDEX mfa_recovery_codes_user_digest_uniq
        ON mfa_recovery_codes (user_id, code_digest);
    `);

    /* ---------------------------------- staff roles stand on a second factor */

    // ACC-025 and ADM-002, held by the database as well as by the use-cases,
    // so no direct write, script or future bug can leave a staff role on an
    // account without an active factor. Each check first locks the user row:
    // a role grant and a factor removal for one person then serialise, and
    // the second sees the first, rather than both passing their check and
    // committing (write skew under READ COMMITTED).
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_staff_role_requires_mfa() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM 1 FROM users WHERE id = NEW.user_id FOR UPDATE;
        IF NOT EXISTS (
          SELECT 1 FROM mfa_factors WHERE user_id = NEW.user_id AND status = 'active'
        ) THEN
          RAISE EXCEPTION 'A platform role needs an active second factor on the account'
            USING ERRCODE = '23514', CONSTRAINT = 'user_platform_roles_require_mfa';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE TRIGGER user_platform_roles_require_mfa
        BEFORE INSERT OR UPDATE ON user_platform_roles
        FOR EACH ROW EXECUTE FUNCTION pmtp_staff_role_requires_mfa();
    `);

    // Checked at commit rather than per statement, against the account as the
    // transaction leaves it. Replacing an authenticator removes the old factor
    // and activates the new one in one transaction; only the end state, at
    // least one active factor while any staff role is held, has to hold.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_staff_mfa_not_removable() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status = 'active' AND (TG_OP = 'DELETE' OR NEW.status <> 'active') THEN
          PERFORM 1 FROM users WHERE id = OLD.user_id FOR UPDATE;
          IF EXISTS (SELECT 1 FROM user_platform_roles WHERE user_id = OLD.user_id)
             AND NOT EXISTS (
               SELECT 1 FROM mfa_factors WHERE user_id = OLD.user_id AND status = 'active'
             ) THEN
            RAISE EXCEPTION 'The last second factor of a platform staff account cannot be removed'
              USING ERRCODE = '23514', CONSTRAINT = 'mfa_factors_staff_keep_one';
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER mfa_factors_staff_keep_one
        AFTER UPDATE OR DELETE ON mfa_factors
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_staff_mfa_not_removable();
    `);

    await queryRunner.query(`
      COMMENT ON TABLE mfa_factors IS
        'Second factors. Secrets sealed with AES-256-GCM, bound to the row. ACC-026, ACC-027.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE mfa_recovery_codes IS
        'Single-use recovery codes, stored as keyed digests only. ACC-028.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS mfa_factors_staff_keep_one ON mfa_factors`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS user_platform_roles_require_mfa ON user_platform_roles`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_staff_mfa_not_removable()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_staff_role_requires_mfa()`);
    await queryRunner.query(`DROP TABLE IF EXISTS mfa_recovery_codes`);
    await queryRunner.query(`DROP TABLE IF EXISTS mfa_factors`);
  }
}
