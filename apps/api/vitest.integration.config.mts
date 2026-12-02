import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Integration suite. Real Postgres, real Redis.
 *
 * Single-threaded on purpose: these tests rebuild and truncate a shared
 * database, and the concurrency tests need to control contention themselves
 * rather than fight the runner for it.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'integration',
      include: ['test/integration/**/*.spec.ts'],
      globalSetup: ['./test/global-setup-db.ts'],
      setupFiles: ['./test/setup-integration.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
      fileParallelism: false,
      maxWorkers: 1,
    },
  }),
);
