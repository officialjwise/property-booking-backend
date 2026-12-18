import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Marketing by SMS is retired (CR-002 withdrew SMS; the product owner,
 * 2026-12-18). Nobody is asked for it any more.
 *
 * - `consent_records_sms_retired` refuses a new grant of `marketing_sms`.
 *   It is `NOT VALID` on purpose: a grant made before today is a person's
 *   history, which is never edited or deleted (ACC-034), so the constraint
 *   holds every row written from now on and leaves the old ones as they were.
 *   Never `VALIDATE` it: on a database holding such a grant that fails, and
 *   the grant is evidence, not an error.
 * - A withdrawal is still accepted, because closing an account ends every
 *   grant that rests on consent, a retired one included.
 * - `consent_records_purpose_valid` keeps `marketing_sms`, for the same
 *   history.
 */
export class RetireSmsConsent1797590000000 implements MigrationInterface {
  name = 'RetireSmsConsent1797590000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE consent_records
        ADD CONSTRAINT consent_records_sms_retired
        CHECK (purpose <> 'marketing_sms' OR decision = 'withdrawn') NOT VALID
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE consent_records DROP CONSTRAINT consent_records_sms_retired`,
    );
  }
}
