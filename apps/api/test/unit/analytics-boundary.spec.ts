import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * ANL-024: analytics is sent to no third-party processor. None has a lawful
 * basis, a processing agreement or a completed assessment ([GATE-DPIA]), so
 * the analytics module has no way to reach one: it reads outbox events and
 * the ledger, and writes its own tables, and nothing else.
 *
 * The module's imports are an allowlist. An import outside it fails here,
 * whatever it is, so a network client, a provider SDK or a module that
 * sends things (notifications, partners, search) cannot arrive quietly. If
 * one is needed, the gate is the question, not this list.
 */
const ROOT = resolve(__dirname, '../../../..');
const MODULE = resolve(ROOT, 'apps/api/src/modules/analytics');

const ALLOWED_PACKAGES = new Set([
  '@nestjs/common',
  '@nestjs/swagger',
  '@nestjs/typeorm',
  '@officialjwise/property-booking-contracts',
  'class-transformer',
  'class-validator',
  'node:crypto',
  'typeorm',
]);
/** Modules analytics may read through: none of them sends anything anywhere. */
const ALLOWED_MODULES = new Set(['authorization', 'fees', 'ledger', 'outbox']);
/** Shared helpers analytics may use: time, validation, errors and the API document. */
const ALLOWED_COMMON =
  /^@\/common\/(clock|errors|pagination|validation)\/|^@\/common\/http\/openapi$/;

/** Product-analytics and tracking SDKs, as package names spell them. */
const TRACKING_SDKS =
  /segment|mixpanel|amplitude|posthog|google-analytics|gtag|heap|rudderstack|snowplow|plausible|matomo|hotjar|fullstory|clarity|pixel/i;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

function importsOf(path: string): string[] {
  const text = readFileSync(path, 'utf8');
  return [
    ...text.matchAll(/(?:^|\n)\s*(?:import|export)[^;]*?from\s+'([^']+)'/g),
    ...text.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g),
    ...text.matchAll(/\brequire\(\s*'([^']+)'\s*\)/g),
  ].map((match) => match[1]!);
}

function refused(specifier: string): boolean {
  if (specifier.startsWith('./') || specifier.startsWith('../')) return false;
  if (ALLOWED_PACKAGES.has(specifier) || ALLOWED_COMMON.test(specifier)) return false;
  const module = /^@\/modules\/([a-z-]+)\/public$/.exec(specifier);
  return module === null || !ALLOWED_MODULES.has(module[1]!);
}

describe('analytics reaches no third party (ANL-024, [GATE-DPIA])', () => {
  const files = sources(MODULE);

  it('finds the module’s sources', () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it('imports nothing outside its allowlist', () => {
    const outside = files.flatMap((path) =>
      importsOf(path)
        .filter(refused)
        .map((specifier) => `${relative(ROOT, path)}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });

  it('opens no connection by any route the runtime offers without an import', () => {
    const calls = files.flatMap((path) =>
      /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bnavigator\.sendBeacon\b/.test(
        readFileSync(path, 'utf8'),
      )
        ? [relative(ROOT, path)]
        : [],
    );
    expect(calls).toEqual([]);
  });

  it('refuses what the allowlist exists to keep out', () => {
    for (const specifier of [
      'node:http',
      'node:https',
      'https',
      'node:net',
      'undici',
      'axios',
      '@nestjs/axios',
      'ioredis',
      '@/modules/notifications/public',
      '@/modules/partners/public',
      '@/modules/search/public',
      '@/common/queues/queue',
    ]) {
      expect(refused(specifier)).toBe(true);
    }
  });

  it('depends on no tracking or product-analytics SDK, in any package', () => {
    const manifests = ['package.json', 'apps/api/package.json', 'packages/contracts/package.json'];
    const named = manifests.flatMap((manifest) => {
      const json = JSON.parse(readFileSync(resolve(ROOT, manifest), 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
      return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
        .flatMap((field) => Object.keys(json[field] ?? {}))
        .filter((name) => TRACKING_SDKS.test(name))
        .map((name) => `${manifest}: ${name}`);
    });
    expect(named).toEqual([]);
  });
});
