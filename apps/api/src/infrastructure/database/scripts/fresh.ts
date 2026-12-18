import 'reflect-metadata';
import '@/config/load-env';
import { DataSource } from 'typeorm';
import { useStandaloneLogger } from '@/common/logging/standalone-logger';
import { buildDataSourceOptions } from '../data-source';

/**
 * Drops everything and rebuilds from migrations.
 *
 * This is how the migration path itself is tested: if `db:fresh` does not
 * produce a working schema, the migrations are wrong, whatever the running
 * database happens to look like.
 *
 * Refuses to run against production, because the one time it would not refuse
 * is the time it matters.
 */
async function main(): Promise<void> {
  useStandaloneLogger();
  if (process.env.NODE_ENV === 'production') {
    process.stderr.write('db:fresh refuses to run with NODE_ENV=production\n');
    process.exit(1);
  }

  const dataSource = new DataSource(buildDataSourceOptions());
  await dataSource.initialize();

  process.stdout.write('Dropping schema...\n');
  await dataSource.query('DROP SCHEMA IF EXISTS public CASCADE');
  await dataSource.query('CREATE SCHEMA public');

  process.stdout.write('Running migrations...\n');
  const applied = await dataSource.runMigrations({ transaction: 'each' });
  for (const migration of applied) {
    process.stdout.write(`  applied ${migration.name}\n`);
  }

  await dataSource.destroy();
  process.stdout.write(`Done. ${applied.length} migration(s) applied.\n`);
}

void main().catch((error: unknown) => {
  process.stderr.write(`db:fresh failed: ${String(error)}\n`);
  process.exit(1);
});
