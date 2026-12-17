import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Staff read every account, organization, listing and reservation newest
 * first (ADM-001, ADM-008), a page at a time. Until now each was read within
 * one organization or for one person, so no index gives that order alone.
 * Indexes only: no row and no rule changes.
 */
const DIRECTORIES = ['users', 'organizations', 'listings', 'bookings'] as const;

export class StaffDirectories1797560000000 implements MigrationInterface {
  name = 'StaffDirectories1797560000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of DIRECTORIES) {
      await queryRunner.query(
        `CREATE INDEX ${table}_newest_idx ON ${table} (created_at DESC, id DESC)`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of DIRECTORIES) {
      await queryRunner.query(`DROP INDEX ${table}_newest_idx`);
    }
  }
}
