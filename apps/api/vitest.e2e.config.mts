import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * End-to-end suite. The whole application over HTTP, assembled exactly as
 * production assembles it, including guards, pipes, interceptors and the
 * exception filter.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'e2e',
      include: ['test/e2e/**/*.e2e-spec.ts'],
      globalSetup: ['./test/global-setup-db.ts'],
      setupFiles: ['./test/setup-integration.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
      fileParallelism: false,
      maxWorkers: 1,
    },
  }),
);
