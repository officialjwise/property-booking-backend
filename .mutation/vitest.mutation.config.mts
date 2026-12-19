// THROWAWAY: the integration config with the guard-dropping setup after the real one.
import { mergeConfig } from 'vitest/config';
import integration from './vitest.integration.config.mts';

export default mergeConfig(integration, {
  test: { globalSetup: ['./test/zz-mutation-drop-guards.ts'] },
});
