import {
  LeadStatus,
  TrackingCaptureMechanism,
  TrackingPurpose,
  ViewingCancellationReason,
  ViewingOutcome,
  TravelStatus,
  asCurrencyCode,
  type TrackingSessionView,
} from '@officialjwise/property-booking-contracts';
import type { Test } from 'supertest';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { CreateOfferUseCase } from '../../src/modules/leads/application/offer.use-cases';
import { SubmitLocationSampleUseCase } from '../../src/modules/tracking/application/tracking.use-cases';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { enquire, leadOf } from '../support/lead-flows';
import { createOrganization, person } from '../support/organization-flows';
import {
  confirmedViewing,
  liveSession,
  localIn,
  reading,
  viewingWorld,
} from '../support/viewing-flows';

/**
 * NFR-026 and the phase 5 prompt: on every identifier-bearing route this
 * phase adds, the administrator of another organization, holding the real
 * identifiers of this one's leads, conversations, offers, viewings and live
 * tracking sessions, is answered as if they did not exist. "Every" is
 * mechanical: the routes come from the generated OpenAPI document, so a new
 * route without a case here fails the first test. Each request carries a
 * valid body, so it is refused for who sent it, not for what it said.
 */
describe('cross-organization denial on every phase 5 identifier route (NFR-026, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: World;
  let before: unknown;

  /** Everything a refused request could have changed. */
  const snapshot = () =>
    harness.dataSource.query(
      `SELECT (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status, version, assignee_user_id FROM leads) t) AS leads,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status FROM offers) t) AS offers,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status, starts_at, assignee_user_id, accompanied FROM viewings) t) AS viewings,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status, last_sequence FROM tracking_sessions) t) AS sessions,
              (SELECT count(*)::int FROM tracking_samples) AS samples,
              (SELECT count(*)::int FROM tracking_consents) AS consents,
              (SELECT count(*)::int FROM conversation_messages) AS messages,
              (SELECT count(*)::int FROM conversation_read_markers) AS markers,
              (SELECT count(*)::int FROM viewing_assignments) AS assignments,
              (SELECT count(*)::int FROM viewing_travel_events) AS travel,
              (SELECT count(*)::int FROM lead_settings) AS lead_settings,
              (SELECT count(*)::int FROM viewing_settings) AS viewing_settings,
              (SELECT count(*)::int FROM tracking_access_log) AS access_log`,
    );

  interface World {
    readonly organizationId: string;
    readonly leadId: string;
    readonly conversationId: string;
    readonly messageId: string;
    readonly offerId: string;
    readonly viewingId: string;
    readonly sessionId: string;
    readonly seekerId: string;
    readonly agentId: string;
    readonly owner: string;
    readonly rival: string;
  }

  /** Path prefixes of the routes this phase adds. */
  const PHASE_5 = [
    /^\/api\/v1\/organizations\/\{organizationId\}\/(leads|lead-settings|lead-statistics|conversations|offers|viewings|viewing-settings)\b/,
    /^\/api\/v1\/leads\//,
    /^\/api\/v1\/conversations\//,
    /^\/api\/v1\/offers\//,
    /^\/api\/v1\/viewings\//,
    /^\/api\/v1\/tracking-sessions\//,
  ];

  type Method = 'get' | 'post' | 'put' | 'patch';
  type Body = (w: World) => object;
  const http = () => harness.http();
  const call =
    (method: Method, path: (w: World) => string, body?: Body) =>
    (w: World, as: string): Test => {
      const request = http()
        [method](api(path(w)))
        .set('Authorization', as);
      return body ? request.send(body(w)) : request;
    };
  const at = (minutes: number) => new Date(harness.clock.nowMs() + minutes * 60_000).toISOString();
  const money = { amountMinor: 2_400_000_00, currency: asCurrencyCode('GHS') };

  const CASES: Record<string, (w: World, as: string) => Test> = {
    'GET /api/v1/organizations/{organizationId}/leads': call(
      'get',
      (w) => `/organizations/${w.organizationId}/leads`,
    ),
    'GET /api/v1/organizations/{organizationId}/lead-settings': call(
      'get',
      (w) => `/organizations/${w.organizationId}/lead-settings`,
    ),
    'PUT /api/v1/organizations/{organizationId}/lead-settings': call(
      'put',
      (w) => `/organizations/${w.organizationId}/lead-settings`,
      () => ({ routingMode: 'manual', firstResponseMinutes: 60 }),
    ),
    'GET /api/v1/organizations/{organizationId}/lead-statistics': call(
      'get',
      (w) =>
        `/organizations/${w.organizationId}/lead-statistics?from=${at(-7 * 24 * 60)}&to=${at(0)}`,
    ),
    'GET /api/v1/organizations/{organizationId}/conversations': call(
      'get',
      (w) => `/organizations/${w.organizationId}/conversations`,
    ),
    'GET /api/v1/organizations/{organizationId}/offers': call(
      'get',
      (w) => `/organizations/${w.organizationId}/offers`,
    ),
    'GET /api/v1/organizations/{organizationId}/viewings': call(
      'get',
      (w) => `/organizations/${w.organizationId}/viewings`,
    ),
    'GET /api/v1/organizations/{organizationId}/viewing-settings': call(
      'get',
      (w) => `/organizations/${w.organizationId}/viewing-settings`,
    ),
    'PUT /api/v1/organizations/{organizationId}/viewing-settings': call(
      'put',
      (w) => `/organizations/${w.organizationId}/viewing-settings`,
      () => ({ requireTwoPersonAttendance: true }),
    ),
    'GET /api/v1/leads/{leadId}': call('get', (w) => `/leads/${w.leadId}`),
    'PATCH /api/v1/leads/{leadId}': call(
      'patch',
      (w) => `/leads/${w.leadId}`,
      () => ({ status: LeadStatus.Contacted, version: 1 }),
    ),
    'PUT /api/v1/leads/{leadId}/assignment': call(
      'put',
      (w) => `/leads/${w.leadId}/assignment`,
      (w) => ({ userId: w.agentId }),
    ),
    'GET /api/v1/leads/{leadId}/events': call('get', (w) => `/leads/${w.leadId}/events`),
    'GET /api/v1/leads/{leadId}/enquiries': call('get', (w) => `/leads/${w.leadId}/enquiries`),
    'POST /api/v1/leads/{leadId}/viewings': call(
      'post',
      (w) => `/leads/${w.leadId}/viewings`,
      () => ({ localStart: localIn(harness, 3 * 24 * 60), durationMinutes: 60 }),
    ),
    'GET /api/v1/conversations/{conversationId}': call(
      'get',
      (w) => `/conversations/${w.conversationId}`,
    ),
    'GET /api/v1/conversations/{conversationId}/messages': call(
      'get',
      (w) => `/conversations/${w.conversationId}/messages`,
    ),
    'POST /api/v1/conversations/{conversationId}/messages': call(
      'post',
      (w) => `/conversations/${w.conversationId}/messages`,
      () => ({ body: 'Is it still available?' }),
    ),
    'POST /api/v1/conversations/{conversationId}/read-markers': call(
      'post',
      (w) => `/conversations/${w.conversationId}/read-markers`,
      (w) => ({ lastReadMessageId: w.messageId }),
    ),
    'GET /api/v1/offers/{offerId}': call('get', (w) => `/offers/${w.offerId}`),
    'POST /api/v1/offers/{offerId}/responses': call(
      'post',
      (w) => `/offers/${w.offerId}/responses`,
      () => ({ response: 'accepted' }),
    ),
    'POST /api/v1/offers/{offerId}/counter-offers': call(
      'post',
      (w) => `/offers/${w.offerId}/counter-offers`,
      () => ({ amount: money, conditions: null, expiresAt: at(7 * 24 * 60) }),
    ),
    'POST /api/v1/offers/{offerId}/withdrawals': call(
      'post',
      (w) => `/offers/${w.offerId}/withdrawals`,
    ),
    'GET /api/v1/viewings/{viewingId}': call('get', (w) => `/viewings/${w.viewingId}`),
    'PATCH /api/v1/viewings/{viewingId}': call(
      'patch',
      (w) => `/viewings/${w.viewingId}`,
      () => ({ accompanied: false }),
    ),
    'POST /api/v1/viewings/{viewingId}/proposals': call(
      'post',
      (w) => `/viewings/${w.viewingId}/proposals`,
      () => ({ localStart: localIn(harness, 2 * 24 * 60) }),
    ),
    'POST /api/v1/viewings/{viewingId}/confirmations': call(
      'post',
      (w) => `/viewings/${w.viewingId}/confirmations`,
    ),
    'POST /api/v1/viewings/{viewingId}/cancellations': call(
      'post',
      (w) => `/viewings/${w.viewingId}/cancellations`,
      () => ({ reason: ViewingCancellationReason.Other }),
    ),
    'POST /api/v1/viewings/{viewingId}/completions': call(
      'post',
      (w) => `/viewings/${w.viewingId}/completions`,
      () => ({ outcome: ViewingOutcome.Completed }),
    ),
    'PUT /api/v1/viewings/{viewingId}/assignment': call(
      'put',
      (w) => `/viewings/${w.viewingId}/assignment`,
      (w) => ({ assigneeUserId: w.agentId }),
    ),
    'GET /api/v1/viewings/{viewingId}/assignments': call(
      'get',
      (w) => `/viewings/${w.viewingId}/assignments`,
    ),
    'POST /api/v1/viewings/{viewingId}/travel-statuses': call(
      'post',
      (w) => `/viewings/${w.viewingId}/travel-statuses`,
      () => ({ status: TravelStatus.OnTheWay }),
    ),
    'GET /api/v1/viewings/{viewingId}/travel-statuses': call(
      'get',
      (w) => `/viewings/${w.viewingId}/travel-statuses`,
    ),
    'GET /api/v1/viewings/{viewingId}/tracking-sessions': call(
      'get',
      (w) => `/viewings/${w.viewingId}/tracking-sessions`,
    ),
    'GET /api/v1/tracking-sessions/{sessionId}': call(
      'get',
      (w) => `/tracking-sessions/${w.sessionId}`,
    ),
    'GET /api/v1/tracking-sessions/{sessionId}/stream': call(
      'get',
      (w) => `/tracking-sessions/${w.sessionId}/stream`,
    ),
    'POST /api/v1/tracking-sessions/{sessionId}/consents': call(
      'post',
      (w) => `/tracking-sessions/${w.sessionId}/consents`,
      (w) => ({
        affirmed: true,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [w.seekerId],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        durationMinutes: 60,
      }),
    ),
    'POST /api/v1/tracking-sessions/{sessionId}/refusals': call(
      'post',
      (w) => `/tracking-sessions/${w.sessionId}/refusals`,
    ),
    'POST /api/v1/tracking-sessions/{sessionId}/revocations': call(
      'post',
      (w) => `/tracking-sessions/${w.sessionId}/revocations`,
    ),
    'POST /api/v1/tracking-sessions/{sessionId}/samples': call(
      'post',
      (w) => `/tracking-sessions/${w.sessionId}/samples`,
      () => reading(harness, 50),
    ),
  };

  function identifierRoutes(): string[] {
    const document = buildOpenApiDocument(harness.app);
    const keys: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      if (!path.includes('{') || !PHASE_5.some((prefix) => prefix.test(path))) {
        continue;
      }
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        if (item[method]) {
          keys.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    return keys.sort();
  }

  beforeAll(async () => {
    harness = await bootHttpApplication(new Date().toISOString());
    await truncateAll(harness.dataSource);
    const base = await viewingWorld(harness);
    const viewing = await confirmedViewing(harness, base);
    const sessionId = await liveSession(harness, viewing, [base.seeker.userId]);
    await harness.moduleRef
      .get(SubmitLocationSampleUseCase)
      .execute(viewing.agent, sessionId, reading(harness, 1));
    const saleEnquiry = await enquire(harness, viewing.seeker, base.saleListingId);
    const offer = await harness.moduleRef.get(CreateOfferUseCase).execute(viewing.seeker, {
      listingId: base.saleListingId,
      amount: money,
      conditions: null,
      expiresAt: new Date(harness.clock.nowMs() + 7 * 86_400_000),
    });
    const [rentLead] = await harness.dataSource.query<Array<{ lead_id: string }>>(
      `SELECT lead_id FROM viewings WHERE id = $1`,
      [viewing.viewingId],
    );
    const [conversation] = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM conversations WHERE lead_id = $1`,
      [rentLead!.lead_id],
    );
    const [message] = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM conversation_messages WHERE conversation_id = $1 LIMIT 1`,
      [conversation!.id],
    );
    const rival = await person(harness, 'rival.admin@rival.test');
    await createOrganization(harness, rival, {
      legalName: 'Rival Homes Ltd',
      displayName: 'Rival Homes',
    });
    expect(await leadOf(harness, saleEnquiry)).not.toBe(rentLead!.lead_id);
    world = {
      organizationId: base.agency,
      leadId: rentLead!.lead_id,
      conversationId: conversation!.id,
      messageId: message!.id,
      offerId: offer.offer.id,
      viewingId: viewing.viewingId,
      sessionId,
      seekerId: base.seeker.userId,
      agentId: base.agent.userId,
      owner: `Bearer ${base.agent.accessToken}`,
      rival: `Bearer ${rival.accessToken}`,
    };
    before = await snapshot();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('has a case for every identifier-bearing route of this phase', () => {
    expect(Object.keys(CASES).sort()).toEqual(identifierRoutes());
  });

  it.each(Object.keys(CASES))('%s refuses another organization’s administrator', async (key) => {
    const response = await CASES[key]!(world, world.rival);
    expect({ key, status: response.status }).toEqual({ key, status: 404 });
    expect(JSON.stringify(response.body)).not.toMatch(/5\.58123|-0\.20123/);
  });

  it('left the victim exactly as it was', async () => {
    const session = (
      await http()
        .get(api(`/tracking-sessions/${world.sessionId}`))
        .set('Authorization', world.owner)
        .expect(200)
    ).body as TrackingSessionView;
    expect(session.status).toBe('active');
    // The sharer reads the session; only a named recipient sees a position, so nothing new is logged either.
    expect(await snapshot()).toEqual(before);
  });
});
