import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SEMVER = /^\d+\.\d+\.\d+/;

/**
 * The version of what is actually running, resolved once at startup.
 *
 * This is read rather than written down because two places reported it and both
 * were hardcoded to a literal that nobody updated. `/health/info` describes
 * itself as "what is actually deployed here" and answered `0.1.0` on a v0.2.0
 * deployment, and the OpenAPI document shipped on the v0.2.0 release claimed
 * `0.1.0` in `info.version`, which also named the Postman collection. A version
 * that is maintained by hand in more than one file is a version that will be
 * wrong, and these two are exactly where being wrong is least detectable: one
 * is the endpoint you check to find out, and the other is the contract the
 * frontend generates clients from.
 *
 * The release workflow stamps `apps/api/package.json` from the tag before it
 * regenerates the OpenAPI document and before it builds, so reading that file
 * gives the released version with no second mechanism to keep in step.
 */
function resolveAppVersion(): string {
  const candidates = [
    // Compiled, dist/config -> apps/api. Sources, src/config -> apps/api.
    // `typeof` on an undeclared identifier is safe, so this also holds where
    // the module is evaluated as ESM and `__dirname` does not exist.
    typeof __dirname === 'string' ? resolve(__dirname, '../../package.json') : null,
    resolve(process.cwd(), 'package.json'),
    resolve(process.cwd(), 'apps/api/package.json'),
  ];

  for (const candidate of candidates) {
    if (candidate === null) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
      if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
        const version: unknown = parsed.version;
        if (typeof version === 'string' && SEMVER.test(version)) return version;
      }
    } catch {
      // Unreadable or not JSON. Try the next candidate.
    }
  }

  // Keeps the documented `major.minor.patch` shape rather than leaking a
  // placeholder string into a published contract.
  return '0.0.0';
}

export const APP_VERSION = resolveAppVersion();
