import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AdCampaignState,
  AdDeliveryStop,
  AnalyticsDepth,
  DUNNING_SCHEDULE,
  ErrorCode,
  ListingIntent,
  OrganizationRole,
  PlatformRole,
  SUBSCRIPTION_DUNNING_DAYS,
  SearchPlacement,
  SubscriptionStanding,
  SubscriptionState,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import {
  ChangeAdCampaignUseCase,
  GetAdCampaignUseCase,
  type AdCampaignRecord,
} from '../../src/modules/advertising/application/ad-campaigns.use-cases';
import { AdDelivery } from '../../src/modules/advertising/application/ad-delivery';
import type { Viewer } from '../../src/modules/advertising/domain/advertising-rules';
import { ListingFeeLapseJob } from '../../src/modules/fees/application/fee-publication';
import { RunFeeReconciliationUseCase } from '../../src/modules/fees/application/fee-reconciliation.use-cases';
import { OrganizationEntitlements } from '../../src/modules/fees/application/subscriptions/entitlements';
import { ApplySubscriptionPaymentUseCase } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import {
  CreateSubscriptionPlanUseCase,
  ListSubscriptionPlansUseCase,
  PublishSubscriptionPlanVersionUseCase,
  type PlanVersionRecord,
} from '../../src/modules/fees/application/subscriptions/subscription-plans.use-cases';
import {
  GetEntitlementsUseCase,
  GetSubscriptionInvoiceUseCase,
  GetSubscriptionUseCase,
  SubscribeUseCase,
  type SubscriptionRecord,
} from '../../src/modules/fees/application/subscriptions/subscriptions.use-cases';
import { ListingDirectory } from '../../src/modules/listings/application/listing-directory';
import type { VerifiedPaymentEvent } from '../../src/modules/payments/domain/payment-gateway';
import {
  PaymentEventRouter,
  PaymentInbox,
  SandboxPaymentGateway,
} from '../../src/modules/payments/public';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { criteriaFrom } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import {
  AdChargeUnit,
  AdPlacement,
  priceSlot,
  startCampaign,
  viewer,
  type AdvertisingWorld,
} from '../support/advertising-flows';
import { catalogueWorld, moderatorOf, publish, readyListing } from '../support/catalogue-flows';
import {
  applyFeeEvent,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson, type Person } from '../support/organization-flows';
import {
  EVERYTHING,
  LITTLE,
  TERMS,
  changeSubscription,
  paySubscription,
  publishPlan,
  runSubscriptionBilling,
  subscribe,
} from '../support/subscription-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly details?: ReadonlyArray<{ field: string; rule: string; message: string }>;
}

interface InvoiceRow {
  readonly id: string;
  readonly status: string;
  readonly void_reason: string | null;
  readonly start: string;
  readonly end: string;
  readonly total: string;
  readonly plan_version_id: string;
}

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

/** Every table whose rows say what is listed, what it owes, and what is found (CR-001). */
const SUPPLY_TABLES = [
  'listings',
  'listing_publications',
  'listing_revisions',
  'listing_reviews',
  'listing_fee_invoices',
  'listing_fee_periods',
  'listing_fee_payment_events',
  'listing_fee_reminders',
  'listing_fee_disputes',
  'listing_fee_chargebacks',
  'search_documents',
  'search_promotions',
] as const;

const SUBSCRIPTION_TABLES = [
  'subscription_plans',
  'subscription_plan_versions',
  'organization_subscriptions',
  'subscription_invoices',
  'subscription_periods',
  'subscription_payment_events',
  'subscription_dunning_notices',
] as const;

/** What an organization holds with no subscription in force, the harness's seats unlimited. */
const BASELINE = {
  promotedPlacements: [],
  analyticsDepth: AnalyticsDepth.Basic,
  feedAccess: false,
  staffSeats: null,
};

/**
 * Phase 8 slice 3: subscriptions and entitlements (ADS-020 to ADS-026, and
 * ORG-027 as CR-001 amends it). A subscription buys capability: promoted
 * placements, analytics depth, feed access and staff seats. It never
 * grants, limits or meters a listing, and nothing it does reaches supply.
 * Staff seats have their own spec, `subscription-seats.spec.ts`; fee
 * collection switched off, `subscription-billing-off.spec.ts`.
 */
