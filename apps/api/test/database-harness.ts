import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../src/infrastructure/database/data-source';

let shared: DataSource | undefined;

/**
 * One connection for the whole integration suite.
 *
 * The schema is built once by `global-setup-db.ts`; this just connects. Tables
 * are truncated between tests rather than the schema being rebuilt, which is
 * roughly two orders of magnitude faster and equally isolating when the suite
 * runs in band.
 */
export async function getTestDataSource(): Promise<DataSource> {
  if (shared?.isInitialized) {
    return shared;
  }
  shared = new DataSource(buildDataSourceOptions());
  await shared.initialize();
  return shared;
}

export async function closeTestDataSource(): Promise<void> {
  if (shared?.isInitialized) {
    await shared.destroy();
  }
  shared = undefined;
}

/**
 * Empties every table except the migration ledger and two tables of
 * reference data the migrations ship: PostGIS's `spatial_ref_sys`, without
 * which every spherical distance fails for want of SRID 4326, and the
 * ledger's `currencies` (PAY-030), without which nothing can be posted.
 *
 * `audit_events` is append-only and refuses DELETE, so it is emptied with
 * TRUNCATE, which the trigger does not see. That is intentional: the guard
 * exists to stop the application rewriting history, not to stop a test
 * resetting its own fixture.
 */
export async function truncateAll(dataSource: DataSource): Promise<void> {
  const rows = await dataSource.query<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename NOT IN ('schema_migrations', 'spatial_ref_sys', 'currencies')`,
  );
  if (rows.length === 0) {
    return;
  }
  const reference = await migrationSeededNotices(dataSource, rows);
  const standards = await migrationSeededStandards(dataSource, rows);
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ');
  await dataSource.query(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
  for (const standard of standards) {
    await dataSource.query(
      `INSERT INTO storefront_content_standards
         (version, text, screened_phrases, is_placeholder, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        standard.version,
        standard.text,
        standard.screened_phrases,
        standard.is_placeholder,
        standard.created_at,
      ],
    );
  }
  for (const notice of reference) {
    await dataSource.query(
      `INSERT INTO offer_acceptance_notices (version, text, is_placeholder, created_at)
       VALUES ($1, $2, $3, $4)`,
      [notice.version, notice.text, notice.is_placeholder, notice.created_at],
    );
  }
}

/**
 * The offer-acceptance wording the migrations ship (LEAD-018) is reference
 * data, not a test's fixture: kept across a truncation, as a deployment keeps
 * it. Rows a person added carry `created_by` and go with everything else.
 */
async function migrationSeededNotices(
  dataSource: DataSource,
  tables: ReadonlyArray<{ tablename: string }>,
): Promise<Array<{ version: string; text: string; is_placeholder: boolean; created_at: Date }>> {
  if (!tables.some((table) => table.tablename === 'offer_acceptance_notices')) {
    return [];
  }
  return dataSource.query(
    `SELECT version, text, is_placeholder, created_at FROM offer_acceptance_notices
      WHERE created_by IS NULL ORDER BY created_at, version`,
  );
}

/**
 * The storefront content standard the migrations ship (ADS-006), kept across
 * a truncation for the same reason as the offer-acceptance wording.
 */
async function migrationSeededStandards(
  dataSource: DataSource,
  tables: ReadonlyArray<{ tablename: string }>,
): Promise<
  Array<{
    version: string;
    text: string;
    screened_phrases: string[];
    is_placeholder: boolean;
    created_at: Date;
  }>
> {
  if (!tables.some((table) => table.tablename === 'storefront_content_standards')) {
    return [];
  }
  return dataSource.query(
    `SELECT version, text, screened_phrases, is_placeholder, created_at
       FROM storefront_content_standards
      WHERE created_by IS NULL ORDER BY created_at, version`,
  );
}
