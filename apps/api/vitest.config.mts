import { defineConfig, mergeConfig } from 'vitest/config';
import { base } from './vitest.base.mts';

/**
 * Unit suite. Pure logic only: no database, no Redis, no network, no clock.
 * Anything that needs one of those belongs in the integration suite.
 */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: 'unit',
      include: ['src/**/*.spec.ts', 'test/unit/**/*.spec.ts'],
      setupFiles: ['./test/setup-unit.ts'],
      testTimeout: 10_000,
      coverage: {
        provider: 'v8',
        reportsDirectory: './coverage',
        include: ['src/**/*.ts'],
        exclude: [
          'src/**/*.spec.ts',
          'src/**/*.module.ts',
          'src/infrastructure/database/migrations/**',
        ],
      },
    },
  }),
);
