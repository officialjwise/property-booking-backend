import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  StayProgress,
  TaxBase,
  TaxMode,
  asIsoDate,
  type BookingView,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import type { Test } from 'supertest';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { CreateTaxRuleUseCase } from '../../src/modules/rates/application/tax-rule.use-cases';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { createOrganization, person } from '../support/organization-flows';
import {
  FLEXIBLE_POLICY,
  STAY_START,
  bookHold,
  confirmedStay,
  financeOf,
  holdStay,
  localDay,
  planRequest,
  quoteStay,
  stayWorld,
} from '../support/stay-flows';

/**
 * NFR-026 and the phase 6 prompt: on every identifier-bearing route this
 * phase adds, the administrator of another organization, holding the real
 * identifiers of this one's cancellation policies, rate plans, calendar,
 * quotes, holds, bookings and sandbox payments, is answered as if they did
 * not exist. The one exception is a tax rule: tax rules belong to the
 * platform, not to an organization, so a caller without the finance role is
 * refused openly, whatever the rule. "Every" is mechanical: the routes come
 * from the generated OpenAPI document, so a new route without a case here
 * fails the first test. Each request carries a valid body, and an
 * Idempotency-Key where the route wants one, so it is refused for who sent
 * it, not for what it said.
 */
describe('cross-organization denial on every phase 6 identifier route (NFR-026, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: World;
  let before: unknown;

  /** Everything a refused request could have changed. */
  const snapshot = () =>
    harness.dataSource.query(
      `SELECT (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status, version, arrival_date, departure_date, paid_minor, refunded_minor, payment_state FROM bookings) t) AS bookings,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status, ended_at FROM stay_holds) t) AS holds,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, status FROM inventory_allocations) t) AS allocations,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, name, status, version, active_until FROM rate_plans) t) AS plans,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, policy_id, version FROM cancellation_policies) t) AS policies,
              (SELECT json_agg(t ORDER BY id) FROM (SELECT id, active_until, retired_at FROM tax_rules) t) AS taxes,
              (SELECT json_agg(t ORDER BY unit_id, date) FROM (SELECT unit_id, date, available_count, closed, min_stay, closed_to_arrival FROM availability_days) t) AS calendar,
              (SELECT count(*)::int FROM stay_quotes) AS quotes,
              (SELECT count(*)::int FROM conversations) AS conversations,
              (SELECT count(*)::int FROM booking_events) AS events,
              (SELECT count(*)::int FROM payment_events) AS payment_events,
              (SELECT count(*)::int FROM refunds) AS refunds,
              (SELECT count(*)::int FROM reconciliation_items) AS reconciliation`,
    );

  interface World {
    readonly hostOrganization: string;
    readonly listingOrganization: string;
    readonly unitId: string;
    readonly policyId: string;
    readonly ratePlanId: string;
    readonly taxRuleId: string;
    readonly quoteId: string;
    readonly holdId: string;
    readonly bookingId: string;
    readonly bookingVersion: number;
    readonly reference: string;
    /** A booking still waiting for its payment, and the sandbox's reference for it. */
    readonly pendingBookingId: string;
    readonly providerReference: string;
    readonly guest: string;
    readonly host: string;
    readonly agent: string;
    readonly rival: string;
  }

  /** Path prefixes of the routes this phase adds. */
  const PHASE_6 = [
    /^\/api\/v1\/organizations\/\{organizationId\}\/(cancellation-policies|bookings)\b/,
    /^\/api\/v1\/cancellation-policies\//,
    /^\/api\/v1\/units\/\{unitId\}\/(rate-plans|availability)\b/,
    /^\/api\/v1\/rate-plans\//,
    /^\/api\/v1\/tax-rules\//,
    /^\/api\/v1\/stay-quotes\//,
    /^\/api\/v1\/stay-holds\//,
    /^\/api\/v1\/bookings\//,
    /^\/api\/v1\/sandbox-payments\//,
  ];

  /**
   * Open to anyone by design, and policed by the no-session sweep in
   * identity-authorization.e2e-spec.ts instead: which nights can be had.
   */
  const PUBLIC = ['GET /api/v1/published-listings/{listingId}/availability'];

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  type Party = 'guest' | 'host' | 'agent';
  interface Case {
    /** What another organization's administrator is answered. */
    readonly status: 404 | 403;
    readonly request: (w: World, as: string) => Test;
    /** For a read: who may make it, to show the identifiers it names are real. */
    readonly entitled?: Party;
  }

  const http = () => harness.http();
  const day = (days: number) => asIsoDate(localDay(harness, days));
  const call =
    (
      method: Method,
      path: (w: World) => string,
      options: { body?: (w: World) => object; idempotent?: boolean } = {},
    ) =>
    (w: World, as: string): Test => {
      const request = http()
        [method](api(path(w)))
        .set('Authorization', as);
      if (options.idempotent) {
        request.set('Idempotency-Key', `key-${randomUUID()}`);
      }
      return options.body ? request.send(options.body(w)) : request;
    };
  const concealed = (request: Case['request'], entitled?: Party): Case => ({
    status: 404,
    request,
    ...(entitled ? { entitled } : {}),
  });

  const CASES: Record<string, Case> = {
    'POST /api/v1/organizations/{organizationId}/cancellation-policies': concealed(
      call('post', (w) => `/organizations/${w.hostOrganization}/cancellation-policies`, {
        body: () => FLEXIBLE_POLICY,
      }),
    ),
    'GET /api/v1/organizations/{organizationId}/cancellation-policies': concealed(
      call('get', (w) => `/organizations/${w.hostOrganization}/cancellation-policies`),
      'host',
    ),
    'GET /api/v1/cancellation-policies/{policyId}': concealed(
      call('get', (w) => `/cancellation-policies/${w.policyId}`),
      'host',
    ),
    'POST /api/v1/cancellation-policies/{policyId}/versions': concealed(
      call('post', (w) => `/cancellation-policies/${w.policyId}/versions`, {
        body: () => ({
          text: 'Cancel at least 30 days before arrival for a full refund.',
          tiers: [{ daysBeforeArrival: 30, refundPercent: 100 }],
        }),
      }),
    ),
    'POST /api/v1/units/{unitId}/rate-plans': concealed(
      call('post', (w) => `/units/${w.unitId}/rate-plans`, {
        body: (w) =>
          planRequest(harness, w.policyId, {
            name: 'Undercut',
            baseAmountMinor: 1_00,
            activeFrom: day(200),
          }),
      }),
    ),
    'GET /api/v1/units/{unitId}/rate-plans': concealed(
      call('get', (w) => `/units/${w.unitId}/rate-plans`),
      'host',
    ),
    'GET /api/v1/rate-plans/{ratePlanId}': concealed(
      call('get', (w) => `/rate-plans/${w.ratePlanId}`),
      'host',
    ),
    'PATCH /api/v1/rate-plans/{ratePlanId}': concealed(
      call('patch', (w) => `/rate-plans/${w.ratePlanId}`, {
        body: () => ({ expectedVersion: 1, baseAmountMinor: 1_00 }),
      }),
    ),
    'GET /api/v1/rate-plans/{ratePlanId}/nights/{date}': concealed(
      call('get', (w) => `/rate-plans/${w.ratePlanId}/nights/${day(10)}`),
      'host',
    ),
    // A platform rule, not an organization's: refused for want of the role.
    'POST /api/v1/tax-rules/{taxRuleId}/retirements': {
      status: 403,
      request: call('post', (w) => `/tax-rules/${w.taxRuleId}/retirements`, {
        body: () => ({ activeUntil: day(1) }),
      }),
    },
    'PUT /api/v1/units/{unitId}/availability': concealed(
      call('put', (w) => `/units/${w.unitId}/availability`, {
        idempotent: true,
        body: () => ({
          from: day(0),
          until: day(60),
          open: false,
          minStay: null,
          maxStay: null,
          closedToArrival: false,
          closedToDeparture: false,
        }),
      }),
    ),
    'GET /api/v1/units/{unitId}/availability': concealed(
      call('get', (w) => `/units/${w.unitId}/availability?from=${day(0)}&until=${day(30)}`),
      'host',
    ),
    'GET /api/v1/stay-quotes/{quoteId}': concealed(
      call('get', (w) => `/stay-quotes/${w.quoteId}`),
      'guest',
    ),
    'GET /api/v1/stay-holds/{holdId}': concealed(
      call('get', (w) => `/stay-holds/${w.holdId}`),
      'guest',
    ),
    'DELETE /api/v1/stay-holds/{holdId}': concealed(
      call('delete', (w) => `/stay-holds/${w.holdId}`, { idempotent: true }),
    ),
    'GET /api/v1/organizations/{organizationId}/bookings': concealed(
      call('get', (w) => `/organizations/${w.listingOrganization}/bookings`),
      'agent',
    ),
    'GET /api/v1/bookings/{bookingId}': concealed(
      call('get', (w) => `/bookings/${w.bookingId}`),
      'guest',
    ),
    'GET /api/v1/bookings/{bookingId}/events': concealed(
      call('get', (w) => `/bookings/${w.bookingId}/events`),
      'guest',
    ),
    'GET /api/v1/bookings/{bookingId}/receipt': concealed(
      call('get', (w) => `/bookings/${w.bookingId}/receipt`),
      'guest',
    ),
    'GET /api/v1/bookings/{bookingId}/cancellation-terms': concealed(
      call('get', (w) => `/bookings/${w.bookingId}/cancellation-terms`),
      'guest',
    ),
    'POST /api/v1/bookings/{bookingId}/conversations': concealed(
      call('post', (w) => `/bookings/${w.bookingId}/conversations`),
    ),
    'POST /api/v1/bookings/{bookingId}/cancellations': concealed(
      call('post', (w) => `/bookings/${w.bookingId}/cancellations`, {
        idempotent: true,
        body: (w) => ({ expectedVersion: w.bookingVersion, reason: 'Not mine to cancel.' }),
      }),
    ),
    'POST /api/v1/bookings/{bookingId}/amendments': concealed(
      call('post', (w) => `/bookings/${w.bookingId}/amendments`, {
        idempotent: true,
        body: (w) => ({ expectedVersion: w.bookingVersion, arrival: day(6), departure: day(9) }),
      }),
    ),
    // BOOK-044. Refused for who asks before any state is read, so the paid
    // booking serves; reservations.e2e-spec.ts refuses it on a live request.
    'POST /api/v1/bookings/{bookingId}/decisions': concealed(
      call('post', (w) => `/bookings/${w.bookingId}/decisions`, {
        idempotent: true,
        body: (w) => ({
          expectedVersion: w.bookingVersion,
          decision: 'decline',
          reason: 'Not mine to answer.',
        }),
      }),
    ),
    'POST /api/v1/bookings/{bookingId}/stay-progress': concealed(
      call('post', (w) => `/bookings/${w.bookingId}/stay-progress`, {
        body: (w) => ({ expectedVersion: w.bookingVersion, status: StayProgress.NoShow }),
      }),
    ),
    'POST /api/v1/sandbox-payments/{providerReference}/outcomes': concealed(
      call('post', (w) => `/sandbox-payments/${w.providerReference}/outcomes`, {
        idempotent: true,
        body: () => ({ outcome: 'succeeded' }),
      }),
    ),
  };

  function identifierRoutes(): string[] {
    const document = buildOpenApiDocument(harness.app);
    const keys: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      if (!path.includes('{') || !PHASE_6.some((prefix) => prefix.test(path))) {
        continue;
      }
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const key = `${method.toUpperCase()} ${path}`;
        if (item[method] && !PUBLIC.includes(key)) {
          keys.push(key);
        }
      }
    }
    return keys.sort();
  }

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    harness = await bootHttpApplication(STAY_START, { guestPayments: true });
    await truncateAll(harness.dataSource);
    const base = await stayWorld(harness);
    const guest = await base.guest.subject();
    const confirmed = await confirmedStay(harness, guest, base.listingId, day(5), day(8));
    const held = await holdStay(harness, guest, base.listingId, day(20), day(22));
    const quoted = await quoteStay(harness, guest, base.listingId, day(30), day(32));
    const pending = await bookHold(
      harness,
      guest,
      (await holdStay(harness, guest, base.listingId, day(40), day(43))).id,
    );
    const finance = await financeOf(harness);
    const tax = await harness.moduleRef.get(CreateTaxRuleUseCase).execute(await finance.subject(), {
      countryCode: 'GH',
      name: 'Tourism levy',
      basisPoints: 100,
      mode: TaxMode.Additive,
      base: TaxBase.Accommodation,
      activeFrom: day(100),
      activeUntil: null,
    });
    const rival = await person(harness, 'rival.admin@rival.test');
    await createOrganization(harness, rival, {
      legalName: 'Rival Stays Ltd',
      displayName: 'Rival Stays',
    });
    const [booking] = await harness.dataSource.query<Array<{ version: number }>>(
      `SELECT version FROM bookings WHERE id = $1`,
      [confirmed.booking.id],
    );
    world = {
      hostOrganization: base.ownerOrganization,
      listingOrganization: base.agency,
      unitId: base.dwellingUnitId,
      policyId: base.policyId,
      ratePlanId: base.ratePlanId,
      taxRuleId: tax.id,
      quoteId: quoted.id,
      holdId: held.id,
      bookingId: confirmed.booking.id,
      bookingVersion: booking!.version,
      reference: confirmed.booking.reference,
      pendingBookingId: pending.booking.id,
      providerReference: pending.intent!.providerReference,
      guest: `Bearer ${base.guest.accessToken}`,
      host: `Bearer ${base.owner.accessToken}`,
      agent: `Bearer ${base.agent.accessToken}`,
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
    const { status, request } = CASES[key]!;
    const response = await request(world, world.rival);
    expect({ key, status: response.status, code: response.body.error?.code }).toEqual({
      key,
      status,
      code: status === 404 ? ErrorCode.NOT_FOUND : ErrorCode.FORBIDDEN,
    });
    expect(JSON.stringify(response.body)).not.toContain(world.reference);
  });

  it('answers each of those reads to the party entitled to it, so every refusal was for who asked', async () => {
    const answered: Array<[string, number]> = [];
    for (const [key, { request, entitled }] of Object.entries(CASES)) {
      if (entitled) {
        answered.push([key, (await request(world, world[entitled])).status]);
      }
    }
    expect(answered).toEqual(answered.map(([key]) => [key, 200]));
    // Every read is checked this way, not only some.
    expect(answered.map(([key]) => key)).toEqual(
      Object.keys(CASES).filter((key) => key.startsWith('GET ')),
    );
  });

  it('refuses another person’s quote or hold named in a body, as if it did not exist', async () => {
    const hold = await http()
      .post(api('/stay-holds'))
      .set('Authorization', world.rival)
      .set('Idempotency-Key', `key-${randomUUID()}`)
      .send({ quoteId: world.quoteId })
      .expect(404);
    expect(hold.body.error.code).toBe(ErrorCode.NOT_FOUND);
    const booking = await http()
      .post(api('/bookings'))
      .set('Authorization', world.rival)
      .set('Idempotency-Key', `key-${randomUUID()}`)
      .send({ holdId: world.holdId })
      .expect(404);
    expect(booking.body.error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('lists none of it in the rival’s own collections, and keeps the platform’s to its staff', async () => {
    const mine = (
      await http().get(api('/me/bookings')).set('Authorization', world.rival).expect(200)
    ).body as CursorPage<BookingView>;
    expect(mine.items).toEqual([]);
    for (const path of ['/tax-rules', '/reconciliation-items']) {
      const refused = await http().get(api(path)).set('Authorization', world.rival).expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
  });

  it('left the victim exactly as it was', async () => {
    const pending = (
      await http()
        .get(api(`/bookings/${world.pendingBookingId}`))
        .set('Authorization', world.guest)
        .expect(200)
    ).body as BookingView;
    expect(pending.status).toBe('pending_payment');
    expect(await snapshot()).toEqual(before);
  });
});
