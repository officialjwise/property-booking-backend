import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Outbox events whose payload carries personal data needed only to deliver
 * them. The relay deletes such a row once its handlers have run, so the data
 * lasts no longer than the delivery.
 *
 * The first such event is the notice that an account was closed: the closure
 * erases the address from the account in the same transaction, so the notice
 * has to carry it.
 *
 * Satisfies: ACC-036, PLT-006.
 */
export class OutboxEraseOnDelivery1796230000000 implements MigrationInterface {
  name = 'OutboxEraseOnDelivery1796230000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Existing rows keep today's behaviour: kept as delivered.
    await queryRunner.query(`
      ALTER TABLE outbox_events ADD COLUMN erase_on_delivery boolean NOT NULL DEFAULT false;
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN outbox_events.erase_on_delivery IS
        'The payload holds personal data needed only for delivery. The row is deleted once delivered. ACC-036.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE outbox_events DROP COLUMN IF EXISTS erase_on_delivery`);
  }
}
