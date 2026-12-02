import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';

/**
 * Loads `.env` before anything reads `process.env`.
 *
 * Imported for its side effect at the top of every entry point: the API, the
 * TypeORM CLI data source and each script. Variables already present in the
 * environment always win, so a container's real configuration is never
 * overwritten by a file that happened to be in the image.
 *
 * In production there is usually no `.env` at all, and that is fine: the
 * schema validation in `env.schema.ts` is what guarantees completeness, not
 * the presence of a file.
 */
function findEnvFile(startDirectory: string): string | undefined {
  let current = startDirectory;

  // Scripts run with a working directory of apps/api, the file lives at the
  // repository root, so walk up until the workspace marker appears.
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = resolve(current, '.env');
    if (existsSync(candidate)) {
      return candidate;
    }
    if (existsSync(resolve(current, 'pnpm-workspace.yaml'))) {
      return undefined; // reached the root, no file to load
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
  return undefined;
}

const envFile = process.env.ENV_FILE ?? findEnvFile(process.cwd());

if (envFile) {
  loadDotenv({ path: envFile, override: false, quiet: true });
}

export const LOADED_ENV_FILE = envFile;
