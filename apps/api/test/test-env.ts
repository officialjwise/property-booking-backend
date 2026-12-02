import '../src/config/load-env';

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
  process.env.DATABASE_URL = resolveTestDatabaseUrl();
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'error';
  process.env.LOG_PRETTY = 'false';
  process.env.SWAGGER_ENABLED = 'false';
  process.env.APP_ROLE = 'api';
  process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-at-least-32-characters-long';
  process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-at-least-32-characters-diff';
  // Rate limiting off by default: a shared counter across tests makes failures
  // depend on execution order. The throttling tests set their own limits.
  process.env.THROTTLE_LIMIT ??= '100000';
}
