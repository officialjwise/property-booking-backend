import {
  AdPlacement,
  AnalyticsDepth,
  ErrorCode,
  OrganizationRole,
  SubscriptionStanding,
  SubscriptionState,
  type CursorPage,
  type OrganizationEntitlementsView,
  type SubscriptionInvoiceView,
  type SubscriptionPlanView,
  type SubscriptionPlanVersionView,
  type SubscriptionView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { JobRuns } from '../../src/common/jobs/job-runs';
import type { AppConfig } from '../../src/config/app-config';
import { FeeCollectionPauses } from '../../src/modules/fees/application/fee-collection-pauses';
import { SubscriptionLifecycle } from '../../src/modules/fees/application/subscriptions/subscription-lifecycle';
import { SubscriptionBillingJob } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import { feeAdministrator, signedInAgain } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { addMember, person } from '../support/organization-flows';
import { LITTLE, TERMS, publishPlan } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';

const VERSION = {
  price: { amountMinor: 250_00, currency: 'GHS' },
  entitlements: {
    promotedPlacements: [AdPlacement.SearchResult],
    analyticsDepth: AnalyticsDepth.Advanced,
    feedAccess: true,
    staffSeats: 10,
  },
  trialDays: 0,
  terms: TERMS,
};

/**
 * Subscriptions over HTTP (ADS-020 to ADS-026): the catalogue a platform
 * administrator keeps and anyone reads, terms first; an organization
 * subscribing once per `Idempotency-Key`, paying in the sandbox, and
 * reading what it holds; and what the edge and the use-cases refuse. Who may
 * do what is driven off the generated API document, so a route added later
 * is covered.
 */
describe('subscriptions over HTTP (ADS-020 to ADS-026)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld;
  let owner: string;
  let agent: string;

  const http = () => harness.http();
  const subscription = (suffix = '', organizationId = world.ownerOrganization) =>
    api(`/organizations/${organizationId}/subscription${suffix}`);

  beforeAll(async () => {
    harness = await bootHttpApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await catalogueWorld(harness);
    owner = `Bearer ${world.owner.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
  });

  it('keeps the catalogue as a platform administrator, freshly re-authenticated, once per key; anyone reads it, terms first; no field counts listings', async () => {
    // Made first: signing a staff member in moves the clock.
    const administrator = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
    const plans = api('/admin/subscription-plans');
    await http()
      .post(plans)
      .set('Authorization', administrator)
      .send({ code: 'agency-pro', name: 'Agency Pro' })
      .expect(400);
    const refused = await http()
      .post(plans)
      .set('Authorization', owner)
      .set('Idempotency-Key', 'plan-by-owner')
      .send({ code: 'agency-pro', name: 'Agency Pro' })
      .expect(403);
    expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    const created = await http()
      .post(plans)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'plan-key-1')
      .send({ code: 'agency-pro', name: 'Agency Pro' })
      .expect(201);
    const plan = created.body as SubscriptionPlanView;
    expect(plan).toMatchObject({ code: 'agency-pro', name: 'Agency Pro', offers: [] });
    const replayed = await http()
      .post(plans)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'plan-key-1')
      .send({ code: 'agency-pro', name: 'Agency Pro' })
      .expect(201);
    expect(replayed.body).toEqual(plan);

    const versions = api(`/admin/subscription-plans/${plan.id}/versions`);
    for (const [key, body] of [
      ['quota', { ...VERSION, entitlements: { ...VERSION.entitlements, listingQuota: 25 } }],
      ['allowance', { ...VERSION, includedListings: 25 }],
      ['bare-price', { ...VERSION, price: undefined, priceMinor: 250_00 }],
      ['float-price', { ...VERSION, price: { amountMinor: 250.5, currency: 'GHS' } }],
      ['other-currency', { ...VERSION, price: { amountMinor: 250_00, currency: 'USD' } }],
      ['short-terms', { ...VERSION, terms: 'Monthly.' }],
      [
        'placement',
        { ...VERSION, entitlements: { ...VERSION.entitlements, promotedPlacements: ['banner'] } },
      ],
    ] as const) {
      const response = await http()
        .post(versions)
        .set('Authorization', administrator)
        .set('Idempotency-Key', `version-${key}`)
        .send(body)
        .expect(422);
      expect({ key, code: response.body.error.code }).toEqual({
        key,
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    const published = await http()
      .post(versions)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'version-1')
      .send(VERSION)
      .expect(201);
    expect(published.body as SubscriptionPlanVersionView).toMatchObject({
      planId: plan.id,
      planCode: 'agency-pro',
      version: 1,
      price: { amountMinor: 250_00, currency: 'GHS' },
      entitlements: VERSION.entitlements,
      trialDays: 0,
      terms: TERMS,
      partialPeriodRefund: false,
      endsAt: null,
    });
    expect(
      Object.keys((published.body as SubscriptionPlanVersionView).entitlements).sort(),
    ).toEqual(['analyticsDepth', 'feedAccess', 'promotedPlacements', 'staffSeats']);

    const listed = (await http().get(api('/subscription-plans')).expect(200))
      .body as CursorPage<SubscriptionPlanView>;
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]!.offers.map((offer) => [offer.version, offer.terms])).toEqual([
      [1, TERMS],
    ]);
  });

  it('subscribes once per key, accepting the terms; pays in the sandbox; reads the subscription, its entitlements and its invoices; cancels under a key', async () => {
    const plan = await publishPlan(harness);
    const body = { planVersionId: plan.version.id, acceptTerms: true };

    const unkeyed = await http()
      .post(subscription())
      .set('Authorization', owner)
      .send(body)
      .expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    for (const [key, refusedBody] of [
      ['terms-false', { ...body, acceptTerms: false }],
      ['terms-missing', { planVersionId: plan.version.id }],
      ['unknown-field', { ...body, listingAllowance: 10 }],
      ['not-a-version', { ...body, planVersionId: 'agency-pro' }],
    ] as const) {
      const response = await http()
        .post(subscription())
        .set('Authorization', owner)
        .set('Idempotency-Key', `subscribe-${key}`)
        .send(refusedBody)
        .expect(422);
      expect({ key, code: response.body.error.code }).toEqual({
        key,
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    expect(
      await harness.dataSource.query(`SELECT count(*)::int AS n FROM organization_subscriptions`),
    ).toEqual([{ n: 0 }]);

    const subscribed = await http()
      .post(subscription())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'subscribe-1')
      .send(body)
      .expect(201);
    const view = subscribed.body as SubscriptionView;
    expect(view).toMatchObject({
      organizationId: world.ownerOrganization,
      state: SubscriptionState.Pending,
      standing: SubscriptionStanding.Pending,
      plan: { id: plan.version.id, terms: TERMS },
      nextPlan: null,
      nextPlanFrom: null,
      cancelAtPeriodEnd: false,
      coveredUntil: null,
      entitlements: { source: 'baseline', standing: SubscriptionStanding.None },
      immediateUpgradeAvailable: true,
      version: 1,
    });
    expect(view.openInvoiceId).not.toBeNull();
    const replay = await http()
      .post(subscription())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'subscribe-1')
      .send(body)
      .expect(201);
    expect(replay.body).toEqual(view);
    const again = await http()
      .post(subscription())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'subscribe-2')
      .send(body)
      .expect(409);
    expect(again.body.error.code).toBe(ErrorCode.SUBSCRIPTION_EXISTS);

    const invoices = (
      await http().get(subscription('-invoices')).set('Authorization', owner).expect(200)
    ).body as CursorPage<SubscriptionInvoiceView>;
    expect(invoices.items).toEqual([
      expect.objectContaining({
        id: view.openInvoiceId,
        status: 'issued',
        period: { start: '2027-05-03', end: '2027-06-03' },
        fee: { amountMinor: 250_00, currency: 'GHS' },
        tax: { amountMinor: 0, currency: 'GHS' },
        total: { amountMinor: 250_00, currency: 'GHS' },
      }),
    ]);
    const pay = () =>
      http()
        .post(api(`/subscription-invoices/${view.openInvoiceId}/sandbox-payments`))
        .set('Authorization', owner)
        .set('Idempotency-Key', 'pay-key-1')
        .send({ outcome: 'succeeded' })
        .expect(201);
    const paid = (await pay()).body as SubscriptionInvoiceView;
    expect(paid).toMatchObject({ id: view.openInvoiceId, status: 'paid' });
    expect((await pay()).body).toEqual(paid);

    const live = (await http().get(subscription()).set('Authorization', owner).expect(200))
      .body as SubscriptionView;
    expect(live).toMatchObject({
      state: SubscriptionState.Live,
      standing: SubscriptionStanding.Paid,
      coveredUntil: '2027-06-03',
      openInvoiceId: null,
      dunning: null,
    });
    const held = (
      await http()
        .get(api(`/organizations/${world.ownerOrganization}/entitlements`))
        .set('Authorization', owner)
        .expect(200)
    ).body as OrganizationEntitlementsView;
    expect(held).toMatchObject({
      source: 'subscription',
      standing: SubscriptionStanding.Paid,
      planVersionId: plan.version.id,
      entitledUntil: '2027-06-17T00:00:00.000Z',
      entitlements: {
        promotedPlacements: [
          AdPlacement.SearchResult,
          AdPlacement.HomepageFeature,
          AdPlacement.LocalityFeature,
        ],
        analyticsDepth: AnalyticsDepth.Advanced,
        feedAccess: true,
        staffSeats: null,
      },
    });

    const change = (key: string | null, payload: Record<string, unknown>) => {
      const request = http().patch(subscription()).set('Authorization', owner);
      return (key === null ? request : request.set('Idempotency-Key', key)).send(payload);
    };
    expect((await change(null, { cancelAtPeriodEnd: true }).expect(400)).body.error.code).toBe(
      ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
    );
    for (const [key, payload] of [
      ['both', { cancelAtPeriodEnd: true, nextPlanVersionId: plan.version.id }],
      ['neither', {}],
      ['unknown', { cancelAtPeriodEnd: true, listingQuota: 3 }],
    ] as const) {
      expect((await change(`change-${key}`, payload).expect(422)).body.error.code).toBe(
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const cancelled = (await change('cancel-1', { cancelAtPeriodEnd: true }).expect(200))
      .body as SubscriptionView;
    expect(cancelled).toMatchObject({
      state: SubscriptionState.Live,
      cancelAtPeriodEnd: true,
      coveredUntil: '2027-06-03',
      version: live.version + 1,
    });
  });

  it('upgrades at once under a key, keeping the month paid for, and replays it; the next invoice is at the new price; while fee collection is off the dunning reads paused and its clock stops; a cheaper version waits for the month after the next invoice until an invoice has charged the upgrade, and then for the next month (ADS-021, ADS-022, ADS-024, settled 2026-12-15 and revised that day)', async () => {
    const cheap = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
    const dear = await publishPlan(harness);
    const subscribed = (
      await http()
        .post(subscription())
        .set('Authorization', owner)
        .set('Idempotency-Key', 'subscribe-cheap')
        .send({ planVersionId: cheap.version.id, acceptTerms: true })
        .expect(201)
    ).body as SubscriptionView;
    let bearer = owner;
    // An access token does not outlive a move of the clock by days.
    const now = async (instant: string) => {
      harness.clock.set(instant);
      bearer = `Bearer ${(await signedInAgain(harness, world.owner)).accessToken}`;
    };
    const pay = (invoiceId: string, key: string) =>
      http()
        .post(api(`/subscription-invoices/${invoiceId}/sandbox-payments`))
        .set('Authorization', bearer)
        .set('Idempotency-Key', key)
        .send({ outcome: 'succeeded' })
        .expect(201);
    await pay(subscribed.openInvoiceId!, 'pay-cheap');
    const change = (key: string, payload: Record<string, unknown>) =>
      http()
        .patch(subscription())
        .set('Authorization', bearer)
        .set('Idempotency-Key', key)
        .send(payload);
    const read = async () =>
      (await http().get(subscription()).set('Authorization', bearer).expect(200))
        .body as SubscriptionView;
    const billing = (collecting: boolean): SubscriptionBillingJob => {
      const job = harness.app.get(SubscriptionBillingJob);
      if (collecting) return job;
      const off: AppConfig = {
        ...harness.config,
        features: { ...harness.config.features, payments: false },
      };
      return new SubscriptionBillingJob(
        harness.dataSource,
        harness.clock,
        off,
        harness.app.get(JobRuns),
        harness.app.get(SubscriptionLifecycle),
        harness.app.get(FeeCollectionPauses),
      );
    };

    await now('2027-05-10T09:00:00.000Z');
    const upgraded = (await change('upgrade-1', { nextPlanVersionId: dear.version.id }).expect(200))
      .body as SubscriptionView;
    // In force at once; the month already paid for runs out on it, and
    // nothing falls due now.
    expect(upgraded).toMatchObject({
      state: SubscriptionState.Live,
      standing: SubscriptionStanding.Paid,
      plan: { id: dear.version.id },
      nextPlan: null,
      nextPlanFrom: null,
      coveredUntil: '2027-06-03',
      dunning: null,
      openInvoiceId: null,
      entitlements: {
        source: 'subscription',
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      },
      // The organization's one immediate upgrade until an invoice at its
      // price is paid (settled 2026-12-16).
      immediateUpgradeAvailable: false,
    });
    // Replayed under its key: the same answer, and nothing raised twice.
    expect(
      (await change('upgrade-1', { nextPlanVersionId: dear.version.id }).expect(200)).body,
    ).toEqual(upgraded);
    expect(
      await harness.dataSource.query(`SELECT count(*)::int AS n FROM subscription_period_upgrades`),
    ).toEqual([{ n: 1 }]);
    expect(
      await harness.dataSource.query(
        `SELECT count(*)::int AS n FROM subscription_invoices WHERE status = 'issued'`,
      ),
    ).toEqual([{ n: 0 }]);

    // Changed back before any invoice has charged the upgrade, the change
    // waits for the month after the next invoice: an upgrade is carried by
    // one invoice at its price first (ADR-0010, later still on 2026-12-15).
    // Cleared, nothing is waiting.
    const back = (
      await change('change-back-1', { nextPlanVersionId: cheap.version.id }).expect(200)
    ).body as SubscriptionView;
    expect(back).toMatchObject({
      plan: { id: dear.version.id },
      nextPlan: { id: cheap.version.id },
      nextPlanFrom: '2027-07-03',
      coveredUntil: '2027-06-03',
    });
    expect(
      (await change('clear-change-1', { nextPlanVersionId: null }).expect(200)).body,
    ).toMatchObject({
      plan: { id: dear.version.id },
      nextPlan: null,
      nextPlanFrom: null,
    });

    // The next invoice, when it falls due, is at the new price.
    await now('2027-05-27T09:00:00.000Z');
    expect((await billing(true).run()).outcome).toBe('succeeded');
    const renewalId = (await read()).openInvoiceId!;
    const renewal = (
      await http()
        .get(api(`/subscription-invoices/${renewalId}`))
        .set('Authorization', bearer)
        .expect(200)
    ).body as SubscriptionInvoiceView;
    expect(renewal).toMatchObject({
      status: 'issued',
      period: { start: '2027-06-03', end: '2027-07-03' },
      total: { amountMinor: 250_00, currency: 'GHS' },
    });

    // Left unpaid, the month's sequence starts when the cover ends.
    await now('2027-06-03T09:00:00.000Z');
    expect((await read()).dunning).toMatchObject({
      invoiceId: renewalId,
      startedOn: '2027-06-03',
      lapsesOn: '2027-06-17',
      paused: false,
    });
    // Collection goes off: the job records the pause, and the clock stops.
    await now('2027-06-05T09:00:00.000Z');
    expect((await billing(false).run()).outcome).toBe('succeeded');
    await now('2027-06-06T09:00:00.000Z');
    expect((await read()).dunning).toMatchObject({
      invoiceId: renewalId,
      paused: true,
      // A day off moves the end a day later, assuming collection resumes now.
      lapsesOn: '2027-06-18',
    });
    // Back on: it resumes where it stopped, a day later than it began.
    expect((await billing(true).run()).outcome).toBe('succeeded');
    expect((await read()).dunning).toMatchObject({ paused: false, lapsesOn: '2027-06-18' });

    await pay(renewalId, 'pay-dear');
    expect(await read()).toMatchObject({
      standing: SubscriptionStanding.Paid,
      plan: { id: dear.version.id },
      coveredUntil: '2027-07-03',
      dunning: null,
      openInvoiceId: null,
      // Paid at the upgraded price: the next upgrade is in force at once again.
      immediateUpgradeAvailable: true,
    });

    // A cheaper version is not an upgrade: it waits for the next month.
    const scheduled = (
      await change('downgrade-1', { nextPlanVersionId: cheap.version.id }).expect(200)
    ).body as SubscriptionView;
    // Once an invoice has charged the upgrade, from the next month, as any
    // change is.
    expect(scheduled).toMatchObject({
      standing: SubscriptionStanding.Paid,
      plan: { id: dear.version.id },
      nextPlan: { id: cheap.version.id },
      nextPlanFrom: '2027-07-03',
      coveredUntil: '2027-07-03',
    });
  });

  it('after an upgrade taken at once and cancelled, subscribing again does not reset it: the next upgrade waits for its invoice, the response says so, and it is in force with the month that invoice pays for (ADS-021, ADS-025, settled 2026-12-16)', async () => {
    const cheap = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
    const dear = await publishPlan(harness);
    let bearer = owner;
    // An access token does not outlive a move of the clock by days.
    const now = async (instant: string) => {
      harness.clock.set(instant);
      bearer = `Bearer ${(await signedInAgain(harness, world.owner)).accessToken}`;
    };
    const subscribeTo = async (planVersionId: string, key: string) =>
      (
        await http()
          .post(subscription())
          .set('Authorization', bearer)
          .set('Idempotency-Key', key)
          .send({ planVersionId, acceptTerms: true })
          .expect(201)
      ).body as SubscriptionView;
    const pay = (invoiceId: string, key: string) =>
      http()
        .post(api(`/subscription-invoices/${invoiceId}/sandbox-payments`))
        .set('Authorization', bearer)
        .set('Idempotency-Key', key)
        .send({ outcome: 'succeeded' })
        .expect(201);
    const change = (key: string, payload: Record<string, unknown>) =>
      http()
        .patch(subscription())
        .set('Authorization', bearer)
        .set('Idempotency-Key', key)
        .send(payload)
        .expect(200);
    const read = async () =>
      (await http().get(subscription()).set('Authorization', bearer).expect(200))
        .body as SubscriptionView;

    const first = await subscribeTo(cheap.version.id, 'subscribe-first');
    await pay(first.openInvoiceId!, 'pay-first');
    await now('2027-05-04T09:00:00.000Z');
    expect(
      (await change('upgrade-first', { nextPlanVersionId: dear.version.id })).body,
    ).toMatchObject({ plan: { id: dear.version.id }, immediateUpgradeAvailable: false });
    await now('2027-05-05T09:00:00.000Z');
    await change('cancel-first', { cancelAtPeriodEnd: true });

    // The cover ends; the organization subscribes again.
    await now('2027-06-03T09:00:00.000Z');
    const second = await subscribeTo(cheap.version.id, 'subscribe-second');
    expect(second.id).not.toBe(first.id);
    expect(second.immediateUpgradeAvailable).toBe(false);
    await pay(second.openInvoiceId!, 'pay-second');

    await now('2027-06-04T09:00:00.000Z');
    const waiting = (await change('upgrade-second', { nextPlanVersionId: dear.version.id }))
      .body as SubscriptionView;
    expect(waiting).toMatchObject({
      id: second.id,
      plan: { id: cheap.version.id },
      nextPlan: { id: dear.version.id },
      nextPlanFrom: '2027-07-03',
      coveredUntil: '2027-07-03',
      openInvoiceId: null,
      entitlements: { planVersionId: cheap.version.id },
      immediateUpgradeAvailable: false,
    });
    // Replayed under its key: the same answer.
    expect((await change('upgrade-second', { nextPlanVersionId: dear.version.id })).body).toEqual(
      waiting,
    );
    expect(
      await harness.dataSource.query(`SELECT count(*)::int AS n FROM subscription_period_upgrades`),
    ).toEqual([{ n: 1 }]);

    // Its invoice is the next, at its price.
    await now('2027-06-26T09:00:00.000Z');
    expect((await harness.app.get(SubscriptionBillingJob).run()).outcome).toBe('succeeded');
    const renewalId = (await read()).openInvoiceId!;
    expect(
      (
        await http()
          .get(api(`/subscription-invoices/${renewalId}`))
          .set('Authorization', bearer)
          .expect(200)
      ).body,
    ).toMatchObject({
      period: { start: '2027-07-03', end: '2027-08-03' },
      total: { amountMinor: 250_00, currency: 'GHS' },
    });
    await pay(renewalId, 'pay-renewal');
    expect(await read()).toMatchObject({
      plan: { id: dear.version.id },
      nextPlan: null,
      nextPlanFrom: null,
      coveredUntil: '2027-08-03',
      // Paid in advance: the month in force runs out on its own version.
      entitlements: { planVersionId: cheap.version.id },
      immediateUpgradeAvailable: true,
    });
    await now('2027-07-03T09:00:00.000Z');
    expect(
      (
        await http()
          .get(api(`/organizations/${world.ownerOrganization}/entitlements`))
          .set('Authorization', bearer)
          .expect(200)
      ).body,
    ).toMatchObject({ planVersionId: dear.version.id, standing: SubscriptionStanding.Paid });
  });

  it('refuses, on every subscription route, another organization’s administrator and anyone signed out; a member who is not its administrator reads and changes nothing; nothing is written', async () => {
    const document = buildOpenApiDocument(harness.app);
    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      [
        api('/organizations/{organizationId}/subscription'),
        api('/organizations/{organizationId}/entitlements'),
        api('/subscription-invoices'),
      ].some((prefix) => path.startsWith(prefix))
        ? (['get', 'post', 'put', 'patch', 'delete'] as const)
            .filter((method) => item[method])
            .map((method) => ({ method, path }))
        : [],
    );
    expect(operations.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort()).toEqual([
      'GET /api/v1/organizations/{organizationId}/entitlements',
      'GET /api/v1/organizations/{organizationId}/subscription',
      'GET /api/v1/organizations/{organizationId}/subscription-invoices',
      'GET /api/v1/subscription-invoices/{invoiceId}',
      'PATCH /api/v1/organizations/{organizationId}/subscription',
      'POST /api/v1/organizations/{organizationId}/subscription',
      'POST /api/v1/subscription-invoices/{invoiceId}/sandbox-payments',
    ]);

    const plan = await publishPlan(harness);
    const view = (
      await http()
        .post(subscription())
        .set('Authorization', owner)
        .set('Idempotency-Key', 'subscribe-1')
        .send({ planVersionId: plan.version.id, acceptTerms: true })
        .expect(201)
    ).body as SubscriptionView;
    const snapshot = () =>
      harness.dataSource.query(
        `SELECT (SELECT count(*) FROM organization_subscriptions)::int AS subscriptions,
                (SELECT count(*) FROM subscription_invoices)::int AS invoices,
                (SELECT count(*) FROM subscription_periods)::int AS periods,
                (SELECT count(*) FROM subscription_payment_events)::int AS events,
                (SELECT count(*) FROM payment_inbox)::int AS inbox,
                (SELECT count(*) FROM ledger_postings WHERE kind = 'subscription_paid')::int AS postings,
                (SELECT count(*) FROM audit_events WHERE action LIKE 'subscription%')::int AS audits,
                (SELECT row_to_json(s) FROM organization_subscriptions s WHERE s.id = $1)::text AS row`,
        [view.id],
      );
    const before = await snapshot();

    const url = (path: string) =>
      path
        .replace('{organizationId}', world.ownerOrganization)
        .replace('{invoiceId}', view.openInvoiceId!);
    const send = (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      path: string,
      who: string,
    ) => {
      let request = http()[method](url(path)).set('Authorization', who);
      if (method === 'post' || method === 'patch') {
        request = request.set('Idempotency-Key', `rival-${method}-${path.length}-${who.length}`);
      }
      if (path.endsWith('/sandbox-payments')) return request.send({ outcome: 'succeeded' });
      if (method === 'post')
        return request.send({ planVersionId: plan.version.id, acceptTerms: true });
      if (method === 'patch') return request.send({ cancelAtPeriodEnd: true });
      return request;
    };
    for (const { method, path } of operations) {
      const route = `${method.toUpperCase()} ${path}`;
      const rival = await send(method, path, agent);
      expect({ route, status: rival.status }).toEqual({ route, status: 404 });
      expect(rival.body.error.code).toBe(ErrorCode.NOT_FOUND);
      const anonymous = await http()[method](url(path));
      expect({ route, status: anonymous.status }).toEqual({ route, status: 401 });
    }
    const member = await person(harness, 'member@owner.test');
    await addMember(harness, world.owner, world.ownerOrganization, member, OrganizationRole.Agent);
    for (const { method, path } of operations) {
      const route = `${method.toUpperCase()} ${path}`;
      const response = await send(method, path, `Bearer ${member.accessToken}`);
      expect({ route, status: response.status }).toEqual({
        route,
        status: method === 'get' ? 200 : 403,
      });
    }
    // The catalogue's own routes: a platform administrator's alone.
    for (const path of [
      api('/admin/subscription-plans'),
      api(`/admin/subscription-plans/${plan.plan.id}/versions`),
    ]) {
      for (const who of [owner, agent, `Bearer ${member.accessToken}`]) {
        const response = await http()
          .post(path)
          .set('Authorization', who)
          .set('Idempotency-Key', `catalogue-${path.length}-${who.length}`)
          .send(path.endsWith('versions') ? VERSION : { code: 'rival-plan', name: 'Rival' });
        expect({ path, status: response.status }).toEqual({ path, status: 403 });
      }
      expect((await http().post(path).send({})).status).toBe(401);
    }
    expect(await snapshot()).toEqual(before);
  });
});
