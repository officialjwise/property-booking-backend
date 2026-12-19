import '../src/config/load-env';
import { testWorker, workerDatabaseUrl, workerRedisUrl } from './test-workers';

/**
 * Test environment defaults.
 *
 * Tests never run against the development database. The URL is derived from
 * `DATABASE_URL` by swapping the database name for the test one, unless
 * `TEST_DATABASE_URL` says otherwise, so a developer only configures one
 * connection and still cannot truncate their own data by accident.
 */
export function resolveTestDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) {
    return explicit;
  }

  const base = process.env.DATABASE_URL;
  if (!base) {
    throw new Error(
      'Set DATABASE_URL (or TEST_DATABASE_URL) before running the integration suite.',
    );
  }

  const url = new URL(base);
  const name = url.pathname.replace(/^\//, '');
  if (name.endsWith('_test')) {
    return url.toString();
  }
  // `pmtp_dev` becomes `pmtp_test`, anything else gains a `_test` suffix.
  url.pathname = `/${name.replace(/_dev$/, '')}_test`;
  return url.toString();
}

/** Applied by the integration and e2e setup files before anything boots. */
export function applyTestEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.TZ = 'UTC';
  // Resolved once and kept, because DATABASE_URL is about to be replaced: a
  // second call in the same process must derive the worker's database from
  // the test database, not from the worker's.
  const testDatabaseUrl = resolveTestDatabaseUrl();
  process.env.TEST_DATABASE_URL = testDatabaseUrl;
  const worker = testWorker();
  process.env.DATABASE_URL =
    worker === undefined ? testDatabaseUrl : workerDatabaseUrl(testDatabaseUrl, worker);
  if (worker !== undefined) {
    process.env.REDIS_URL = workerRedisUrl(
      process.env.REDIS_URL ?? 'redis://localhost:6379',
      worker,
    );
  }
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'error';
  process.env.LOG_PRETTY = 'false';
  process.env.SWAGGER_ENABLED = 'false';
  process.env.APP_ROLE = 'api';
  process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-at-least-32-characters-long';
  process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-at-least-32-characters-diff';
  process.env.MFA_ENCRYPTION_KEY ??= 'test-mfa-encryption-key-at-least-32-characters';
  // Rate limiting off by default: a shared counter across tests makes failures
  // depend on execution order. The throttling tests set their own limits.
  // Assigned unconditionally, because a developer's .env sets production-like
  // values and must not decide whether the suite passes.
  process.env.THROTTLE_LIMIT = '100000';
  process.env.AUTH_THROTTLE_LIMIT = '100000';
  process.env.SEARCH_THROTTLE_LIMIT = '100000';
  // Every request in a suite comes from one loopback address, so the
  // per-address sign-in limits would trip on unrelated tests. The lockout
  // tests construct their own policies; per-identifier limits stay real.
  process.env.AUTH_ADDRESS_FREE_FAILURES = '100000';
  process.env.AUTH_ADDRESS_MAX_FAILURES = '100001';
  // Emails are held in memory so the suites can read the links they carry.
  process.env.MAIL_DRIVER = 'memory';
  // Evidence kept in process, scanned by the deterministic signature fake and
  // pre-checked against the deterministic register fake: no file on disk and
  // no provider in reach. Production refuses all three.
  process.env.STORAGE_DRIVER = 'memory';
  process.env.MALWARE_SCANNER = 'signature_fake';
  process.env.LICENCE_REGISTRY = 'deterministic_fake';
  // A small photo limit, so an oversized upload is cheap to send.
  process.env.MEDIA_MAX_BYTES = String(1024 * 1024);
  // Live tracking is exercised end to end in tests; production refuses it.
  process.env.FEATURE_LIVE_TRACKING = 'true';
  // Short stays are paid through the deterministic sandbox in tests. No
  // provider is reached; production refuses the sandbox with payments on.
  process.env.FEATURE_PAYMENTS = 'true';
  process.env.PAYMENT_PROVIDER = 'sandbox';
  // The placeholder acceptance wording the migration ships, whatever a
  // developer's .env names.
  process.env.OFFER_ACCEPTANCE_NOTICE_VERSION = 'placeholder-2026-12';
  // Likewise the placeholder storefront content standard (ADS-006).
  process.env.STOREFRONT_CONTENT_STANDARD_VERSION = 'placeholder-2026-12';
}
