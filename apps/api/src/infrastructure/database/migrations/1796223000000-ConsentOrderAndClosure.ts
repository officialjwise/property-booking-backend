import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Consent decisions in the order they were made, and what closing an account
 * leaves behind.
 *
 * Satisfies: ACC-032 to ACC-037.
 */
export class ConsentOrderAndClosure1796223000000 implements MigrationInterface {
  name = 'ConsentOrderAndClosure1796223000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // A person's current decision for a purpose is their latest record. Two
    // decisions in one millisecond share a timestamp, so the order is held by
    // an identity column instead, assigned at insert under the account lock.
    // Adding it rewrites the table without firing the append-only row
    // triggers, and numbers the existing rows in their physical order.
    await queryRunner.query(`
      ALTER TABLE consent_records ADD COLUMN sequence bigint GENERATED ALWAYS AS IDENTITY;
    `);
    await queryRunner.query(`
      ALTER TABLE consent_records ADD CONSTRAINT consent_records_sequence_uniq UNIQUE (sequence);
    `);
    // The current decision per purpose, and the history newest first.
    await queryRunner.query(`
      CREATE INDEX consent_records_user_purpose_sequence_idx
        ON consent_records (user_id, purpose, sequence DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX consent_records_user_sequence_idx ON consent_records (user_id, sequence DESC);
    `);
    await queryRunner.query(`DROP INDEX consent_records_user_purpose_idx`);

    // ACC-036. A closed account keeps no way to sign in: its credential is
    // deleted on closure, and this refuses one ever being attached to it.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_no_credential_for_closed_account() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'closed') THEN
          RAISE EXCEPTION 'A closed account cannot hold a credential'
            USING ERRCODE = '23514', CONSTRAINT = 'user_credentials_not_for_closed_account';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE TRIGGER user_credentials_not_for_closed_account
        BEFORE INSERT OR UPDATE ON user_credentials
        FOR EACH ROW EXECUTE FUNCTION pmtp_no_credential_for_closed_account();
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN consent_records.sequence IS
        'Insertion order. The latest decision per purpose is the current one. ACC-034.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS user_credentials_not_for_closed_account ON user_credentials`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_no_credential_for_closed_account()`);
    await queryRunner.query(`
      CREATE INDEX consent_records_user_purpose_idx
        ON consent_records (user_id, purpose, recorded_at DESC, id DESC);
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS consent_records_user_sequence_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS consent_records_user_purpose_sequence_idx`);
    await queryRunner.query(
      `ALTER TABLE consent_records DROP CONSTRAINT IF EXISTS consent_records_sequence_uniq`,
    );
    await queryRunner.query(`ALTER TABLE consent_records DROP COLUMN IF EXISTS sequence`);
  }
}
