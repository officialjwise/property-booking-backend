import 'reflect-metadata';
// Must precede the data source import: that module validates the environment at
// module scope, so the defaults have to be in place before it is evaluated.
import './apply-test-env';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { TestProject } from 'vitest/node';
import { buildDataSourceOptions } from '../src/infrastructure/database/data-source';
import { applyTestEnv } from './test-env';
import {
  MAX_TEST_WORKERS,
  WORKER_DATABASES,
  workerDatabaseName,
  workerDatabaseUrl,
} from './test-workers';

/**
 * Runs once before the integration, end-to-end and realtime suites.
 *
 * Builds the test database from the migrations, so every run also proves the
 * migration path produces a working schema. A suite that runs against a
 * synchronised schema proves nothing about the migrations that production
 * will apply.
 *
 * The integration suite runs its files in parallel, one database per worker
 * (`test-workers.ts`). For it, this creates every worker's database and
 * migrates each one from nothing, all at once, and drops them when the run
 * ends. The other suites run one file at a time against the test database
 * itself, rebuilt in place, as before.
 */
export default async function globalSetup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  applyTestEnv();
  const testDatabaseUrl = process.env.DATABASE_URL!;

  if (project.config.env?.[WORKER_DATABASES] !== 'true') {
    await rebuildInPlace(testDatabaseUrl);
    return undefined;
  }

  const workers = project.config.maxWorkers;
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_TEST_WORKERS) {
    throw new Error(`The integration suite runs 1 to ${MAX_TEST_WORKERS} workers, not ${workers}.`);
  }
  const numbers = Array.from({ length: workers }, (_, index) => index + 1);
  await Promise.all(numbers.map((worker) => createWorkerDatabase(testDatabaseUrl, worker)));
  return async () => {
    await Promise.all(numbers.map((worker) => dropWorkerDatabase(testDatabaseUrl, worker)));
  };
}

/** Empties the test database's schema and migrates it from nothing. */
async function rebuildInPlace(url: string): Promise<void> {
  const options = buildDataSourceOptions({ url });

  const cleaner = new DataSource({ ...options, entities: [], migrations: [] });
  await cleaner.initialize();
  await cleaner.query('DROP SCHEMA IF EXISTS public CASCADE');
  await cleaner.query('CREATE SCHEMA public');
  await cleaner.destroy();

  await migrate(url);
}

/**
 * A worker's database, new and migrated from nothing. One left by a run that
 * was killed is dropped first, whoever is still connected to it.
 */
async function createWorkerDatabase(testDatabaseUrl: string, worker: number): Promise<void> {
  const name = workerDatabaseName(testDatabaseUrl, worker);
  await onServer(testDatabaseUrl, async (server) => {
    await server.query(`DROP DATABASE IF EXISTS ${server.escapeIdentifier(name)} WITH (FORCE)`);
    await server.query(`CREATE DATABASE ${server.escapeIdentifier(name)}`);
  });
  await migrate(workerDatabaseUrl(testDatabaseUrl, worker));
}

async function dropWorkerDatabase(testDatabaseUrl: string, worker: number): Promise<void> {
  const name = workerDatabaseName(testDatabaseUrl, worker);
  await onServer(testDatabaseUrl, async (server) => {
    await server.query(`DROP DATABASE IF EXISTS ${server.escapeIdentifier(name)} WITH (FORCE)`);
  });
}

async function migrate(url: string): Promise<void> {
  const migrator = new DataSource(buildDataSourceOptions({ url }));
  await migrator.initialize();
  const applied = await migrator.runMigrations({ transaction: 'each' });
  await migrator.destroy();

  if (applied.length === 0) {
    throw new Error(`No migrations ran against ${new URL(url).pathname}. Check the registry.`);
  }
}

/**
 * A connection to the server's `postgres` database, which every server has,
 * for statements that cannot run inside the database they name.
 */
async function onServer(url: string, work: (server: Client) => Promise<void>): Promise<void> {
  const maintenance = new URL(url);
  maintenance.pathname = '/postgres';
  const server = new Client({ connectionString: maintenance.toString() });
  await server.connect();
  try {
    await work(server);
  } finally {
    await server.end();
  }
}
