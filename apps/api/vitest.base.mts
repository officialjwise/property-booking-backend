import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import type { ViteUserConfig } from 'vitest/config';

const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * Shared test configuration.
 *
 * SWC rather than esbuild, because NestJS dependency injection and TypeORM
 * both read `design:paramtypes`, and esbuild does not emit decorator
 * metadata. SWC does, and it reads the flags straight from tsconfig.
 *
 * Vitest rather than Jest, because the NestJS 12 packages ship as ESM only
 * and Jest's module registry cannot require ESM on Node 22. See
 * docs/architecture/adr/ADR-0007-test-runner.md.
 */
export const base = {
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      '@': `${here}src`,
      // Resolve the contracts package to its source so tests never depend on
      // a stale dist, and a contract change is caught immediately.
      '@officialjwise/property-booking-contracts': `${here}../../packages/contracts/src/index.ts`,
    },
  },
  test: {
    globals: true,
    environment: 'node',
    clearMocks: true,
    restoreMocks: true,
    passWithNoTests: false,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: './test-results/junit.xml' },
  },
} satisfies ViteUserConfig;
