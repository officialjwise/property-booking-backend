import 'reflect-metadata';
import '@/config/load-env';
import { DataSource } from 'typeorm';
import { useStandaloneLogger } from '@/common/logging/standalone-logger';
import { buildDataSourceOptions } from '../data-source';

/**
 * Roll back the most recently applied migration.
 *
 * Exists so CI can prove every migration's `down` actually reverses its `up`.
 * A migration with a broken `down` is discovered during an incident otherwise,
 * which is the worst possible time.
 */
async function main(): Promise<void> {
  useStandaloneLogger();
  if (process.env.NODE_ENV === 'production') {
    process.stderr.write(
      'Refusing to revert with NODE_ENV=production. Roll back by deploying a forward migration.\n',
    );
    process.exit(1);
  }

  const dataSource = new DataSource(buildDataSourceOptions());
  await dataSource.initialize();

  const before = await dataSource.query<Array<{ name: string }>>(
    `SELECT name FROM schema_migrations ORDER BY timestamp DESC LIMIT 1`,
  );
  const target = before[0]?.name;

  if (!target) {
    process.stdout.write('Nothing to revert.\n');
    await dataSource.destroy();
    return;
  }

  await dataSource.undoLastMigration({ transaction: 'each' });
  process.stdout.write(`  reverted ${target}\n`);

  await dataSource.destroy();
}

void main().catch((error: unknown) => {
  process.stderr.write(`Revert failed: ${String(error)}\n`);
  process.exit(1);
});
