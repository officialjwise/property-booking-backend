import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Smoke suite. Runs against an already-deployed environment named by
 * `SMOKE_BASE_URL`.
 *
 * Reads only. No database connection, no fixtures, no writes, so it is safe
 * to point at staging or production immediately after a deploy.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'smoke',
      include: ['test/smoke/**/*.smoke-spec.ts'],
      testTimeout: 30_000,
      maxWorkers: 1,
    },
  }),
);
