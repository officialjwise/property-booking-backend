import {
  MAX_TEST_WORKERS,
  WORKER_DATABASES,
  testWorker,
  workerDatabaseName,
  workerDatabaseUrl,
  workerRedisUrl,
} from '../test-workers';

/**
 * The names behind one database and one Redis index per integration worker.
 * The integration suite's `test-workers.spec.ts` proves each file is on its
 * own; this holds the names to what the global setup creates.
 */
describe('test workers', () => {
  const TEST_DATABASE = 'postgresql://pmtp:pmtp@localhost:5432/pmtp_test';

  it('is a worker only when the suite asks for worker databases and vitest numbered it', () => {
    expect(testWorker({ [WORKER_DATABASES]: 'true', VITEST_POOL_ID: '3' })).toBe(3);
    expect(testWorker({ VITEST_POOL_ID: '3' })).toBeUndefined();
    expect(testWorker({ [WORKER_DATABASES]: 'true' })).toBeUndefined();
    expect(testWorker({ [WORKER_DATABASES]: 'true', VITEST_POOL_ID: '0' })).toBeUndefined();
    expect(testWorker({ [WORKER_DATABASES]: 'true', VITEST_POOL_ID: 'x' })).toBeUndefined();
  });

  it('names each worker its own test database, still ending in _test', () => {
    expect(workerDatabaseUrl(TEST_DATABASE, 1)).toBe(
      'postgresql://pmtp:pmtp@localhost:5432/pmtp_w1_test',
    );
    expect(workerDatabaseName(TEST_DATABASE, 12)).toBe('pmtp_w12_test');
    expect(workerDatabaseName('postgresql://pmtp:pmtp@localhost:5432/pmtp_photos_test', 2)).toBe(
      'pmtp_photos_w2_test',
    );
    const names = Array.from({ length: MAX_TEST_WORKERS }, (_, index) =>
      workerDatabaseName(TEST_DATABASE, index + 1),
    );
    expect(new Set(names).size).toBe(MAX_TEST_WORKERS);
    expect(names).not.toContain('pmtp_test');
  });

  it('gives each worker its own Redis index, never development’s 0, and refuses a sixteenth', () => {
    expect(workerRedisUrl('redis://localhost:6379', 1)).toBe('redis://localhost:6379/1');
    expect(workerRedisUrl('redis://localhost:6379/0', 15)).toBe('redis://localhost:6379/15');
    expect(() => workerRedisUrl('redis://localhost:6379', 0)).toThrow(/1 to 15/);
    expect(() => workerRedisUrl('redis://localhost:6379', 16)).toThrow(/1 to 15/);
  });
});
