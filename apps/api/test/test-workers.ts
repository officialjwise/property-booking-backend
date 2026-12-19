/**
 * One database and one Redis index per test worker.
 *
 * The integration suite runs its files in parallel, and two files must never
 * share a schema, a sequence or a Redis key: one file's `truncateAll` would
 * empty the other's fixture mid-test, and a race meant to contend on one
 * database would contend on nothing. So each worker gets its own database,
 * migrated for it, and its own Redis index. `docs/engineering/testing-strategy.md`
 * says what that does and does not isolate.
 *
 * Pure functions of their arguments and the environment, with no import that
 * reads a file, so the unit suite can hold them to their names.
 */

/**
 * Set to `true` by a suite whose workers each get a database and a Redis
 * index of their own: the integration suite. Read in its global setup, which
 * creates them, and in every worker, which connects to its own.
 */
export const WORKER_DATABASES = 'PMTP_TEST_WORKER_DATABASES';

/**
 * Redis has sixteen numbered databases. Index 0 is left to development, so a
 * worker's index is its number, and there are at most fifteen workers.
 */
export const MAX_TEST_WORKERS = 15;

/**
 * The worker this process is, from 1, when the suite gives each worker its
 * own database; otherwise undefined. Vitest numbers the workers running at
 * once from 1 to `maxWorkers` in `VITEST_POOL_ID`, and never gives two files
 * running at the same time the same number.
 */
export function testWorker(env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (env[WORKER_DATABASES] !== 'true') {
    return undefined;
  }
  const worker = Number(env.VITEST_POOL_ID);
  return Number.isInteger(worker) && worker > 0 ? worker : undefined;
}

/**
 * A worker's own database: `pmtp_test` becomes `pmtp_w3_test`. It still ends
 * in `_test`, so `resolveTestDatabaseUrl` still recognises it as a test
 * database and never derives another name from it.
 */
export function workerDatabaseUrl(testDatabaseUrl: string, worker: number): string {
  const url = new URL(testDatabaseUrl);
  const name = url.pathname.replace(/^\//, '');
  url.pathname = `/${name.replace(/_test$/, '')}_w${worker}_test`;
  return url.toString();
}

/** A worker's own database's name, for `CREATE DATABASE`. */
export function workerDatabaseName(testDatabaseUrl: string, worker: number): string {
  return new URL(workerDatabaseUrl(testDatabaseUrl, worker)).pathname.replace(/^\//, '');
}

/** A worker's own Redis database: index `worker` on the same server. */
export function workerRedisUrl(redisUrl: string, worker: number): string {
  if (!Number.isInteger(worker) || worker < 1 || worker > MAX_TEST_WORKERS) {
    throw new Error(`A test worker's Redis index must be 1 to ${MAX_TEST_WORKERS}, not ${worker}.`);
  }
  const url = new URL(redisUrl);
  url.pathname = `/${worker}`;
  return url.toString();
}
