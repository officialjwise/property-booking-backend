import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  TrackingCaptureMechanism,
  TrackingPurpose,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';
import { reading } from '../support/viewing-flows';

/**
 * Live tracking as it ships everywhere until the impact assessment is signed
 * off: `FEATURE_LIVE_TRACKING` off, and every route refusing before it reads
 * anything (TRK-042, `[GATE-DPIA]`). The scheduled expiry and purge keep
 * running regardless; `test/integration/tracking.spec.ts` proves that.
 */
describe('live tracking switched off (TRK-042, GATE-DPIA)', () => {
  let harness: HttpApplicationHarness;
  let bearer: string;
  const before = process.env.FEATURE_LIVE_TRACKING;

  beforeAll(async () => {
    process.env.FEATURE_LIVE_TRACKING = 'false';
    harness = await bootHttpApplication('2026-12-01T09:00:00.000Z');
    await truncateAll(harness.dataSource);
    bearer = `Bearer ${(await person(harness, 'seeker@public.test')).accessToken}`;
  });

  afterAll(async () => {
    await harness?.close();
    process.env.FEATURE_LIVE_TRACKING = before;
  });

  it('every live tracking route answers FEATURE_DISABLED, and none is missed', async () => {
    expect(harness.config.features.liveTracking).toBe(false);
    const id = randomUUID();
    const routes: Array<{ method: 'get' | 'post'; template: string; path: string; body?: object }> =
      [
        {
          method: 'post',
          template: '/tracking-sessions',
          path: '/tracking-sessions',
          body: { viewingId: id },
        },
        {
          method: 'get',
          template: '/viewings/{viewingId}/tracking-sessions',
          path: `/viewings/${id}/tracking-sessions`,
        },
        {
          method: 'get',
          template: '/tracking-sessions/{sessionId}',
          path: `/tracking-sessions/${id}`,
        },
        {
          method: 'post',
          template: '/tracking-sessions/{sessionId}/consents',
          path: `/tracking-sessions/${id}/consents`,
          body: {
            affirmed: true,
            purpose: TrackingPurpose.ViewingJourney,
            recipients: [randomUUID()],
            captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
            durationMinutes: 60,
          },
        },
        {
          method: 'post',
          template: '/tracking-sessions/{sessionId}/refusals',
          path: `/tracking-sessions/${id}/refusals`,
        },
        {
          method: 'post',
          template: '/tracking-sessions/{sessionId}/revocations',
          path: `/tracking-sessions/${id}/revocations`,
        },
        {
          method: 'post',
          template: '/tracking-sessions/{sessionId}/samples',
          path: `/tracking-sessions/${id}/samples`,
          body: reading(harness, 1),
        },
        {
          method: 'get',
          template: '/tracking-sessions/{sessionId}/stream',
          path: `/tracking-sessions/${id}/stream`,
        },
      ];

    // Every operation the API documents under live tracking is in the list.
    const documented: string[] = [];
    for (const [path, item] of Object.entries(buildOpenApiDocument(harness.app).paths)) {
      for (const [method, operation] of Object.entries(
        item as Record<string, { tags?: string[] }>,
      )) {
        if (operation.tags?.includes('Live tracking')) {
          documented.push(`${method} ${path.replace(/^\/api\/v1/, '')}`);
        }
      }
    }
    expect(documented.sort()).toEqual(
      routes.map((route) => `${route.method} ${route.template}`).sort(),
    );

    for (const route of routes) {
      const request = harness.http()[route.method](api(route.path)).set('Authorization', bearer);
      const response = await (route.body ? request.send(route.body) : request);
      expect({
        route: route.template,
        status: response.status,
        code: response.body?.error?.code,
      }).toEqual({
        route: route.template,
        status: 403,
        code: ErrorCode.FEATURE_DISABLED,
      });
    }
  });
});
