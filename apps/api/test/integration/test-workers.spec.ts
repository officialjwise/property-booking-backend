import type { Redis } from 'ioredis';
import { Client } from 'pg';
import { REDIS_CLIENT } from '../../src/infrastructure/redis/redis.module';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { testWorker, workerDatabaseName } from '../test-workers';

/**
 * Every integration file runs on its own worker's database and Redis index,
 * never on one another worker is using (`test/test-workers.ts`).
 *
 * If this fails, files running at the same time share a schema: one file's
 * truncation empties another's fixture, and a race meant to contend on one
 * database may contend on nothing, which looks like a pass. Every connection a
 * test opens is checked: the application's pool, a raw connection as the race
 * tests open their rivals, and the application's Redis client.
 */
describe('the integration harness gives each worker its own database and Redis index', () => {
  let harness: ApplicationHarness;
  const worker = testWorker();

  beforeAll(async () => {
    harness = await bootApplication();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('knows which worker it is', () => {
    expect(worker).toBeGreaterThanOrEqual(1);
  });

  it('connects the application, and a raw rival connection, to this worker’s database alone', async () => {
    const expected = workerDatabaseName(process.env.TEST_DATABASE_URL!, worker!);
    const [pooled] = await harness.dataSource.query<Array<{ name: string }>>(
      'SELECT current_database() AS name',
    );
    expect(pooled!.name).toBe(expected);

    const rival = new Client({ connectionString: process.env.DATABASE_URL });
    await rival.connect();
    try {
      const { rows } = await rival.query<{ name: string }>('SELECT current_database() AS name');
      expect(rows[0]!.name).toBe(expected);
    } finally {
      await rival.end();
    }
  });

  it('migrated this worker’s database from nothing', async () => {
    const [row] = await harness.dataSource.query<Array<{ applied: number }>>(
      'SELECT count(*)::int AS applied FROM schema_migrations',
    );
    expect(row!.applied).toBeGreaterThan(0);
  });

  it('keeps the application’s Redis keys in this worker’s index', async () => {
    const redis = harness.moduleRef.get<Redis>(REDIS_CLIENT);
    const info = await redis.client('INFO');
    expect(String(info)).toMatch(new RegExp(`\\bdb=${worker}\\b`));
  });
});
