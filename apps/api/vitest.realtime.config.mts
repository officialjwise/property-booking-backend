import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Realtime suite. Two instances of the built application, each its own
 * process, sharing the test database and Redis the way two containers behind a
 * load balancer share them. Whatever reaches one node from the other went
 * through the broker or the database, because there is nothing else they
 * share.
 *
 * Needs `dist`, so it runs after `pnpm build`; `pnpm verify` builds first.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'realtime',
      include: ['test/realtime/**/*.realtime-spec.ts'],
      globalSetup: ['./test/global-setup-db.ts'],
      setupFiles: ['./test/setup-integration.ts'],
      testTimeout: 60_000,
      hookTimeout: 90_000,
      fileParallelism: false,
      maxWorkers: 1,
    },
  }),
);