describe('subscriptions and entitlements (ADS-020 to ADS-026)', () => {
  let harness: ApplicationHarness;
  let world: AdvertisingWorld;
  let looks = 0;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const at = (instant: string) => harness.clock.set(instant);
  const owner = () => signedInAgain(harness, world.owner);
  const agent = () => signedInAgain(harness, world.agent);
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as { driverError?: Refusal }).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const held = (organizationId = world.ownerOrganization, instant?: Date) =>
    use(OrganizationEntitlements).of(null, organizationId, instant);
  const invoicesOf = (subscriptionId: string) =>
    query<InvoiceRow[]>(
      `SELECT id, status, void_reason, to_char(period_start, 'YYYY-MM-DD') AS start,
              to_char(period_end, 'YYYY-MM-DD') AS "end", total_amount_minor::text AS total,
              plan_version_id
         FROM subscription_invoices WHERE subscription_id = $1 ORDER BY period_start, issued_at`,
      [subscriptionId],
    );
  const periodsOf = (subscriptionId: string) =>
    query<Array<{ kind: string; period: string }>>(
      `SELECT kind, period::text AS period FROM subscription_periods
        WHERE subscription_id = $1 ORDER BY lower(period)`,
      [subscriptionId],
    );
  const stateOf = async (subscriptionId: string) =>
    (
      await query<Array<{ state: string; end_reason: string | null }>>(
        `SELECT state, end_reason FROM organization_subscriptions WHERE id = $1`,
        [subscriptionId],
      )
    )[0];
  const postingsOf = (invoiceId: string) =>
    query<Array<{ clearing: string; revenue: string }>>(
      `SELECT (SELECT sum(l.amount_minor) FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
                WHERE l.posting_id = p.id AND a.type = 'provider_clearing')::text AS clearing,
              (SELECT sum(l.amount_minor) FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
                WHERE l.posting_id = p.id AND a.type = 'platform_revenue')::text AS revenue
         FROM ledger_postings p
        WHERE p.kind = 'subscription_paid' AND p.source_type = 'subscription_invoice' AND p.source_id = $1`,
      [invoiceId],
    );
  const noticesOf = (kind: string) =>
    query<Array<{ reason: string; details: Record<string, unknown> }>>(
      `SELECT reason, details FROM organization_notices WHERE kind = $1 ORDER BY created_at, id`,
      [kind],
    );
  /** A verified provider event for an invoice, for applying straight to the use-case. */
  const eventFor = async (
    invoiceId: string,
    overrides: Partial<VerifiedPaymentEvent> = {},
  ): Promise<VerifiedPaymentEvent> => {
    const [row] = await query<
      Array<{ provider: string; reference: string; total: string; currency: string }>
    >(
      `SELECT provider, provider_reference AS reference, total_amount_minor::text AS total, currency
         FROM subscription_invoices WHERE id = $1`,
      [invoiceId],
    );
    return {
      provider: row!.provider,
      id: `sbx_evt_${randomUUID()}`,
      type: 'payment.succeeded',
      providerReference: row!.reference,
      amountMinor: Number(row!.total),
      currency: row!.currency,
      occurredAt: harness.clock.now(),
      ...overrides,
    };
  };
  const apply = (event: VerifiedPaymentEvent) => use(ApplySubscriptionPaymentUseCase).apply(event);
  const search = (who: Viewer) =>
    use(SearchListingsUseCase).execute(
      criteriaFrom({ intent: ListingIntent.LongTermRent }),
      { limit: 50 },
      who,
    );
  const promotedNow = async () =>
    (await search(viewer((looks += 1)))).items.filter(
      (item) => item.placement === SearchPlacement.Promoted,
    );
  const subscribedAndPaid = async (
    plan: PlanVersionRecord,
    organizationId = world.ownerOrganization,
    who?: Person,
  ): Promise<SubscriptionRecord> => {
    const administrator = who ?? (await owner());
    const record = await subscribe(harness, administrator, organizationId, plan.version.id);
    await paySubscription(harness, administrator, record.openInvoiceId!);
    await harness.deliverOutbox();
    return record;
  };
  const jobRuns = async (runs: number) => {
    const results = await Promise.all(
      Array.from({ length: runs }, () => runSubscriptionBilling(harness)),
    );
    expect(results.map((result) => result.outcome)).toEqual(results.map(() => 'succeeded'));
  };
  const campaignOf = async (record: AdCampaignRecord) =>
    use(GetAdCampaignUseCase).execute(
      await (await owner()).subject(),
      record.campaign.organizationId,
      record.campaign.id,
    );
  const campaignRow = async (campaignId: string) =>
    (
      await query<Array<{ row: Record<string, unknown> }>>(
        `SELECT to_jsonb(c) AS row FROM ad_campaigns c WHERE id = $1`,
        [campaignId],
      )
    )[0]!.row;
  const changeCampaign = async (record: AdCampaignRecord, state: AdCampaignState) => {
    const current = await campaignOf(record);
    return use(ChangeAdCampaignUseCase).execute(
      await (await owner()).subject(),
      world.ownerOrganization,
      record.campaign.id,
      { version: current.campaign.version, state },
    );
  };
  const campaignFor120Days = async () =>
    startCampaign(
      harness,
      { ...world, owner: await owner() },
      { endsAt: new Date(harness.clock.nowMs() + 120 * DAY_MS), budgetMinor: 1_000_000 },
    );

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    use(SandboxPaymentGateway).resetSettlement();
    at(START);
    const base = await catalogueWorld(harness);
    const moderator = await moderatorOf(harness);
    const listingId = await readyListing(harness, base, moderator, 'owner');
    await publish(harness, base.owner, listingId);
    await harness.deliverOutbox();
    world = { ...base, moderator, listingId };
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 100);
  });

  /* ================================================================ the catalogue */

  describe('the plans (ADS-020, ADS-025, ADS-026)', () => {
    it('grants four named capabilities, and no column or field anywhere counts, allows or meters listings (ADS-020, CR-001)', async () => {
      const plan = await publishPlan(harness, { entitlements: EVERYTHING });
      expect(plan.version).toMatchObject({
        priceMinor: '25000',
        currency: 'GHS',
        promotedPlacements: EVERYTHING.promotedPlacements,
        analyticsDepth: AnalyticsDepth.Advanced,
        feedAccess: true,
        staffSeats: 10,
      });

      await subscribedAndPaid(plan);
      const now = await held();
      expect(Object.keys(now.entitlements).sort()).toEqual([
        'analyticsDepth',
        'feedAccess',
        'promotedPlacements',
        'staffSeats',
      ]);
      expect(
        await query(
          `SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ANY ($1)
              AND column_name ~ '(listing|quota|allowance|overage|limit)'`,
          [[...SUBSCRIPTION_TABLES]],
        ),
      ).toEqual([]);
      const [entitlements] = await query<Array<{ result: string }>>(
        `SELECT pg_get_function_result('pmtp_organization_entitlements(uuid, timestamptz)'::regprocedure) AS result`,
      );
      expect(entitlements!.result).not.toMatch(/listing|quota|allowance|overage/);
    });

    it('shows each version’s terms before purchase, never changes a published one, and puts a promotion after a standard version', async () => {
      const administrator = await feeAdministrator(harness);
      const subject = await administrator.subject();
      const { id: planId } = await use(CreateSubscriptionPlanUseCase).execute(subject, {
        code: 'agency-pro',
        name: 'Agency Pro',
      });
      const version = (input: { priceMinor: number; endsAt?: Date }) =>
        use(PublishSubscriptionPlanVersionUseCase).execute(subject, planId, {
          price: { amountMinor: input.priceMinor, currency: asCurrencyCode('GHS') },
          entitlements: EVERYTHING,
          trialDays: 0,
          terms: TERMS,
          ...(input.endsAt ? { endsAt: input.endsAt.toISOString() as never } : {}),
        });

      // A promotion ends into a standard version, so one comes first (ADS-026).
      expect(
        await refusalOf(() =>
          version({ priceMinor: 150_00, endsAt: new Date(harness.clock.nowMs() + 20 * DAY_MS) }),
        ),
      ).toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'endsAt' })],
      });
      const standard = await version({ priceMinor: 250_00 });
      const promotion = await version({
        priceMinor: 150_00,
        endsAt: new Date(harness.clock.nowMs() + 20 * DAY_MS),
      });
      expect([standard.version.version, promotion.version.version]).toEqual([1, 2]);
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
               tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
               trial_days, terms, available_from, created_by, created_at)
             SELECT $1, plan_id, 9, price_minor, currency, tax_treatment, promoted_placements,
                    analytics_depth, feed_access, staff_seats, trial_days, terms, available_from,
                    created_by, created_at
               FROM subscription_plan_versions WHERE id = $2`,
            [randomUUID(), standard.version.id],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_plan_versions_in_order' });

      const page = await use(ListSubscriptionPlansUseCase).execute({ limit: 10 });
      expect(page.items).toHaveLength(1);
      expect(
        page.items[0]!.offers.map((offer) => [offer.version, offer.priceMinor, offer.terms]),
      ).toEqual([
        [2, '15000', TERMS],
        [1, '25000', TERMS],
      ]);

      expect(
        await refusalOf(() =>
          query(`UPDATE subscription_plan_versions SET price_minor = 1 WHERE id = $1`, [
            standard.version.id,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_plan_versions_immutable' });
      expect(
        await refusalOf(() => query(`DELETE FROM subscription_plans WHERE id = $1`, [planId])),
      ).toMatchObject({ code: '23514', constraint: 'subscription_plans_immutable' });
      expect(
        await refusalOf(async () =>
          use(CreateSubscriptionPlanUseCase).execute(subject, {
            code: 'agency-pro',
            name: 'Again',
          }),
        ),
      ).toMatchObject({ code: ErrorCode.CONFLICT });
      // An organization's administrator manages its subscription, not the catalogue.
      expect(
        await refusalOf(async () =>
          use(CreateSubscriptionPlanUseCase).execute(await (await owner()).subject(), {
            code: 'mine',
            name: 'Mine',
          }),
        ),
      ).toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('ends a promotion by itself: the next month is billed at the standard version, with nobody acting (ADS-026)', async () => {
      const standard = await publishPlan(harness, { priceMinor: 250_00 });
      const promotion = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 150_00,
        endsAt: new Date(harness.clock.nowMs() + 20 * DAY_MS),
      });
      const record = await subscribedAndPaid(promotion);
      expect((await invoicesOf(record.subscription.id))[0]!.total).toBe('15000');

      at('2027-05-27T00:00:00.000Z');
      await jobRuns(1);
      const next = (await invoicesOf(record.subscription.id))[1]!;
      expect(next).toMatchObject({
        start: '2027-06-03',
        total: '25000',
        plan_version_id: standard.version.id,
      });
      // Ended, the promotion is no longer offered to anyone.
      expect(
        await refusalOf(async () =>
          subscribe(harness, await agent(), world.agency, promotion.version.id),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_PLAN_NOT_OFFERED });
      await paySubscription(harness, await owner(), next.id);
      expect((await stateOf(record.subscription.id))!.state).toBe(SubscriptionState.Live);
      at('2027-06-03T00:00:00.000Z');
      expect((await held()).planVersionId).toBe(standard.version.id);
    });
  });

  /* ================================================================ subscribing */

  describe('subscribing (ADS-020, ADS-021, ADS-023, ADS-025)', () => {
    it('grants nothing while its first invoice is unpaid; the verified payment makes it live, grants the month and posts it to the ledger', async () => {
      const plan = await publishPlan(harness, { entitlements: EVERYTHING });
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      expect(record.subscription.state).toBe(SubscriptionState.Pending);
      expect(record.standing).toBe(SubscriptionStanding.Pending);
      expect(record.subscription.termsAcceptedAt).toEqual(record.subscription.startedAt);
      expect(await invoicesOf(record.subscription.id)).toEqual([
        expect.objectContaining({
          id: record.openInvoiceId,
          status: 'issued',
          start: '2027-05-03',
          end: '2027-06-03',
          total: '25000',
        }),
      ]);
      expect(await held()).toMatchObject({ source: 'baseline', entitlements: BASELINE });
      const refusal = await refusalOf(async () => campaignFor120Days());
      expect(refusal).toMatchObject({
        code: ErrorCode.ENTITLEMENT_REQUIRED,
        details: [expect.objectContaining({ field: 'promoted_placements', rule: 'entitlement' })],
      });
      expect(refusal.details![0]!.message).toContain(
        `GET /subscription-plans, then POST or PATCH /organizations/${world.ownerOrganization}/subscription`,
      );

      const paid = await paySubscription(harness, await owner(), record.openInvoiceId!);
      expect(paid.status).toBe('paid');
      expect(await stateOf(record.subscription.id)).toEqual({ state: 'live', end_reason: null });
      expect(await periodsOf(record.subscription.id)).toEqual([
        { kind: 'paid', period: '[2027-05-03,2027-06-03)' },
      ]);
      expect(await postingsOf(paid.id)).toEqual([{ clearing: '25000', revenue: '-25000' }]);
      expect(await held()).toMatchObject({
        source: 'subscription',
        standing: SubscriptionStanding.Paid,
        coveredUntil: '2027-06-03',
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      await harness.deliverOutbox();
      expect((await noticesOf('subscription_invoice_paid')).map((n) => n.reason)).toEqual([
        'The subscription for 2027-05-03 to 2027-06-03 was paid.',
      ]);
      // From this request on, a campaign may use the placements.
      expect((await campaignFor120Days()).entitledPlacements).toEqual([AdPlacement.SearchResult]);
      expect(await promotedNow()).toHaveLength(1);

      // The function reads the state as well as the dates. No path ends a
      // subscription inside a paid month today; if one did, the month would
      // grant nothing more.
      await query(
        `UPDATE organization_subscriptions
            SET state = 'ended', end_reason = 'cancelled', ended_at = $2, version = version + 1
          WHERE id = $1`,
        [record.subscription.id, harness.clock.now()],
      );
      expect(await periodsOf(record.subscription.id)).toHaveLength(1);
      expect(await held()).toMatchObject({ source: 'baseline', entitlements: BASELINE });
    });

    it('reads each advertiser’s entitlements once per request, however many campaigns it runs, and keeps nothing for the next request (ADS-021)', async () => {
      const top = await publishPlan(harness, { entitlements: EVERYTHING });
      const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
      const owners = await subscribedAndPaid(top);
      const ownerCampaigns = [await campaignFor120Days(), await campaignFor120Days()];

      // The agency advertises its own listing, then moves to a plan without
      // the placement from its next month.
      const agencyListing = await readyListing(harness, world, world.moderator, 'agency');
      await publish(harness, await agent(), agencyListing);
      await harness.deliverOutbox();
      const agencys = await subscribedAndPaid(top, world.agency, await agent());
      const asAgency = {
        ...world,
        owner: await agent(),
        ownerOrganization: world.agency,
        listingId: agencyListing,
      };
      const agencyCampaigns = [
        await startCampaign(harness, asAgency, {
          endsAt: new Date(harness.clock.nowMs() + 120 * DAY_MS),
          budgetMinor: 1_000_000,
        }),
        await startCampaign(harness, asAgency, {
          endsAt: new Date(harness.clock.nowMs() + 120 * DAY_MS),
          budgetMinor: 1_000_000,
        }),
      ];
      await changeSubscription(harness, await agent(), world.agency, {
        nextPlanVersionId: basic.version.id,
      });
      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);
      for (const [record, administrator] of [
        [owners, await owner()],
        [agencys, await agent()],
      ] as const) {
        const renewal = (await invoicesOf(record.subscription.id)).find(
          (invoice) => invoice.status === 'issued',
        )!;
        await paySubscription(harness, administrator, renewal.id);
      }

      const entitlements = use(OrganizationEntitlements);
      const asked = vi.spyOn(entitlements, 'holdingPlacement');
      try {
        const candidatesAt = async (instant: string) =>
          (await use(AdDelivery).candidates(AdPlacement.SearchResult, new Date(instant), null)).map(
            (candidate) => candidate.campaignId,
          );

        // In May both hold the placement: four campaigns, two advertisers, one read.
        expect((await candidatesAt('2027-05-28T09:00:00.000Z')).sort()).toEqual(
          [...ownerCampaigns, ...agencyCampaigns].map((record) => record.campaign.id).sort(),
        );
        expect(asked).toHaveBeenCalledTimes(1);
        expect([...asked.mock.calls[0]![1]].sort()).toEqual(
          [world.ownerOrganization, world.agency].sort(),
        );

        // In June the agency's plan has no placement. Read again, at this
        // request: its campaigns drop out, and nothing was kept from the last.
        expect((await candidatesAt('2027-06-03T00:00:00.000Z')).sort()).toEqual(
          ownerCampaigns.map((record) => record.campaign.id).sort(),
        );
        expect(asked).toHaveBeenCalledTimes(2);
        expect([...asked.mock.calls[1]![1]].sort()).toEqual(
          [world.ownerOrganization, world.agency].sort(),
        );
        expect(await asked.mock.results[1]!.value).toEqual([world.ownerOrganization]);
      } finally {
        asked.mockRestore();
      }
    });

    it('applies the same verified event once, and the same Idempotency-Key returns the same subscription', async () => {
      const plan = await publishPlan(harness);
      const key = `subscribe-${randomUUID()}`;
      const first = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
        key,
      );
      const event = await eventFor(first.openInvoiceId!);
      expect(await apply(event)).toMatchObject({ outcome: 'paid', duplicate: false });
      expect(await apply(event)).toMatchObject({ outcome: 'paid', duplicate: true });
      expect(await periodsOf(first.subscription.id)).toHaveLength(1);
      expect(await postingsOf(first.openInvoiceId!)).toHaveLength(1);
      expect(
        await refusalOf(() => query(`UPDATE subscription_payment_events SET note = 'edited'`)),
      ).toMatchObject({ code: '23514', constraint: 'subscription_payment_events_immutable' });
      // The application finds a repeated event under the subscription's lock,
      // before it applies anything. The database refuses one written past it.
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO subscription_payment_events (id, provider, provider_event_id, type,
               provider_reference, amount_minor, currency, occurred_at, received_at, invoice_id,
               outcome, reconciliation_reason, note)
             SELECT $1, provider, provider_event_id, type, provider_reference, amount_minor,
                    currency, occurred_at, received_at, invoice_id, outcome,
                    reconciliation_reason, note
               FROM subscription_payment_events`,
            [randomUUID()],
          ),
        ),
      ).toMatchObject({ code: '23505', constraint: 'subscription_payment_events_once' });
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
               trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
               started_at, version)
             SELECT $1, organization_id, plan_version_id, 'pending', NULL, false, now(),
                    'another-raw-key', started_by, now(), 1
               FROM organization_subscriptions WHERE id = $2`,
            [randomUUID(), first.subscription.id],
          ),
        ),
      ).toMatchObject({ code: '23505', constraint: 'organization_subscriptions_one_live' });

      const again = await use(SubscribeUseCase).execute(
        await (await owner()).subject(),
        world.ownerOrganization,
        { planVersionId: plan.version.id as never, acceptTerms: true },
        key,
      );
      expect(again.replayed).toBe(true);
      expect(again.record.subscription.id).toBe(first.subscription.id);
      expect(
        await refusalOf(async () =>
          subscribe(harness, await owner(), world.ownerOrganization, plan.version.id),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_EXISTS });
      expect(await query(`SELECT count(*)::int AS n FROM organization_subscriptions`)).toEqual([
        { n: 1 },
      ]);
    });

    it('starts one subscription when six requests race under different keys, in rounds', async () => {
      const plan = await publishPlan(harness);
      for (let round = 0; round < 3; round += 1) {
        const administrator = await owner();
        const outcomes = await Promise.allSettled(
          Array.from({ length: 6 }, () =>
            subscribe(harness, administrator, world.ownerOrganization, plan.version.id),
          ),
        );
        const won = outcomes.filter((outcome) => outcome.status === 'fulfilled');
        expect(won).toHaveLength(1);
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') {
            expect(outcome.reason).toMatchObject({ code: ErrorCode.SUBSCRIPTION_EXISTS });
          }
        }
        expect(
          await query(
            `SELECT count(*)::int AS open,
                    (SELECT count(*)::int FROM subscription_invoices WHERE status = 'issued') AS invoices
               FROM organization_subscriptions WHERE state IN ('pending', 'live')`,
          ),
        ).toEqual([{ open: 1, invoices: 1 }]);
        // Cancelled while pending, it ends at once and its invoice is void: room for the next round.
        const cancelled = await changeSubscription(
          harness,
          administrator,
          world.ownerOrganization,
          {
            cancelAtPeriodEnd: true,
          },
        );
        expect(cancelled.subscription).toMatchObject({ state: 'ended', endReason: 'cancelled' });
        expect((await invoicesOf(cancelled.subscription.id))[0]).toMatchObject({
          status: 'void',
          void_reason: 'cancelled',
        });
      }
      expect(await query(`SELECT count(*)::int AS n FROM organization_subscriptions`)).toEqual([
        { n: 3 },
      ]);
      const [earliest] = await query<Array<{ id: string }>>(
        `SELECT id FROM organization_subscriptions ORDER BY started_at, id LIMIT 1`,
      );
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
               trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
               started_at, version)
             SELECT $1, organization_id, plan_version_id, 'pending', NULL, false, now(),
                    subscribe_key, started_by, now(), 1
               FROM organization_subscriptions WHERE id = $2`,
            [randomUUID(), earliest!.id],
          ),
        ),
      ).toMatchObject({ code: '23505', constraint: 'organization_subscriptions_subscribe_once' });
    });

    it('refuses a version not on offer: unknown, not yet available, or a promotion that has ended', async () => {
      const administrator = await feeAdministrator(harness);
      const standard = await publishPlan(harness);
      const later = await use(PublishSubscriptionPlanVersionUseCase).execute(
        await administrator.subject(),
        standard.plan.id,
        {
          price: { amountMinor: 300_00, currency: asCurrencyCode('GHS') },
          entitlements: EVERYTHING,
          trialDays: 0,
          terms: TERMS,
          availableFrom: new Date(harness.clock.nowMs() + 5 * DAY_MS).toISOString() as never,
        },
      );
      const promotion = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 100_00,
        endsAt: new Date(harness.clock.nowMs() + DAY_MS),
      });
      at('2027-05-05T09:00:00.000Z');
      for (const versionId of [randomUUID(), later.version.id, promotion.version.id]) {
        expect(
          await refusalOf(async () =>
            subscribe(harness, await owner(), world.ownerOrganization, versionId),
          ),
        ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_PLAN_NOT_OFFERED });
      }
      expect(await query(`SELECT id FROM organization_subscriptions`)).toEqual([]);
    });

    it('starts a trial live at once, once per plan; its first invoice comes seven days before it ends (ADS-026)', async () => {
      const plan = await publishPlan(harness, { trialDays: 14 });
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      expect(record.subscription.state).toBe(SubscriptionState.Live);
      expect(record.standing).toBe(SubscriptionStanding.Trial);
      expect(record.openInvoiceId).toBeNull();
      expect(await periodsOf(record.subscription.id)).toEqual([
        { kind: 'trial', period: '[2027-05-03,2027-05-17)' },
      ]);
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Trial,
        entitlements: { ...EVERYTHING, staffSeats: null },
      });

      at('2027-05-09T23:59:59.000Z');
      await jobRuns(1);
      expect(await invoicesOf(record.subscription.id)).toEqual([]);
      at('2027-05-10T00:00:00.000Z');
      await jobRuns(1);
      expect(await invoicesOf(record.subscription.id)).toEqual([
        expect.objectContaining({ start: '2027-05-17', end: '2027-06-17', status: 'issued' }),
      ]);

      // Cancelled, it ends with the trial; subscribing again to the plan has no second trial.
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      at('2027-05-17T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      const again = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      expect(again.subscription).toMatchObject({ state: 'pending', trialPlanId: null });
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'ended',
        end_reason: 'cancelled',
      });
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
               trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
               started_at, version)
             SELECT $1, organization_id, plan_version_id, 'live', $2, false, now(), 'raw-trial-key',
                    started_by, now(), 1
               FROM organization_subscriptions WHERE id = $3`,
            [randomUUID(), plan.plan.id, record.subscription.id],
          ),
        ),
      ).toMatchObject({
        code: '23505',
        constraint: 'organization_subscriptions_one_trial_per_plan',
      });
    });
  });

  /* ============================================================ recurring billing */

  describe('recurring billing, idempotent per month (ADS-023)', () => {
    it('invoices each next month seven days ahead, once, however many runs meet, in rounds', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribedAndPaid(plan);
      const months = [
        ['2027-05-27', '2027-06-03', '2027-07-03'],
        ['2027-06-26', '2027-07-03', '2027-08-03'],
        ['2027-07-27', '2027-08-03', '2027-09-03'],
      ] as const;
      for (const [leadDay, start, end] of months) {
        at(`${addDaysIso(leadDay, -1)}T23:59:59.000Z`);
        await jobRuns(2);
        expect((await invoicesOf(record.subscription.id)).filter((i) => i.start === start)).toEqual(
          [],
        );
        at(`${leadDay}T00:00:00.000Z`);
        await jobRuns(5);
        await jobRuns(5);
        const due = (await invoicesOf(record.subscription.id)).filter((i) => i.start === start);
        expect(due).toEqual([
          expect.objectContaining({ start, end, status: 'issued', total: '25000' }),
        ]);
        await paySubscription(harness, await owner(), due[0]!.id);
      }
      expect((await periodsOf(record.subscription.id)).map((p) => p.period)).toEqual([
        '[2027-05-03,2027-06-03)',
        '[2027-06-03,2027-07-03)',
        '[2027-07-03,2027-08-03)',
        '[2027-08-03,2027-09-03)',
      ]);
    });

    it('pays an invoice once when six distinct payments of it arrive at once, in rounds; the rest go to finance', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      let invoiceId = record.openInvoiceId!;
      for (const leadDay of ['2027-05-27', '2027-06-26', '2027-07-27']) {
        const events = await Promise.all(Array.from({ length: 6 }, () => eventFor(invoiceId)));
        const receipts = await Promise.all(events.map((event) => apply(event)));
        expect(receipts.filter((receipt) => receipt.outcome === 'paid')).toHaveLength(1);
        expect(
          receipts.filter((receipt) => receipt.outcome === 'reconciliation').map((r) => r.outcome),
        ).toHaveLength(5);
        expect(await postingsOf(invoiceId)).toHaveLength(1);
        expect(
          await query(
            `SELECT outcome, count(*)::int AS n FROM fee_reconciliation_items
              WHERE subscription_invoice_id = $1 GROUP BY outcome`,
            [invoiceId],
          ),
        ).toEqual([{ outcome: 'invoice_already_paid', n: 5 }]);
        at(`${leadDay}T00:00:00.000Z`);
        await jobRuns(1);
        invoiceId = (await invoicesOf(record.subscription.id)).find(
          (invoice) => invoice.status === 'issued',
        )!.id;
      }
      expect(await periodsOf(record.subscription.id)).toHaveLength(3);
    });

    it('refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      const COPY = `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
               currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
               period_start, period_end, status, provider, provider_reference, issued_at)
             SELECT $2::uuid, subscription_id, coalesce($3::uuid, organization_id), plan_version_id, currency,
                    coalesce($4::bigint, fee_amount_minor), tax_treatment, tax_amount_minor,
                    coalesce($4::bigint, total_amount_minor), coalesce($5::date, period_start),
                    coalesce(($5::date + interval '1 month')::date, period_end), 'issued', provider,
                    'raw-' || $2::text, issued_at
               FROM subscription_invoices WHERE id = $1`;
      const copy = (overrides: { organizationId?: string; start?: string }) =>
        refusalOf(() =>
          query(COPY, [
            record.openInvoiceId,
            randomUUID(),
            overrides.organizationId ?? null,
            null,
            overrides.start ?? null,
          ]),
        );

      expect((await copy({})).constraint).toMatch(
        /^subscription_invoices_(one_per_period|one_open)$/,
      );
      expect(await copy({ start: '2027-06-03' })).toMatchObject({
        code: '23514',
        constraint: 'subscription_invoices_next_period',
      });
      // Its own month free, an invoice at another price still names no version that has it.
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            await manager.query(
              `UPDATE subscription_invoices SET status = 'void', voided_at = now(), void_reason = 'cancelled'
                WHERE id = $1`,
              [record.openInvoiceId],
            );
            await manager.query(COPY, [record.openInvoiceId, randomUUID(), null, 1, null]);
          }),
        ),
      ).toMatchObject({ code: '23503', constraint: 'subscription_invoices_price_from_version' });
      expect(await copy({ organizationId: world.agency })).toMatchObject({
        code: '23514',
        constraint: 'subscription_invoices_subscription_matches',
      });
      expect(
        await refusalOf(() =>
          query(
            `UPDATE subscription_invoices SET fee_amount_minor = 1, total_amount_minor = 1 WHERE id = $1`,
            [record.openInvoiceId],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_figures_fixed' });
      expect(await invoicesOf(record.subscription.id)).toHaveLength(1);
    });

    it('refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period', async () => {
      const plan = await publishPlan(harness, { trialDays: 7 });
      const standard = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        standard.version.id,
      );
      const invoiceId = record.openInvoiceId!;
      const markPaid = `UPDATE subscription_invoices SET status = 'paid', paid_at = now(), paid_by_event = 'raw:event'
                         WHERE id = $1`;

      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            await manager.query(markPaid, [invoiceId]);
          }),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_paid_grants_period' });
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            await manager.query(markPaid, [invoiceId]);
            await manager.query(
              `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
                 period, granted_at)
               SELECT $1, subscription_id, id, plan_version_id, 'paid',
                      daterange(period_start, period_end, '[)'), now()
                 FROM subscription_invoices WHERE id = $2`,
              [randomUUID(), invoiceId],
            );
          }),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_paid_posts' });
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            await manager.query(
              `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
                 trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
                 started_at, version)
               VALUES ($1, $2, $3, 'live', $4, false, now(), 'raw-live-key', $5, now(), 1)`,
              [randomUUID(), world.agency, plan.version.id, plan.plan.id, world.agent.userId],
            );
          }),
        ),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_live_covered' });
      expect(await invoicesOf(record.subscription.id)).toEqual([
        expect.objectContaining({ status: 'issued' }),
      ]);
      expect(await query(`SELECT id FROM subscription_periods`)).toEqual([]);

      const subscriptionId = record.subscription.id;
      const refusedRaw = (sql: string, parameters: unknown[] = []) =>
        refusalOf(() => query(sql, parameters));
      // Live only in a trial: anything else starts pending.
      expect(
        await refusedRaw(
          `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
             trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
             started_at, version)
           VALUES ($1, $2, $3, 'live', NULL, false, now(), 'raw-live-no-trial', $4, now(), 1)`,
          [randomUUID(), world.agency, standard.version.id, world.agent.userId],
        ),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_transition_valid' });
      expect(
        await refusedRaw(
          `UPDATE organization_subscriptions
              SET started_at = started_at - interval '1 day', version = version + 1 WHERE id = $1`,
          [subscriptionId],
        ),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_immutable' });
      expect(
        await refusedRaw(
          `UPDATE organization_subscriptions SET cancel_at_period_end = false WHERE id = $1`,
          [subscriptionId],
        ),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_version_counted' });
      expect(
        await refusedRaw(`DELETE FROM organization_subscriptions WHERE id = $1`, [subscriptionId]),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_immutable' });
      // An invoice is issued before it is settled.
      expect(
        await refusedRaw(
          `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
             currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
             period_start, period_end, status, provider, provider_reference, issued_at, voided_at,
             void_reason)
           SELECT $2::uuid, subscription_id, organization_id, plan_version_id, currency,
                  fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor, period_start,
                  period_end, 'void', provider, 'raw-' || $2::text, issued_at, now(), 'cancelled'
             FROM subscription_invoices WHERE id = $1`,
          [invoiceId, randomUUID()],
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_settled_once' });
      // A paid period comes from a paid invoice; a trial from the subscription's trial.
      expect(
        await refusedRaw(
          `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
             period, granted_at)
           SELECT $1, subscription_id, id, plan_version_id, 'paid',
                  daterange(period_start, period_end, '[)'), now()
             FROM subscription_invoices WHERE id = $2`,
          [randomUUID(), invoiceId],
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_periods_from_paid_invoice' });
      expect(
        await refusedRaw(
          `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
             period, granted_at)
           VALUES ($1, $2, NULL, $3, 'trial', daterange('2027-05-03', '2027-05-10', '[)'), now())`,
          [randomUUID(), subscriptionId, plan.version.id],
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_periods_trial_valid' });

      // Paid properly, its month follows with no gap, and nothing re-opens it.
      await paySubscription(harness, await owner(), invoiceId);
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
               period, granted_at)
             VALUES ($1, $2, NULL, $3, 'trial', daterange('2027-05-10', '2027-05-17', '[)'), now())`,
            [randomUUID(), record.subscription.id, standard.version.id],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_periods_contiguous' });
      expect(
        await refusalOf(() =>
          query(`UPDATE subscription_periods SET granted_at = now() WHERE subscription_id = $1`, [
            record.subscription.id,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_periods_immutable' });
      expect(
        await refusalOf(() =>
          query(`UPDATE subscription_invoices SET status = 'issued' WHERE id = $1`, [invoiceId]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_settled_once' });
      expect(
        await refusalOf(() =>
          query(
            `UPDATE organization_subscriptions SET state = 'pending', version = version + 1
                  WHERE id = $1`,
            [record.subscription.id],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'organization_subscriptions_transition_valid' });
    });
  });

  /* ======================================================================= dunning */

  describe('a failed renewal: the dunning sequence, then the lapse (ADS-024)', () => {
    it('writes each step once, on days 0, 3 and 7, keeps every entitlement until the fourteenth day ends, then the baseline applies with no job run', async () => {
      expect(DUNNING_SCHEDULE).toEqual({ overdue: 0, reminder: 3, final_notice: 7 });
      expect(SUBSCRIPTION_DUNNING_DAYS).toBe(14);
      const plan = await publishPlan(harness);
      const record = await subscribedAndPaid(plan);
      const campaign = await campaignFor120Days();
      expect(await promotedNow()).toHaveLength(1);

      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);
      const renewal = (await invoicesOf(record.subscription.id))[1]!;
      for (const [day, steps] of [
        ['2027-06-02', []],
        ['2027-06-03', ['overdue']],
        ['2027-06-05', ['overdue']],
        ['2027-06-06', ['overdue', 'reminder']],
        ['2027-06-10', ['overdue', 'reminder', 'final_notice']],
        ['2027-06-16', ['overdue', 'reminder', 'final_notice']],
      ] as const) {
        at(`${day}T09:00:00.000Z`);
        await jobRuns(2);
        expect(
          await query(
            `SELECT step, to_char(due_on, 'YYYY-MM-DD') AS due_on
               FROM subscription_dunning_notices WHERE invoice_id = $1 ORDER BY due_on`,
            [renewal.id],
          ),
        ).toEqual(
          steps.map((step) => ({
            step,
            due_on: addDaysIso('2027-06-03', DUNNING_SCHEDULE[step]),
          })),
        );
      }
      expect(
        await refusalOf(() => query(`DELETE FROM subscription_dunning_notices`)),
      ).toMatchObject({ code: '23514', constraint: 'subscription_dunning_notices_immutable' });
      await harness.deliverOutbox();
      const overdue = await noticesOf('subscription_payment_overdue');
      expect(overdue.map((notice) => notice.details['step']).sort()).toEqual([
        'final_notice',
        'overdue',
        'reminder',
      ]);
      for (const notice of overdue) {
        expect(notice.reason).toContain('Listings are not affected.');
        expect(notice.reason).toContain('2027-06-17');
      }

      // Still in the sequence: still entitled, and the campaign still delivers.
      at('2027-06-16T23:59:59.999Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        coveredUntil: '2027-06-03',
        entitledUntil: new Date('2027-06-17T00:00:00.000Z'),
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      expect(await promotedNow()).toHaveLength(1);

      // The sequence completes: the baseline from this instant, before any job runs.
      at('2027-06-17T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline', entitlements: BASELINE });
      expect((await campaignOf(campaign)).stops).toEqual([AdDeliveryStop.PlacementNotEntitled]);
      expect(await promotedNow()).toEqual([]);
      expect(await stateOf(record.subscription.id)).toEqual({ state: 'live', end_reason: null });
      const view = await use(GetSubscriptionUseCase).execute(
        await (await owner()).subject(),
        world.ownerOrganization,
      );
      expect(view.standing).toBe(SubscriptionStanding.None);

      // The job then writes what the clock decided.
      await jobRuns(2);
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'lapsed',
        end_reason: 'lapsed',
      });
      expect((await invoicesOf(record.subscription.id))[1]).toMatchObject({
        status: 'void',
        void_reason: 'lapsed',
      });
      await harness.deliverOutbox();
      const [lapsed] = await noticesOf('subscription_lapsed');
      expect(lapsed!.reason).toContain('Listings are not affected.');
      expect(lapsed!.reason).toContain(
        `POST or PATCH /organizations/${world.ownerOrganization}/subscription`,
      );
    });

    it('a payment within the sequence keeps every entitlement; one after it pays nothing, whether the job ran first, after, or at once, in rounds', async () => {
      const plan = await publishPlan(harness);
      // Within the sequence.
      const kept = await subscribedAndPaid(plan);
      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);
      at('2027-06-10T09:00:00.000Z');
      await jobRuns(1);
      const renewal = (await invoicesOf(kept.subscription.id))[1]!;
      await paySubscription(harness, await owner(), renewal.id);
      at('2027-06-17T00:00:00.000Z');
      await jobRuns(1);
      expect(await stateOf(kept.subscription.id)).toEqual({ state: 'live', end_reason: null });
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Paid });
      expect(await periodsOf(kept.subscription.id)).toHaveLength(2);

      // After it, on the agency, three ways.
      for (const order of ['payment first', 'job first', 'at once', 'at once', 'at once']) {
        const administrator = await agent();
        const record = await subscribedAndPaid(plan, world.agency, administrator);
        const covered = (await held(world.agency)).coveredUntil!;
        at(`${addDaysIso(covered, -7)}T09:00:00.000Z`);
        await jobRuns(1);
        const unpaid = (await invoicesOf(record.subscription.id)).find(
          (invoice) => invoice.status === 'issued',
        )!;
        at(`${addDaysIso(covered, SUBSCRIPTION_DUNNING_DAYS)}T00:00:00.000Z`);
        const event = await eventFor(unpaid.id);
        if (order === 'payment first') {
          expect(await apply(event)).toMatchObject({ outcome: 'reconciliation' });
          await jobRuns(1);
        } else if (order === 'job first') {
          await jobRuns(1);
          expect(await apply(event)).toMatchObject({ outcome: 'reconciliation' });
        } else {
          const [receipt] = await Promise.all([apply(event), jobRuns(2)]);
          expect(receipt).toMatchObject({ outcome: 'reconciliation' });
        }
        expect(await stateOf(record.subscription.id)).toEqual({
          state: 'lapsed',
          end_reason: 'lapsed',
        });
        expect(await invoicesOf(record.subscription.id)).toEqual([
          expect.objectContaining({ status: 'paid' }),
          expect.objectContaining({ id: unpaid.id, status: 'void', void_reason: 'lapsed' }),
        ]);
        expect(await periodsOf(record.subscription.id)).toHaveLength(1);
        expect(await postingsOf(unpaid.id)).toEqual([]);
        expect(
          await query(
            `SELECT outcome FROM fee_reconciliation_items WHERE subscription_invoice_id = $1`,
            [unpaid.id],
          ),
        ).toEqual([{ outcome: 'invoice_void' }]);
        expect(await held(world.agency)).toMatchObject({ source: 'baseline' });
      }
    });

    it('ends a subscription whose first invoice stays unpaid through the sequence as never_paid, having granted nothing', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      for (const day of ['2027-05-03', '2027-05-06', '2027-05-10']) {
        at(`${day}T12:00:00.000Z`);
        await jobRuns(1);
      }
      expect(
        await query(
          `SELECT step FROM subscription_dunning_notices WHERE invoice_id = $1 ORDER BY due_on`,
          [record.openInvoiceId],
        ),
      ).toEqual([{ step: 'overdue' }, { step: 'reminder' }, { step: 'final_notice' }]);
      expect(await held()).toMatchObject({ source: 'baseline' });

      at('2027-05-17T00:00:00.000Z');
      const event = await eventFor(record.openInvoiceId!);
      expect(await apply(event)).toMatchObject({ outcome: 'reconciliation' });
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'ended',
        end_reason: 'never_paid',
      });
      expect(await invoicesOf(record.subscription.id)).toEqual([
        expect.objectContaining({ status: 'void', void_reason: 'never_paid' }),
      ]);
      expect(await periodsOf(record.subscription.id)).toEqual([]);
      expect(await postingsOf(record.openInvoiceId!)).toEqual([]);
      await harness.deliverOutbox();
      expect((await noticesOf('subscription_ended'))[0]!.reason).toContain(
        'its first invoice was not paid',
      );
    });
  });

  /* ================================================================== cancellation */

  describe('cancellation (ADS-025)', () => {
    it('ends with the month paid for: no dunning, no refund, undone while covered, and nothing after', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribedAndPaid(plan);

      at('2027-05-20T09:00:00.000Z');
      const cancelled = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      expect(cancelled.subscription).toMatchObject({ state: 'live', cancelAtPeriodEnd: true });
      expect(cancelled.dunning).toBeNull();
      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);
      expect(await invoicesOf(record.subscription.id)).toHaveLength(1);

      // Undone while covered: the next month is invoiced at once, being due within the week.
      at('2027-05-28T09:00:00.000Z');
      const undone = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: false,
      });
      expect(undone.openInvoiceId).not.toBeNull();
      // Cancelled again: that invoice is void, and nothing further is invoiced.
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      expect(
        (await invoicesOf(record.subscription.id)).map((i) => [i.status, i.void_reason]),
      ).toEqual([
        ['paid', null],
        ['void', 'cancelled'],
      ]);
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
               currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
               period_start, period_end, status, provider, provider_reference, issued_at)
             SELECT $2::uuid, subscription_id, organization_id, plan_version_id, currency, fee_amount_minor,
                    tax_treatment, tax_amount_minor, total_amount_minor, '2027-06-03', '2027-07-03',
                    'issued', provider, 'raw-' || $2::text, now()
               FROM subscription_invoices WHERE subscription_id = $1 AND status = 'paid'`,
            [record.subscription.id, randomUUID()],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'subscription_invoices_subscription_renews' });

      at('2027-06-02T23:59:59.999Z');
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Paid });
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            cancelAtPeriodEnd: false,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_STATE_INVALID });
      // A refused request writes nothing; the job records the end the clock decided.
      expect(await stateOf(record.subscription.id)).toEqual({ state: 'live', end_reason: null });
      await jobRuns(1);
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'ended',
        end_reason: 'cancelled',
      });
      expect(await query(`SELECT step FROM subscription_dunning_notices`)).toEqual([]);
      expect(
        await query(
          `SELECT kind, count(*)::int AS n FROM ledger_postings
            WHERE source_type = 'subscription_invoice' GROUP BY kind`,
        ),
      ).toEqual([{ kind: 'subscription_paid', n: 1 }]);
      await harness.deliverOutbox();
      expect((await noticesOf('subscription_ended'))[0]!.reason).toContain(
        'Listings are not affected.',
      );
    });
  });

  /* ================================================================== plan changes */

  describe('changing plan: an upgrade in force at once, any other change from the next month (ADS-021, ADS-022)', () => {
    it('a downgrade switches capability off when its month begins, explains it with the route to restore, and deletes nothing; an upgrade restores delivery at once, by itself', async () => {
      const top = await publishPlan(harness, { entitlements: EVERYTHING });
      const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
      const record = await subscribedAndPaid(top);
      const staying = await campaignFor120Days();
      const paused = await campaignFor120Days();

      at('2027-05-10T09:00:00.000Z');
      const changed = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        nextPlanVersionId: basic.version.id,
      });
      expect(changed.nextPlan!.version.id).toBe(basic.version.id);
      expect(changed.entitlements.entitlements).toEqual({ ...EVERYTHING, staffSeats: null });
      expect(await promotedNow()).toHaveLength(1);

      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);
      const lower = (await invoicesOf(record.subscription.id))[1]!;
      expect(lower).toMatchObject({ total: '5000', plan_version_id: basic.version.id });
      await paySubscription(harness, await owner(), lower.id);
      expect(await promotedNow()).toHaveLength(1);
      const rows = {
        staying: await campaignRow(staying.campaign.id),
        paused: await campaignRow(paused.campaign.id),
      };

      // The lower month begins: off at this request, explained, and nothing deleted.
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({
        planVersionId: basic.version.id,
        entitlements: { ...LITTLE, staffSeats: null },
      });
      expect(await promotedNow()).toEqual([]);
      for (const campaign of [staying, paused]) {
        const now = await campaignOf(campaign);
        expect(now.stops).toEqual([AdDeliveryStop.PlacementNotEntitled]);
        expect(now.entitledPlacements).toEqual([]);
      }
      expect({
        staying: await campaignRow(staying.campaign.id),
        paused: await campaignRow(paused.campaign.id),
      }).toEqual(rows);
      await changeCampaign(paused, AdCampaignState.Paused);
      const resumed = await refusalOf(() => changeCampaign(paused, AdCampaignState.Active));
      expect(resumed).toMatchObject({
        code: ErrorCode.ENTITLEMENT_REQUIRED,
        details: [expect.objectContaining({ field: 'promoted_placements' })],
      });
      expect(resumed.details![0]!.message).toContain(
        `/organizations/${world.ownerOrganization}/subscription`,
      );
      const created = await refusalOf(async () => campaignFor120Days());
      expect(created).toMatchObject({ code: ErrorCode.ENTITLEMENT_REQUIRED });
      expect(await query(`SELECT count(*)::int AS n FROM ad_campaigns`)).toEqual([{ n: 2 }]);

      // Back up, at once (the product owner's rule of 2026-12-15, as revised
      // that day; until then an upgrade waited for the next month). The lower
      // month, already paid for, runs out on the higher version, raised by a
      // record beside it; no fresh month starts, and delivery resumes with
      // nothing done to the campaign. The next invoice is at the higher price.
      at('2027-06-10T09:00:00.000Z');
      const upgraded = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        nextPlanVersionId: top.version.id,
      });
      expect(upgraded.plan.version.id).toBe(top.version.id);
      expect(upgraded.nextPlan).toBeNull();
      expect(upgraded.coveredUntil).toBe('2027-07-03');
      expect(upgraded.openInvoiceId).toBeNull();
      expect(upgraded.entitlements).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: top.version.id,
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      expect((await campaignOf(staying)).stops).toEqual([]);
      expect(await promotedNow()).toHaveLength(1);
      expect(await invoicesOf(record.subscription.id)).toHaveLength(2);
      expect(await periodsOf(record.subscription.id)).toEqual([
        { kind: 'paid', period: '[2027-05-03,2027-06-03)' },
        { kind: 'paid', period: '[2027-06-03,2027-07-03)' },
      ]);
      expect(
        await query(
          `SELECT p.period::text AS period, u.upgraded_to FROM subscription_period_upgrades u
             JOIN subscription_periods p ON p.id = u.period_id`,
        ),
      ).toEqual([{ period: '[2027-06-03,2027-07-03)', upgraded_to: top.version.id }]);
      expect(await query(`SELECT id FROM subscription_period_endings`)).toEqual([]);
      at('2027-06-26T09:00:00.000Z');
      await jobRuns(1);
      const higher = (await invoicesOf(record.subscription.id))[2]!;
      expect(higher).toMatchObject({
        status: 'issued',
        start: '2027-07-03',
        end: '2027-08-03',
        total: '25000',
        plan_version_id: top.version.id,
      });
      await paySubscription(harness, await owner(), higher.id);
      at('2027-07-03T00:00:00.000Z');
      expect((await campaignOf(staying)).stops).toEqual([]);
      expect(await promotedNow()).toHaveLength(1);
      await changeCampaign(paused, AdCampaignState.Active);
      expect((await campaignOf(paused)).stops).toEqual([]);
    });

    it('replaces an unpaid invoice for the month a change applies to; naming the current version clears the change', async () => {
      const top = await publishPlan(harness, { entitlements: EVERYTHING });
      const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
      const record = await subscribedAndPaid(top);
      at('2027-05-27T09:00:00.000Z');
      await jobRuns(1);

      at('2027-05-28T09:00:00.000Z');
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        nextPlanVersionId: basic.version.id,
      });
      harness.clock.advanceSeconds(1);
      const cleared = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        nextPlanVersionId: top.version.id,
      });
      expect(cleared.nextPlan).toBeNull();
      const unchanged = await changeSubscription(harness, await owner(), world.ownerOrganization, {
        nextPlanVersionId: null,
      });
      expect(unchanged.subscription.version).toBe(cleared.subscription.version);
      expect(
        (await invoicesOf(record.subscription.id)).map((i) => [i.status, i.void_reason, i.total]),
      ).toEqual([
        ['paid', null, '25000'],
        ['void', 'replaced', '25000'],
        ['void', 'replaced', '5000'],
        ['issued', null, '25000'],
      ]);
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            cancelAtPeriodEnd: true,
            nextPlanVersionId: basic.version.id,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });

    it('refuses a plan change while pending or cancelling, and once a cancelled subscription has ended', async () => {
      const top = await publishPlan(harness);
      const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
      await subscribe(harness, await owner(), world.ownerOrganization, top.version.id);
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            nextPlanVersionId: basic.version.id,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_STATE_INVALID });
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      await subscribedAndPaid(top);
      await changeSubscription(harness, await owner(), world.ownerOrganization, {
        cancelAtPeriodEnd: true,
      });
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            nextPlanVersionId: basic.version.id,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_STATE_INVALID });
      at('2027-06-03T00:00:00.000Z');
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            nextPlanVersionId: basic.version.id,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.SUBSCRIPTION_STATE_INVALID });
      await jobRuns(1);
      expect(
        await refusalOf(async () =>
          changeSubscription(harness, await owner(), world.ownerOrganization, {
            nextPlanVersionId: basic.version.id,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.NOT_FOUND });
    });
  });

  /* ======================================================================== supply */

  describe('supply is the publish gate’s and the listing fee’s alone (ADS-022, CR-001)', () => {
    let watched = 0;
    /** Every row of every supply table, who may see each listing, and what search finds. */
    const supply = async () => {
      const tables: Record<string, unknown[]> = {};
      for (const table of SUPPLY_TABLES) {
        tables[table] = (
          await query<Array<{ row: unknown }>>(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
          )
        ).map((row) => row.row);
      }
      const ids = (await query<Array<{ id: string }>>(`SELECT id FROM listings ORDER BY id`)).map(
        (row) => row.id,
      );
      const visible = [
        ...(await use(ListingDirectory).publicAmong(harness.dataSource.manager, ids)),
      ].sort();
      watched += 1;
      const found = [
        ...new Set((await search(viewer(200 + watched))).items.map((item) => item.listingId)),
      ].sort();
      return { tables, visible, found };
    };
    /** Runs one subscription transition, and its notices, between two identical snapshots of supply. */
    const unchanged = async (label: string, transition: () => Promise<unknown>) => {
      await harness.deliverOutbox();
      const before = await supply();
      await transition();
      await harness.deliverOutbox();
      expect({ label, ...(await supply()) }).toEqual({ label, ...before });
      return before;
    };
    const payListingFee = async (who: Person, listingId: string) => {
      const { invoice } = await issueInvoice(harness, who, listingId);
      await applyFeeEvent(harness, feeEvent(harness, invoice));
    };

    it('no subscription transition changes a listing, its fee, who may see it or what search finds: subscribe, pay, downgrade, renew, dunning, the lapse by the clock and by the job, cancel and never paid', async () => {
      // The agency lists the dwelling too, and never subscribes.
      const theirs = await readyListing(harness, world, world.moderator, 'agency');
      await publish(harness, world.agent, theirs);
      await harness.deliverOutbox();
      // Never subscribed, both listings are public: a subscription is not a condition of supply.
      expect(await query(`SELECT id FROM organization_subscriptions`)).toEqual([]);
      const opening = await supply();
      expect(opening.visible).toEqual([world.listingId, theirs].sort());
      expect(opening.found).toEqual([world.listingId, theirs].sort());

      // The listing fee in force, each listing paid two months ahead, to 2027-07-03.
      await scheduleFee(harness, await feeAdministrator(harness), 150_00);
      for (let month = 0; month < 2; month += 1) {
        await payListingFee(await owner(), world.listingId);
        await payListingFee(await agent(), theirs);
      }
      const top = await publishPlan(harness, { entitlements: EVERYTHING });
      const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });

      let record!: SubscriptionRecord;
      await unchanged('subscribe', async () => {
        record = await subscribe(harness, await owner(), world.ownerOrganization, top.version.id);
      });
      await unchanged('pay the first month', () =>
        paySubscription(harness, world.owner, record.openInvoiceId!),
      );
      await campaignFor120Days();
      at('2027-05-10T09:00:00.000Z');
      await unchanged('schedule a downgrade', async () =>
        changeSubscription(harness, await owner(), world.ownerOrganization, {
          nextPlanVersionId: basic.version.id,
        }),
      );
      at('2027-05-27T09:00:00.000Z');
      await unchanged('the job invoices the renewal', () => runSubscriptionBilling(harness));
      await unchanged('the downgrade’s month begins unpaid', () =>
        Promise.resolve(at('2027-06-03T00:00:00.000Z')),
      );
      for (const day of ['2027-06-03', '2027-06-06', '2027-06-10']) {
        at(`${day}T09:00:00.000Z`);
        await unchanged(`a dunning step on ${day}`, () => runSubscriptionBilling(harness));
      }
      await unchanged('the sequence completes: entitlements end by the clock', () =>
        Promise.resolve(at('2027-06-17T00:00:00.000Z')),
      );
      expect(await held()).toMatchObject({ source: 'baseline' });
      await unchanged('the job lapses the subscription', () => runSubscriptionBilling(harness));
      expect(await stateOf(record.subscription.id)).toMatchObject({ state: 'lapsed' });
      await unchanged('the listing fee lapse job runs after it', () =>
        use(ListingFeeLapseJob).run(),
      );
      await unchanged('subscribe again, and cancel while pending', async () => {
        await subscribe(harness, await owner(), world.ownerOrganization, top.version.id);
        await changeSubscription(harness, await owner(), world.ownerOrganization, {
          cancelAtPeriodEnd: true,
        });
      });
      await unchanged('subscribe again, and never pay', async () => {
        await subscribe(harness, await owner(), world.ownerOrganization, basic.version.id);
        at('2027-07-01T09:00:00.000Z');
        await runSubscriptionBilling(harness);
      });
      expect(
        await query(`SELECT state, end_reason FROM organization_subscriptions ORDER BY started_at`),
      ).toEqual([
        { state: 'lapsed', end_reason: 'lapsed' },
        { state: 'ended', end_reason: 'cancelled' },
        { state: 'ended', end_reason: 'never_paid' },
      ]);

      // At the end, as at the start: both listings published, public and found.
      const closing = await supply();
      expect(closing.visible).toEqual([world.listingId, theirs].sort());
      expect(closing.found).toEqual([world.listingId, theirs].sort());
      expect(await query(`SELECT status, withdrawal_cause FROM listings ORDER BY id`)).toEqual([
        { status: 'published', withdrawal_cause: null },
        { status: 'published', withdrawal_cause: null },
      ]);
    });

    it('a subscription granting everything does not keep a listing whose fee lapsed, and the lapse changes nothing about the subscription', async () => {
      const plan = await publishPlan(harness, { entitlements: EVERYTHING });
      const record = await subscribedAndPaid(plan);
      await scheduleFee(harness, await feeAdministrator(harness), 150_00);

      // The listing's response window ends unpaid; the subscription is paid and in force.
      at('2027-06-05T09:00:00.000Z');
      expect(await held()).toMatchObject({ entitlements: { ...EVERYTHING, staffSeats: null } });
      expect(
        await use(ListingDirectory).isPublic(harness.dataSource.manager, world.listingId),
      ).toBe(false);
      const subscriptionRows = async () => {
        const rows: Record<string, unknown[]> = {};
        for (const table of SUBSCRIPTION_TABLES) {
          rows[table] = await query(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
          );
        }
        return rows;
      };
      const before = await subscriptionRows();
      await use(ListingFeeLapseJob).run();
      await harness.deliverOutbox();
      expect(
        await query(`SELECT status, withdrawal_cause FROM listings WHERE id = $1`, [
          world.listingId,
        ]),
      ).toEqual([{ status: 'withdrawn', withdrawal_cause: 'fee_lapsed' }]);
      expect(await subscriptionRows()).toEqual(before);
      expect(await stateOf(record.subscription.id)).toEqual({ state: 'live', end_reason: null });
    });

    it('nothing that decides a listing’s visibility reads a subscription: not the gate, the fee, search, nor any database function or trigger on a supply table', async () => {
      const modules = resolve(__dirname, '../../src/modules');
      const sources = [
        ...['listings', 'search', 'properties'].flatMap((module) =>
          readdirSync(join(modules, module), { recursive: true, encoding: 'utf8' })
            .filter((file) => file.endsWith('.ts'))
            .map((file) => join(modules, module, file)),
        ),
        ...[
          'fee-publication.ts',
          'fee-invoice.use-cases.ts',
          'fee-payment.use-cases.ts',
          'fee-schedule.use-cases.ts',
          'fee-standing.use-cases.ts',
          // Not fee-disputes.use-cases.ts: it names subscriptions to route their
          // disputes away from a listing's chargeback. The reconciliation test
          // proves that route leaves every supply table as it was.
        ].map((file) => join(modules, 'fees', 'application', file)),
      ];
      // A file renamed or moved fails here rather than drop out of the check.
      for (const file of sources) {
        expect(existsSync(file), file).toBe(true);
      }
      expect(sources.length).toBeGreaterThan(20);
      const readers = sources.filter((file) =>
        /subscription|entitlement/i.test(readFileSync(file, 'utf8')),
      );
      expect(readers).toEqual([]);

      const functions = await query<Array<{ name: string }>>(
        `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prosrc ~* '(subscription|entitlement)' ORDER BY 1`,
      );
      // Each is a subscription's own, but for the settings' validator, which
      // names the baseline staff seats setting's key and is called by
      // setting_changes alone (ADM-028). None is called by a supply table's
      // trigger or constraint, which the next two queries prove.
      expect(functions.map((row) => row.name)).toEqual([
        'pmtp_organization_entitlements',
        'pmtp_organization_subscription_live_covered',
        'pmtp_organization_subscription_upgrade_recorded',
        'pmtp_organization_subscriptions_guard',
        'pmtp_setting_value_valid',
        'pmtp_subscription_chargeback_reversed',
        'pmtp_subscription_chargeback_upgrade_reinstated',
        'pmtp_subscription_chargebacks_guard',
        'pmtp_subscription_chargebacks_reversed',
        'pmtp_subscription_cover',
        'pmtp_subscription_cover_end',
        'pmtp_subscription_immediate_upgrades_guard',
        'pmtp_subscription_invoice_paid_complete',
        'pmtp_subscription_invoices_guard',
        'pmtp_subscription_invoices_upgrade_carried',
        'pmtp_subscription_live_periods',
        'pmtp_subscription_period_ending_upgraded',
        'pmtp_subscription_period_endings_guard',
        'pmtp_subscription_period_upgrade_moved',
        'pmtp_subscription_period_upgrades_guard',
        'pmtp_subscription_periods_guard',
        'pmtp_subscription_plan_versions_guard',
        'pmtp_subscription_plans_guard',
        'pmtp_subscription_upgrade_carried_by',
      ]);
      expect(
        await query(
          `SELECT t.tgrelid::regclass::text AS on_table, t.tgname
             FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text = ANY ($1)
              AND p.prosrc ~* '(subscription|entitlement)'`,
          [[...SUPPLY_TABLES]],
        ),
      ).toEqual([]);
      expect(
        await query(
          `SELECT c.conrelid::regclass::text AS on_table, c.conname
             FROM pg_constraint c
            WHERE c.conrelid::regclass::text = ANY ($1)
              AND pg_get_constraintdef(c.oid) ~* '(subscription|entitlement|pmtp_setting_value_valid)'`,
          [[...SUPPLY_TABLES]],
        ),
      ).toEqual([]);
      // The validator's one caller.
      expect(
        await query(
          `SELECT c.conrelid::regclass::text AS on_table
             FROM pg_constraint c
            WHERE pg_get_constraintdef(c.oid) ~ 'pmtp_setting_value_valid'`,
        ),
      ).toEqual([{ on_table: 'setting_changes' }]);
    });
  });

  /* ================================================================ reconciliation */

  describe('reconciliation of subscription payments (ADS-023, PAY-050)', () => {
    it('matches a subscription payment in the provider’s settlement; a lost dispute is a chargeback, which ends the month it paid for and touches no listing (FEE-019)', async () => {
      const finance = await staffPerson(harness, 'finance@platform.test', [
        PlatformRole.FinanceOperator,
      ]);
      const plan = await publishPlan(harness);
      const record = await subscribedAndPaid(plan);
      const invoiceId = record.openInvoiceId!;
      const [invoice] = await query<Array<{ reference: string }>>(
        `SELECT provider_reference AS reference FROM subscription_invoices WHERE id = $1`,
        [invoiceId],
      );
      // A listing fee's lost dispute withdraws its listing (FEE-019). A
      // subscription's reaches the same router, and must touch no listing.
      const supplyRows = async () => {
        const rows: Record<string, unknown> = {};
        for (const table of SUPPLY_TABLES) {
          rows[table] = await query(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
          );
        }
        return rows;
      };
      await harness.deliverOutbox();
      const supplyBefore = await supplyRows();
      expect(supplyBefore['listings']).toHaveLength(1);
      const delivery = await use(SandboxPaymentGateway).reportDispute(
        invoice!.reference,
        250_00,
        'GHS',
        'lost',
      );
      const accepted = await use(PaymentInbox).accept(delivery.raw, delivery.signature);
      await use(PaymentEventRouter).route(accepted.inboxId);
      await harness.deliverOutbox();
      expect(await supplyRows()).toEqual(supplyBefore);

      // Until 2026-12-15 a lost dispute was queued for finance and reversed
      // nothing. The product owner extended FEE-019 to subscriptions: it is a
      // chargeback. It still reaches no listing.
      expect(
        await query(
          `SELECT type, outcome, reconciliation_reason FROM subscription_payment_events ORDER BY type`,
        ),
      ).toEqual([
        { type: 'dispute.lost', outcome: 'charged_back', reconciliation_reason: null },
        { type: 'payment.succeeded', outcome: 'paid', reconciliation_reason: null },
      ]);
      expect(await query(`SELECT origin, outcome FROM fee_reconciliation_items`)).toEqual([]);
      expect(await query(`SELECT id FROM listing_fee_disputes`)).toEqual([]);
      expect(await query(`SELECT id FROM listing_fee_payment_events`)).toEqual([]);
      // The month as it was granted, and beside it the chargeback that ended
      // it on its first day; the payment reversed in the ledger.
      expect(await periodsOf(record.subscription.id)).toEqual([
        { kind: 'paid', period: '[2027-05-03,2027-06-03)' },
      ]);
      expect(
        await query(
          `SELECT invoice_id, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, amount_minor::text AS amount
             FROM subscription_chargebacks`,
        ),
      ).toEqual([{ invoice_id: invoiceId, ends_on: '2027-05-03', amount: '25000' }]);
      expect(
        await query(
          `SELECT p.kind FROM ledger_postings p
            WHERE (p.source_type = 'subscription_invoice' AND p.source_id = $1)
               OR p.reverses_posting_id IN (SELECT id FROM ledger_postings
                                             WHERE source_type = 'subscription_invoice' AND source_id = $1)
            ORDER BY p.kind`,
          [invoiceId],
        ),
      ).toEqual([{ kind: 'reversal' }, { kind: 'subscription_paid' }]);
      // A cover a chargeback cut short has no dunning sequence: the
      // entitlements end with it, and the subscription lapses at once.
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'lapsed',
        end_reason: 'lapsed',
      });
      expect(await held()).toMatchObject({ source: 'baseline', entitlements: BASELINE });

      const run = await use(RunFeeReconciliationUseCase).execute(
        await finance.subject(),
        '2027-05-03',
      );
      expect(run).toMatchObject({ matched: 2, mismatched: 0, missing: 0, unexpected: 0 });
      expect(
        await query(
          `SELECT outcome, subscription_invoice_id FROM fee_reconciliation_items
            WHERE origin = 'settlement' ORDER BY outcome`,
        ),
      ).toEqual([
        { outcome: 'matched', subscription_invoice_id: invoiceId },
        { outcome: 'matched', subscription_invoice_id: invoiceId },
      ]);
      await harness.deliverOutbox();
      expect(await supplyRows()).toEqual(supplyBefore);
    });
  });

  /* ================================================================= authorization */

  describe('who may see and change a subscription', () => {
    it('lets members and subscription staff read; only an administrator, in person, changes it; outsiders learn nothing; a refused call writes nothing', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      const member = await person(harness, 'member@owner.test');
      await addMember(
        harness,
        await owner(),
        world.ownerOrganization,
        member,
        OrganizationRole.Agent,
      );
      const outsider = await person(harness, 'outsider@example.test');
      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);

      for (const who of [member, support]) {
        const subject = await who.subject();
        expect(
          (await use(GetSubscriptionUseCase).execute(subject, world.ownerOrganization)).subscription
            .id,
        ).toBe(record.subscription.id);
        expect(
          (await use(GetEntitlementsUseCase).execute(subject, world.ownerOrganization)).source,
        ).toBe('baseline');
        expect(
          (await use(GetSubscriptionInvoiceUseCase).execute(subject, record.openInvoiceId!)).id,
        ).toBe(record.openInvoiceId);
      }

      const snapshot = async () => {
        const rows: Record<string, unknown[]> = {};
        for (const table of [...SUBSCRIPTION_TABLES, 'ledger_postings', 'payment_inbox']) {
          rows[table] = await query(
            `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
          );
        }
        return rows;
      };
      const before = await snapshot();
      const refused = async (who: Person) => [
        (
          await refusalOf(async () =>
            subscribe(harness, who, world.ownerOrganization, plan.version.id),
          )
        ).code,
        (
          await refusalOf(async () =>
            changeSubscription(harness, who, world.ownerOrganization, { cancelAtPeriodEnd: true }),
          )
        ).code,
        (await refusalOf(async () => paySubscription(harness, who, record.openInvoiceId!))).code,
      ];
      expect(await refused(member)).toEqual([
        ErrorCode.FORBIDDEN,
        ErrorCode.FORBIDDEN,
        ErrorCode.FORBIDDEN,
      ]);
      // Support reads every subscription, but is no member: management is refused as to anyone outside.
      expect(await refused(support)).toEqual([
        ErrorCode.NOT_FOUND,
        ErrorCode.NOT_FOUND,
        ErrorCode.NOT_FOUND,
      ]);
      expect(await refused(outsider)).toEqual([
        ErrorCode.NOT_FOUND,
        ErrorCode.NOT_FOUND,
        ErrorCode.NOT_FOUND,
      ]);
      for (const read of [
        async () =>
          use(GetSubscriptionUseCase).execute(await outsider.subject(), world.ownerOrganization),
        async () =>
          use(GetEntitlementsUseCase).execute(await outsider.subject(), world.ownerOrganization),
        async () =>
          use(GetSubscriptionInvoiceUseCase).execute(
            await outsider.subject(),
            record.openInvoiceId!,
          ),
      ]) {
        expect(await refusalOf(read)).toMatchObject({ code: ErrorCode.NOT_FOUND });
      }
      expect(await snapshot()).toEqual(before);

      // The organization's finance member may pay; nobody else changes anything.
      const finance = await person(harness, 'finance@owner.test');
      await addMember(
        harness,
        await owner(),
        world.ownerOrganization,
        finance,
        OrganizationRole.Finance,
      );
      expect((await paySubscription(harness, finance, record.openInvoiceId!)).status).toBe('paid');
    });
  });
});

function addDaysIso(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
