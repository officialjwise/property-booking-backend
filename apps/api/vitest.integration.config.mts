import { availableParallelism } from 'node:os';
import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Integration suite. Real Postgres, real Redis.
 *
 * Files run in parallel, each worker on a database and a Redis index of its
 * own, created and migrated by the global setup and dropped after the run
 * (`test/test-workers.ts`). Two files never share a schema, a sequence or a
 * key, so a race a test forces contends on that worker's database alone.
 *
 * Workers: `INTEGRATION_WORKERS`, or one per core up to four. Each worker's
 * application pool and rival connections hold up to about 25 of PostgreSQL's
 * default 100 connections; `docs/engineering/testing-strategy.md` has the measurement.
 *
 * The serial lane runs alone, after every parallel file has finished, one
 * file at a time, as the whole suite once did. It holds the files whose race
 * is ordered by a fixed pause rather than by a wait the test can see, which a
 * busier machine could stop from contending while it still passed. The doc
 * names each and says why.
 */
const SERIAL = ['test/integration/properties.spec.ts', 'test/integration/refunds.spec.ts'];

const workers = Number(process.env.INTEGRATION_WORKERS ?? Math.min(4, availableParallelism()));

export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'integration',
      globalSetup: ['./test/global-setup-db.ts'],
      setupFiles: ['./test/setup-integration.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
      maxWorkers: workers,
      env: { PMTP_TEST_WORKER_DATABASES: 'true' },
      projects: [
        {
          extends: true,
          test: {
            name: 'integration',
            include: ['test/integration/**/*.spec.ts'],
            exclude: SERIAL,
            fileParallelism: true,
            maxWorkers: workers,
            sequence: { groupOrder: 0 },
          },
        },
        {
          extends: true,
          test: {
            name: 'integration (serial)',
            include: SERIAL,
            fileParallelism: false,
            maxWorkers: 1,
            sequence: { groupOrder: 1 },
          },
        },
      ],
    },
  }),
);
