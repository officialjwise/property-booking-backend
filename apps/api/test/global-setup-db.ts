import 'reflect-metadata';
// Must precede the data source import: that module validates the environment at
// module scope, so the defaults have to be in place before it is evaluated.
import './apply-test-env';
import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../src/infrastructure/database/data-source';
import { applyTestEnv } from './test-env';

/**
 * Runs once before the integration and end-to-end suites.
 *
 * Rebuilds the test database from the migrations, so every integration run
 * also proves the migration path produces a working schema. A suite that runs
 * against a synchronised schema proves nothing about the migrations that
 * production will apply.
 */
export default async function globalSetup(): Promise<void> {
  applyTestEnv();

  const options = buildDataSourceOptions();

  const cleaner = new DataSource({ ...options, entities: [], migrations: [] });
  await cleaner.initialize();
  await cleaner.query('DROP SCHEMA IF EXISTS public CASCADE');
  await cleaner.query('CREATE SCHEMA public');
  await cleaner.destroy();

  const migrator = new DataSource(options);
  await migrator.initialize();
  const applied = await migrator.runMigrations({ transaction: 'each' });
  await migrator.destroy();

  if (applied.length === 0) {
    throw new Error('No migrations ran against the test database. Check the migration registry.');
  }
}
