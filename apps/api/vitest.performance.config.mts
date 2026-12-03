import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Performance suite. Latency budgets measured at catalogue scale (NFR-001,
 * NFR-002), against the real index. Runs in CI as its own job, on the same
 * runner class every time.
 *
 * Not part of `pnpm verify`. On a laptop sharing its CPU, with Docker's VM
 * limited to 1.9 GiB, the same code measured search from 234 ms to over a
 * second, so a local red here described the machine rather than the code, and
 * a check that is often red for no reason teaches everyone to ignore red. The
 * budgets themselves are unchanged: CI fails the pull request when one is
 * missed. `pnpm test:performance` still runs it locally, to measure.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'performance',
      include: ['test/performance/**/*.spec.ts'],
      globalSetup: ['./test/global-setup-db.ts'],
      setupFiles: ['./test/setup-integration.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
      fileParallelism: false,
      maxWorkers: 1,
    },
  }),
);
