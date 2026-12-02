import 'reflect-metadata';
import '@/config/load-env';
import { DataSource } from 'typeorm';
import { buildAppConfig } from '@/config/app-config';
import { parseEnv } from '@/config/env.schema';
import { seedIdentity } from '@/modules/identity/public';
import { buildDataSourceOptions } from '../data-source';
import { seedPlatform } from './platform.seed';

/**
 * Deterministic, synthetic seed data.
 *
 * Deterministic so that a failing test is reproducible, and synthetic so that
 * no real person's details ever reach a development machine. Identifiers are
 * fixed UUIDs rather than random ones for the same reason: a fixture you can
 * quote in a bug report is worth more than a realistic one.
 */
async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    process.stderr.write('seed refuses to run with NODE_ENV=production\n');
    process.exit(1);
  }

  const dataSource = new DataSource(buildDataSourceOptions());
  await dataSource.initialize();

  const summary = [
    await seedPlatform(dataSource),
    await seedIdentity(dataSource, buildAppConfig(parseEnv())),
  ].join(', ');

  await dataSource.destroy();
  process.stdout.write(`Seed complete: ${summary}\n`);
}

void main().catch((error: unknown) => {
  process.stderr.write(`Seed failed: ${String(error)}\n`);
  process.exit(1);
});
