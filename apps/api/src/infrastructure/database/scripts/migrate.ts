import 'reflect-metadata';
import '@/config/load-env';
import { DataSource } from 'typeorm';
import { useStandaloneLogger } from '@/common/logging/standalone-logger';
import { buildDataSourceOptions } from '../data-source';

/**
 * Apply pending migrations.
 *
 * Uses the DataSource API rather than the TypeORM CLI. The CLI loads the data
 * source file through its own compiler instance, which does not pick up this
 * workspace's path aliases, so `@/config/...` fails to resolve there. A script
 * is also cross-platform, where an inline `TS_NODE_PROJECT=` prefix is not.
 */
async function main(): Promise<void> {
  useStandaloneLogger();
  const dataSource = new DataSource(buildDataSourceOptions());
  await dataSource.initialize();

  const applied = await dataSource.runMigrations({ transaction: 'each' });

  if (applied.length === 0) {
    process.stdout.write('No pending migrations.\n');
  } else {
    for (const migration of applied) {
      process.stdout.write(`  applied ${migration.name}\n`);
    }
    process.stdout.write(`${applied.length} migration(s) applied.\n`);
  }

  await dataSource.destroy();
}

void main().catch((error: unknown) => {
  process.stderr.write(`Migration failed: ${String(error)}\n`);
  process.exit(1);
});
