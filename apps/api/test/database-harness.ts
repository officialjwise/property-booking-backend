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
 * Empties every table except the migration ledger.
 *
 * `audit_events` is append-only and refuses DELETE, so it is emptied with
 * TRUNCATE, which the trigger does not see. That is intentional: the guard
 * exists to stop the application rewriting history, not to stop a test
 * resetting its own fixture.
 */
export async function truncateAll(dataSource: DataSource): Promise<void> {
  const rows = await dataSource.query<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
  );
  if (rows.length === 0) {
    return;
  }
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ');
  await dataSource.query(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}
