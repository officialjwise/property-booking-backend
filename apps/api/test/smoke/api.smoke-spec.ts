import { HealthStatus } from '@officialjwise/property-booking-contracts';

/**
 * Smoke tests.
 *
 * Run against an already-deployed environment immediately after a release, to
 * answer one question: is the thing we just deployed actually alive and
 * serving the version we think it is?
 *
 * Read-only by design. No database connection, no fixtures, no writes, so
 * this is safe to point at production. Anything that needs to create data
 * belongs in the end-to-end suite, which runs against a disposable database.
 *
 * Usage:
 *   SMOKE_BASE_URL=https://staging.example.com pnpm test:smoke
 */
const baseUrl = process.env.SMOKE_BASE_URL;
const expectedVersion = process.env.SMOKE_EXPECTED_VERSION;
const expectedCommit = process.env.SMOKE_EXPECTED_COMMIT;

const describeSmoke = baseUrl ? describe : describe.skip;

async function getJson(path: string): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(`${String(baseUrl).replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Left as text so a failure message shows what actually came back.
  }
  return { status: response.status, body, headers: response.headers };
}

describeSmoke('deployed API smoke', () => {
  beforeAll(() => {
    process.stdout.write(`Smoke target: ${String(baseUrl)}\n`);
  });

  it('is alive', async () => {
    const { status, body } = await getJson('/api/v1/health/live');

    expect(status).toBe(200);
    expect((body as { status: string }).status).toBe(HealthStatus.Ok);
  });

  it('is ready, with every dependency reachable', async () => {
    const { status, body } = await getJson('/api/v1/health/ready');
    const payload = body as {
      status: string;
      dependencies: Array<{ name: string; status: string }>;
    };

    expect(status).toBe(200);
    expect(payload.status).not.toBe(HealthStatus.Down);

    const postgres = payload.dependencies.find((item) => item.name === 'postgres');
    expect(postgres?.status).toBe(HealthStatus.Ok);
  });

  it('reports the build that was expected', async () => {
    const { status, body } = await getJson('/api/v1/health/info');
    const payload = body as { version: string; commit: string; apiVersion: string };

    expect(status).toBe(200);
    expect(payload.apiVersion).toBe('v1');

    // The point of a smoke test after a deploy: did the new build land?
    if (expectedVersion) {
      expect(payload.version).toBe(expectedVersion);
    }
    if (expectedCommit) {
      expect(payload.commit).toBe(expectedCommit);
    }
  });

  it('returns the standard error envelope for an unknown route', async () => {
    const { status, body } = await getJson('/api/v1/definitely-not-a-route');
    const payload = body as { error?: { code?: string; correlationId?: string } };

    expect(status).toBe(404);
    expect(payload.error?.code).toBe('NOT_FOUND');
    expect(payload.error?.correlationId).toEqual(expect.any(String));
  });

  it('issues a correlation id', async () => {
    const { headers } = await getJson('/api/v1/health/live');

    expect(headers.get('x-correlation-id')).toBeTruthy();
  });

  it('does not expose the API explorer', async () => {
    // SWAGGER_ENABLED must be false outside development. NFR and env schema
    // both enforce it; this checks the deployed reality.
    const response = await fetch(`${String(baseUrl).replace(/\/$/, '')}/docs`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

if (!baseUrl) {
  describe('deployed API smoke', () => {
    it('is skipped without SMOKE_BASE_URL', () => {
      expect(baseUrl).toBeUndefined();
    });
  });
}
