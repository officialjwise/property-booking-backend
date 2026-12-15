import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  OrganizationNoticeKind,
  SubscriptionStanding,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import type { MigrationInterface } from 'typeorm';
import { JobRuns } from '../../src/common/jobs/job-runs';
import type { AppConfig } from '../../src/config/app-config';
import { SubscriptionEndingsAndPauses1797500000000 } from '../../src/infrastructure/database/migrations/1797500000000-SubscriptionEndingsAndPauses';
import { SubscriptionUpgradesInPlace1797520000000 } from '../../src/infrastructure/database/migrations/1797520000000-SubscriptionUpgradesInPlace';
import { FeeCollectionPauses } from '../../src/modules/fees/application/fee-collection-pauses';
import { OrganizationEntitlements } from '../../src/modules/fees/application/subscriptions/entitlements';
import { SubscriptionLifecycle } from '../../src/modules/fees/application/subscriptions/subscription-lifecycle';
import {
  ApplySubscriptionPaymentUseCase,
  SubscriptionBillingJob,
} from '../../src/modules/fees/application/subscriptions/subscription-payments';
import type { PlanVersionRecord } from '../../src/modules/fees/application/subscriptions/subscription-plans.use-cases';
import {
  GetSubscriptionUseCase,
  type SubscriptionRecord,
} from '../../src/modules/fees/application/subscriptions/subscriptions.use-cases';
import type { VerifiedPaymentEvent } from '../../src/modules/payments/domain/payment-gateway';
import { truncateAll } from '../database-harness';
import { authorityWorld, type AuthorityWorld } from '../support/authority-flows';
import { signedInAgain } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createOrganization, person, type Person } from '../support/organization-flows';
import {
  EVERYTHING,
  LITTLE,
  changeSubscription,
  publishPlan,
  subscribe,
} from '../support/subscription-flows';
import { verifyOrganization } from '../support/verification-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly message?: string;
  readonly driverError?: Refusal;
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

/** An organization that subscribes, and the administrator who acts for it in person. */
interface Subscriber {
  readonly administrator: Person;
  readonly organizationId: string;
}

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

/**
 * Phase 8's close: the product owner's answers of 2026-12-15 on
 * subscriptions (ADR-0010, "Settled after acceptance"), with the upgrade rule
 * as they revised it later that day.
 *
 * - An upgrade is in force at once, and its price applies from the next
 *   invoice. No fresh month starts, and nothing is prorated, refunded or
 *   forfeited: the month already paid for runs out on the better plan
 *   (ADS-021, ADS-023, ADS-025). These tests asserted the first rule of that
 *   day, a fresh month from the upgrade, until it was replaced; each now
 *   asserts the rule in force, and the evidence file says what changed.
 *   Endings that the first rule recorded stand, and every reader still
 *   honours them: the tests that need one write it as that rule did.
 * - A lost dispute ends the month the payment bought, as FEE-019 does for a
 *   listing fee: the payment reversed, the month ended by a record beside it,
 *   never edited, and the entitlements ending with it. Held to FEE-019's
 *   standard: a payment and its chargeback applied at the same moment, both
 *   orders forced and seen waiting in `pg_stat_activity`, free-running
 *   rounds, forced interleavings at commit, and raw writes the database
 *   refuses on its own. The mutation run in the evidence file removes each
 *   guard in turn and records which of these fail.
 * - The dunning sequence pauses while fee collection is off (ADS-024,
 *   FEE-017). Its clock stops and resumes without resetting, and a
 *   subscription past its fourteenth day when collection stops is not
 *   revived.
 */
describe('upgrades in force at once, chargebacks, and dunning paused while collection is off (ADS-021 to ADS-025, FEE-017, FEE-019)', () => {
  let harness: ApplicationHarness;
  let world: AuthorityWorld;
  let agency: Subscriber;
  let cheap: PlanVersionRecord;
  let dear: PlanVersionRecord;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;
  const at = (instant: string) => harness.clock.set(instant);
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as Refusal).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  /** `code:constraint` of a refusal, or 'accepted'. */
  const refusal = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'accepted',
      (error: Refusal) => {
        const refused = error.driverError ?? error;
        return `${refused.code}:${refused.constraint}`;
      },
    );

  /* ------------------------------------------------------------ the subscriber */

  const signedIn = (who: Subscriber = agency) => signedInAgain(harness, who.administrator);
  const subscribed = async (plan: PlanVersionRecord, who: Subscriber = agency) =>
    subscribe(harness, await signedIn(who), who.organizationId, plan.version.id);
  const upgrade = async (plan: PlanVersionRecord, who: Subscriber = agency) =>
    changeSubscription(harness, await signedIn(who), who.organizationId, {
      nextPlanVersionId: plan.version.id,
    });
  const read = async (who: Subscriber = agency): Promise<SubscriptionRecord> =>
    use(GetSubscriptionUseCase).execute(await (await signedIn(who)).subject(), who.organizationId);
  const held = (who: Subscriber = agency, instant?: Date) =>
    use(OrganizationEntitlements).of(null, who.organizationId, instant);
  /** Another active agency, for rounds that each need a subscription of their own. */
  const subscriberFor = async (n: number): Promise<Subscriber> => {
    const administrator = await person(harness, `admin${n}@race${n}.test`);
    const organizationId = await createOrganization(harness, administrator, {
      legalName: `Race ${n} Limited`,
      displayName: `Race ${n}`,
    });
    await verifyOrganization(harness, administrator, world.officer, organizationId);
    return { administrator, organizationId };
  };

  /* ------------------------------------------------------------ the provider */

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
  const pay = async (invoiceId: string) => apply(await eventFor(invoiceId));
  const lose = async (invoiceId: string, overrides: Partial<VerifiedPaymentEvent> = {}) =>
    apply(await eventFor(invoiceId, { type: 'dispute.lost', ...overrides }));
  const subscribedAndPaid = async (plan: PlanVersionRecord, who: Subscriber = agency) => {
    const record = await subscribed(plan, who);
    await pay(record.openInvoiceId!);
    return record;
  };

  /* --------------------------------------------------------------- the job */

  /** The billing job, as a worker deployed with fee collection on, or off. */
  const jobWith = (collecting: boolean): SubscriptionBillingJob => {
    if (collecting) return use(SubscriptionBillingJob);
    const off: AppConfig = {
      ...harness.config,
      features: { ...harness.config.features, payments: false },
    };
    return new SubscriptionBillingJob(
      harness.dataSource,
      harness.clock,
      off,
      use(JobRuns),
      use(SubscriptionLifecycle),
      use(FeeCollectionPauses),
    );
  };
  const runJob = async (collecting = true) => {
    const result = await jobWith(collecting).run();
    expect(result.outcome).toBe('succeeded');
    return result;
  };

  /* ------------------------------------------------------------ the records */

  const invoicesOf = (subscriptionId: string) =>
    query<InvoiceRow[]>(
      `SELECT id, status, void_reason, to_char(period_start, 'YYYY-MM-DD') AS start,
              to_char(period_end, 'YYYY-MM-DD') AS "end", total_amount_minor::text AS total,
              plan_version_id
         FROM subscription_invoices WHERE subscription_id = $1 ORDER BY period_start, issued_at`,
      [subscriptionId],
    );
  /** Each period as granted, and what it still covers, earliest first. */
  const coverOf = (subscriptionId: string) =>
    query<Array<{ granted: string; live: string }>>(
      `SELECT l.granted::text AS granted, l.live::text AS live
         FROM pmtp_subscription_live_periods($1) l
         JOIN subscription_periods p ON p.id = l.period_id
        ORDER BY lower(l.granted), p.granted_at`,
      [subscriptionId],
    );
  const overlapsOf = (subscriptionId: string) =>
    count(
      `WITH l AS (SELECT period_id, live FROM pmtp_subscription_live_periods($1))
       SELECT count(*)::int AS n FROM l a JOIN l b ON a.period_id < b.period_id AND a.live && b.live`,
      [subscriptionId],
    );
  const periodRows = (subscriptionId: string) =>
    query<Array<{ row: unknown }>>(
      `SELECT to_jsonb(p) AS row FROM subscription_periods p WHERE subscription_id = $1 ORDER BY id`,
      [subscriptionId],
    );
  const endingsOf = (subscriptionId: string) =>
    query<Array<{ period: string; ends_on: string; upgraded_to: string }>>(
      `SELECT p.period::text AS period, to_char(e.ends_on, 'YYYY-MM-DD') AS ends_on, e.upgraded_to
         FROM subscription_period_endings e JOIN subscription_periods p ON p.id = e.period_id
        WHERE e.subscription_id = $1 ORDER BY lower(p.period), p.granted_at`,
      [subscriptionId],
    );
  const upgradesOf = (subscriptionId: string) =>
    query<Array<{ period: string; upgraded_to: string; effective_at: string }>>(
      `SELECT p.period::text AS period, u.upgraded_to,
              to_char(u.effective_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS effective_at
         FROM subscription_period_upgrades u JOIN subscription_periods p ON p.id = u.period_id
        WHERE u.subscription_id = $1 ORDER BY lower(p.period), p.granted_at, u.effective_at`,
      [subscriptionId],
    );
  /**
   * An upgrade as the first rule of 2026-12-15 recorded it, before the product
   * owner replaced that rule the same day: every period still covering a date
   * from that day on ended there, by a row beside it, and the subscription
   * moved to the dearer version, in one transaction. The application no longer
   * writes an ending; one already written stands, and every reader honours it.
   * The fresh month that rule started is issued by the billing job, from the
   * ending, as that rule issued it.
   */
  const endedByEarlierUpgrade = async (
    subscriptionId: string,
    on: string,
    to: PlanVersionRecord,
  ) => {
    await harness.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO subscription_period_endings
           (id, period_id, subscription_id, ends_on, upgraded_to, recorded_by, recorded_at)
         SELECT gen_random_uuid(), l.period_id, $1, $2::date, $3, $4, now()
           FROM pmtp_subscription_live_periods($1) l
          WHERE NOT isempty(l.live) AND upper(l.live) > $2::date`,
        [subscriptionId, on, to.version.id, agency.administrator.userId],
      );
      await manager.query(
        `UPDATE organization_subscriptions
            SET plan_version_id = $2, scheduled_plan_version_id = NULL, version = version + 1
          WHERE id = $1`,
        [subscriptionId, to.version.id],
      );
    });
    await runJob();
  };
  const stateOf = async (subscriptionId: string) =>
    (
      await query<Array<{ state: string; end_reason: string | null }>>(
        `SELECT state, end_reason FROM organization_subscriptions WHERE id = $1`,
        [subscriptionId],
      )
    )[0]!;
  const stepsOf = (subscriptionId: string) =>
    query<Array<{ step: string; due_on: string; invoice_id: string }>>(
      `SELECT n.step, to_char(n.due_on, 'YYYY-MM-DD') AS due_on, n.invoice_id
         FROM subscription_dunning_notices n JOIN subscription_invoices i ON i.id = n.invoice_id
        WHERE i.subscription_id = $1 ORDER BY n.due_on, n.step`,
      [subscriptionId],
    );
  const chargebackOf = async (invoiceId: string) =>
    (
      await query<Array<{ ends_on: string; amount: string }>>(
        `SELECT to_char(ends_on, 'YYYY-MM-DD') AS ends_on, amount_minor::text AS amount
           FROM subscription_chargebacks WHERE invoice_id = $1`,
        [invoiceId],
      )
    )[0] ?? null;
  /** The invoice's money as the ledger has it: each posting's kind, and the net per account. */
  const ledgerOf = async (invoiceId: string) => {
    const scope = `(p.source_type = 'subscription_invoice' AND p.source_id = $1)
        OR p.reverses_posting_id IN (SELECT id FROM ledger_postings
                                      WHERE source_type = 'subscription_invoice' AND source_id = $1)`;
    const postings = await query<Array<{ kind: string }>>(
      `SELECT p.kind FROM ledger_postings p WHERE ${scope} ORDER BY p.kind`,
      [invoiceId],
    );
    const net = await query<Array<{ type: string; net: string }>>(
      `SELECT a.type, sum(l.amount_minor)::text AS net
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
         JOIN ledger_postings p ON p.id = l.posting_id
        WHERE ${scope} GROUP BY a.type ORDER BY a.type`,
      [invoiceId],
    );
    return { kinds: postings.map((row) => row.kind), net: net.map((row) => [row.type, row.net]) };
  };
  /** Charged back once, its payment reversed once, and its money back to zero. */
  const expectChargedBack = async (invoiceId: string) => {
    expect(
      await count(`SELECT count(*)::int AS n FROM subscription_chargebacks WHERE invoice_id = $1`, [
        invoiceId,
      ]),
    ).toBe(1);
    expect(await ledgerOf(invoiceId)).toEqual({
      kinds: ['reversal', 'subscription_paid'],
      net: [
        ['platform_revenue', '0'],
        ['provider_clearing', '0'],
      ],
    });
  };
  /** The reversal the chargeback itself posted; null when the payment, arriving after it, did. */
  const reversedByChargeback = async (invoiceId: string) =>
    (
      await query<Array<{ reversal: string | null }>>(
        `SELECT metadata->>'reversalPostingId' AS reversal FROM audit_events
          WHERE action = $1 AND target_id = $2`,
        [AuditAction.SubscriptionInvoiceChargedBack, invoiceId],
      )
    )[0]!.reversal;
  const noticesOf = (kind: string, who: Subscriber = agency) =>
    query<Array<{ reason: string; details: Record<string, unknown> }>>(
      // In the order their events were raised: a notice's own time is the
      // clock at delivery, so notices delivered together tie.
      `SELECT n.reason, n.details FROM organization_notices n
         JOIN outbox_events o ON o.id = n.source_event_id
        WHERE n.kind = $1 AND n.organization_id = $2 ORDER BY o.created_at, n.id`,
      [kind, who.organizationId],
    );

  /* ------------------------------------------------------------ raw connections */

  const connection = async (): Promise<Client> => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    return client;
  };
  /** Waits until at least `n` other backends are blocked on a lock. */
  const waitUntilWaiting = async (n: number): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await count(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (waiting >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`fewer than ${n} backends ever waited`);
  };
  /**
   * A migration's `down()` run inside a transaction that is always rolled
   * back, so it can be asked to revert without ever leaving the shared
   * schema reverted. Resolves to the refusal's message, or 'reverted'.
   */
  const revertRefusal = async (migration: MigrationInterface): Promise<string> => {
    const runner = harness.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await migration.down(runner);
      return 'reverted';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    at(START);
    world = await authorityWorld(harness);
    agency = { administrator: world.agent, organizationId: world.agency };
    cheap = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
    dear = await publishPlan(harness, { entitlements: EVERYTHING });
  });

  /* =================================================================== upgrades */

  describe('an upgrade is in force at once, and priced from the next invoice (ADS-021, ADS-023, ADS-025)', () => {
    it('grants the new version from its instant, and the month in force runs out on it: no fresh month, no proration, no refund; the next invoice is at the new price', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      const periodsBefore = await periodRows(subscription);
      const coverBefore = await coverOf(subscription);
      const [mayPeriod] = await query<Array<{ id: string }>>(
        `SELECT id FROM subscription_periods WHERE subscription_id = $1`,
        [subscription],
      );

      at('2027-05-10T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded.plan.version.id).toBe(dear.version.id);
      expect(upgraded.nextPlan).toBeNull();
      // The month already paid for runs on: neither its end nor the month the
      // next invoice is for moves, and nothing falls due now.
      expect(upgraded.coveredUntil).toBe('2027-06-03');
      expect(upgraded.standing).toBe(SubscriptionStanding.Paid);
      expect(upgraded.dunning).toBeNull();
      expect(upgraded.openInvoiceId).toBeNull();
      expect(upgraded.entitlements).toMatchObject({
        source: 'subscription',
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
        coveredUntil: '2027-06-03',
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      // In force from the upgrade's instant, not from the start of its day.
      expect(await held(agency, new Date('2027-05-10T08:59:59.999Z'))).toMatchObject({
        planVersionId: cheap.version.id,
        entitlements: { ...LITTLE, staffSeats: null },
      });
      expect(await held(agency, new Date('2027-05-10T09:00:00.000Z'))).toMatchObject({
        planVersionId: dear.version.id,
      });

      // One row beside the month, and nothing else: no invoice, no period
      // and no ending, and the month as granted is unedited.
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-05-03,2027-06-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-10T09:00:00.000Z',
        },
      ]);
      expect(await periodRows(subscription)).toEqual(periodsBefore);
      expect(await coverOf(subscription)).toEqual(coverBefore);
      expect(coverBefore).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
      ]);
      expect(await endingsOf(subscription)).toEqual([]);
      expect(
        (await invoicesOf(subscription)).map((i) => [
          i.status,
          i.start,
          i.end,
          i.total,
          i.plan_version_id,
        ]),
      ).toEqual([['paid', '2027-05-03', '2027-06-03', '5000', cheap.version.id]]);
      // No proration and no refund: May's payment stands.
      expect(await ledgerOf(may!.id)).toEqual({
        kinds: ['subscription_paid'],
        net: [
          ['platform_revenue', '-5000'],
          ['provider_clearing', '5000'],
        ],
      });
      expect(
        await count(`SELECT count(*)::int AS n FROM ledger_postings WHERE kind = 'reversal'`),
      ).toBe(0);
      expect(
        await query<Array<{ metadata: Record<string, unknown> }>>(
          `SELECT metadata FROM audit_events WHERE action = $1 AND target_id = $2`,
          [AuditAction.SubscriptionChanged, subscription],
        ),
      ).toEqual([
        {
          metadata: expect.objectContaining({
            upgrade: true,
            fromPlanVersionId: cheap.version.id,
            toPlanVersionId: dear.version.id,
            effectiveAt: '2027-05-10T09:00:00.000Z',
            periodsRaised: [mayPeriod!.id],
          }) as unknown,
        },
      ]);

      // The next invoice falls due when it always would, for the month after
      // the one paid for, at the new price.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const renewal = (await invoicesOf(subscription))[1]!;
      expect(renewal).toMatchObject({
        status: 'issued',
        start: '2027-06-03',
        end: '2027-07-03',
        total: '25000',
        plan_version_id: dear.version.id,
      });
      // The month runs out on the new version.
      at('2027-06-02T23:59:59.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
        coveredUntil: '2027-06-03',
      });
      await pay(renewal.id);
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
        coveredUntil: '2027-07-03',
      });
      expect(await overlapsOf(subscription)).toBe(0);
    });

    it('a month paid in advance runs out on the new version too: nothing is forfeited, refunded or invoiced again, and the month after it is the first at the new price', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      at('2027-05-28T09:00:00.000Z');
      await pay(june.id);

      at('2027-05-30T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded.coveredUntil).toBe('2027-07-03');
      expect(upgraded.openInvoiceId).toBeNull();
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
        { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
      ]);
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-05-03,2027-06-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-30T09:00:00.000Z',
        },
        {
          period: '[2027-06-03,2027-07-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-30T09:00:00.000Z',
        },
      ]);
      expect(await endingsOf(subscription)).toEqual([]);
      expect(
        (await invoicesOf(subscription)).map((i) => [i.status, i.start, i.end, i.total]),
      ).toEqual([
        ['paid', '2027-05-03', '2027-06-03', '5000'],
        ['paid', '2027-06-03', '2027-07-03', '5000'],
      ]);
      // Both payments stand: nothing is reversed or refunded.
      expect(
        await count(`SELECT count(*)::int AS n FROM ledger_postings WHERE kind = 'reversal'`),
      ).toBe(0);
      expect((await ledgerOf(june.id)).kinds).toEqual(['subscription_paid']);

      // June, paid at the old price before the upgrade, runs on the new version.
      at('2027-06-15T09:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
        coveredUntil: '2027-07-03',
      });
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      expect((await invoicesOf(subscription))[2]).toMatchObject({
        status: 'issued',
        start: '2027-07-03',
        end: '2027-08-03',
        total: '25000',
        plan_version_id: dear.version.id,
      });
    });

    it('in the sequence of an unpaid month, grants the new version at once, reprices that month from where it began, and neither resets its clock nor repeats a step', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-06-04T09:00:00.000Z');
      await runJob();
      at('2027-06-07T09:00:00.000Z');
      await runJob();
      const renewal = (await invoicesOf(subscription))[1]!;
      expect(await held()).toMatchObject({ planVersionId: cheap.version.id });

      at('2027-06-08T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      // Nothing covers today, so no period is raised and none is ended.
      expect(await upgradesOf(subscription)).toEqual([]);
      expect(await endingsOf(subscription)).toEqual([]);
      const invoices = await invoicesOf(subscription);
      expect(
        invoices.map((i) => [i.status, i.void_reason, i.start, i.end, i.total, i.plan_version_id]),
      ).toEqual([
        ['paid', null, '2027-05-03', '2027-06-03', '5000', cheap.version.id],
        ['void', 'replaced', '2027-06-03', '2027-07-03', '5000', cheap.version.id],
        ['issued', null, '2027-06-03', '2027-07-03', '25000', dear.version.id],
      ]);
      expect(upgraded.entitlements).toMatchObject({
        planVersionId: dear.version.id,
        standing: SubscriptionStanding.Dunning,
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      expect(upgraded.dunning).toEqual({
        invoiceId: invoices[2]!.id,
        startedOn: '2027-06-03',
        stepsTaken: ['overdue', 'reminder'],
        lapsesOn: '2027-06-17',
        paused: false,
      });

      at('2027-06-10T09:00:00.000Z');
      await runJob();
      await runJob();
      expect((await stepsOf(subscription)).map((s) => [s.step, s.due_on, s.invoice_id])).toEqual([
        ['overdue', '2027-06-03', renewal.id],
        ['reminder', '2027-06-06', renewal.id],
        ['final_notice', '2027-06-10', invoices[2]!.id],
      ]);
      await harness.deliverOutbox();
      expect(
        (await noticesOf(OrganizationNoticeKind.SubscriptionPaymentOverdue)).map(
          (notice) => notice.details['step'],
        ),
      ).toEqual(['overdue', 'reminder', 'final_notice']);

      // Where the lapse always was.
      at('2027-06-16T23:59:59.000Z');
      expect(await held()).toMatchObject({ planVersionId: dear.version.id });
      at('2027-06-17T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
    });

    it('on the first day of a month paid in advance: that month runs on the new version from the upgrade, and nothing is invoiced for it again', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-06-01T09:00:00.000Z');
      await pay((await invoicesOf(subscription))[1]!.id);

      at('2027-06-03T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded).toMatchObject({
        standing: SubscriptionStanding.Paid,
        coveredUntil: '2027-07-03',
        openInvoiceId: null,
      });
      // May is over, so June alone is raised.
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-06-03,2027-07-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-06-03T09:00:00.000Z',
        },
      ]);
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
        { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
      ]);
      expect(await overlapsOf(subscription)).toBe(0);
      expect((await invoicesOf(subscription)).filter((i) => i.status === 'issued')).toEqual([]);
      expect(await held(agency, new Date('2027-06-03T08:59:59.999Z'))).toMatchObject({
        planVersionId: cheap.version.id,
      });
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      });
      // An upgrade is a record: its migration will not be reverted while one exists.
      expect(await revertRefusal(new SubscriptionUpgradesInPlace1797520000000())).toMatch(
        /^Cannot revert SubscriptionUpgradesInPlace1797520000000 while it holds records the earlier schema cannot: 1 period upgrade\(s\)/,
      );
      expect(await upgradesOf(subscription)).toHaveLength(1);
    });

    it('from a trial: the trial runs out on the new version, and the first invoice, at its end, is at the new price', async () => {
      const trial = await publishPlan(harness, {
        entitlements: LITTLE,
        priceMinor: 50_00,
        trialDays: 14,
      });
      const record = await subscribed(trial);
      expect(record.standing).toBe(SubscriptionStanding.Trial);
      const subscription = record.subscription.id;

      at('2027-05-05T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded).toMatchObject({
        standing: SubscriptionStanding.Trial,
        coveredUntil: '2027-05-17',
        openInvoiceId: null,
      });
      expect(upgraded.entitlements).toMatchObject({
        standing: SubscriptionStanding.Trial,
        planVersionId: dear.version.id,
        entitlements: { ...EVERYTHING, staffSeats: null },
      });
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-05-17)', live: '[2027-05-03,2027-05-17)' },
      ]);
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-05-03,2027-05-17)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-05T09:00:00.000Z',
        },
      ]);
      expect(await invoicesOf(subscription)).toEqual([]);

      at('2027-05-10T09:00:00.000Z');
      await runJob();
      const [first] = await invoicesOf(subscription);
      expect(first).toMatchObject({
        status: 'issued',
        start: '2027-05-17',
        end: '2027-06-17',
        total: '25000',
        plan_version_id: dear.version.id,
      });
      await pay(first!.id);
      at('2027-05-17T00:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
        coveredUntil: '2027-06-17',
      });
    });

    it('raised twice, a month runs on each version from its own upgrade', async () => {
      const middle = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 120_00,
      });
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-20T09:00:00.000Z');
      await upgrade(dear);
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-05-03,2027-06-03)',
          upgraded_to: middle.version.id,
          effective_at: '2027-05-10T09:00:00.000Z',
        },
        {
          period: '[2027-05-03,2027-06-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-20T09:00:00.000Z',
        },
      ]);
      const versionAt = async (instant: string) =>
        (await held(agency, new Date(instant))).planVersionId;
      expect(await versionAt('2027-05-10T08:59:59.999Z')).toBe(cheap.version.id);
      expect(await versionAt('2027-05-10T09:00:00.000Z')).toBe(middle.version.id);
      expect(await versionAt('2027-05-20T08:59:59.999Z')).toBe(middle.version.id);
      expect(await versionAt('2027-05-20T09:00:00.000Z')).toBe(dear.version.id);
      expect(await versionAt('2027-06-02T23:59:59.999Z')).toBe(dear.version.id);
      expect(await invoicesOf(subscription)).toHaveLength(1);
    });

    it('a version not dearer per month waits for the next month, as before', async () => {
      const record = await subscribedAndPaid(cheap);
      const twin = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 50_00 });

      at('2027-05-10T09:00:00.000Z');
      const changed = await upgrade(twin);
      expect(changed.plan.version.id).toBe(cheap.version.id);
      expect(changed.nextPlan!.version.id).toBe(twin.version.id);
      expect(changed.entitlements).toMatchObject({ planVersionId: cheap.version.id });
      expect(await upgradesOf(record.subscription.id)).toEqual([]);
      expect(await endingsOf(record.subscription.id)).toEqual([]);
      expect(await invoicesOf(record.subscription.id)).toHaveLength(1);
    });

    it('the window the product owner accepted: upgraded on the second day, then changed back and cancelled before the next invoice, the month runs out on the better plan and nothing more is charged', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);

      // Changing back is a change to a cheaper version: from the next month.
      at('2027-05-05T09:00:00.000Z');
      const back = await upgrade(cheap);
      expect(back.plan.version.id).toBe(dear.version.id);
      expect(back.nextPlan!.version.id).toBe(cheap.version.id);
      expect(back.entitlements).toMatchObject({ planVersionId: dear.version.id });
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      expect((await invoicesOf(subscription))[1]).toMatchObject({
        status: 'issued',
        start: '2027-06-03',
        total: '5000',
        plan_version_id: cheap.version.id,
      });

      // Cancelled before it is paid: the month runs out on the better plan.
      at('2027-05-28T09:00:00.000Z');
      await changeSubscription(harness, await signedIn(), agency.organizationId, {
        cancelAtPeriodEnd: true,
      });
      at('2027-06-02T23:59:59.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      });
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'ended', end_reason: 'cancelled' });
      // One payment, at the price of the plan the month was bought on.
      expect(
        (await invoicesOf(subscription)).map((i) => [i.status, i.void_reason, i.total]),
      ).toEqual([
        ['paid', null, '5000'],
        ['void', 'cancelled', '5000'],
      ]);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM ledger_postings WHERE source_type = 'subscription_invoice'`,
        ),
      ).toBe(1);
    });

    it('an upgrade and the payment of the renewal it reprices, at once, in rounds: paid first, the paid month runs on the new version; upgraded first, the renewal is reissued at the new price and the payment for the void one goes to finance', async () => {
      const rounds: Subscriber[] = [];
      const records: SubscriptionRecord[] = [];
      for (const n of [1, 2, 3, 4, 5, 6]) {
        const who = await subscriberFor(n);
        rounds.push(who);
        records.push(await subscribedAndPaid(cheap, who));
      }
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-05-30T09:00:00.000Z');
      const tally = { paymentFirst: 0, upgradeFirst: 0 };
      for (const [round, who] of rounds.entries()) {
        const subscription = records[round]!.subscription.id;
        const renewal = (await invoicesOf(subscription))[1]!;
        const signedInNow = await signedIn(who);
        const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const [upgraded, paid] = await Promise.all([
          (async () => {
            if (round % 2 === 0) await pause(40);
            return changeSubscription(harness, signedInNow, who.organizationId, {
              nextPlanVersionId: dear.version.id,
            });
          })(),
          (async () => {
            if (round % 2 === 1) await pause(40);
            return pay(renewal.id);
          })(),
        ]);
        expect(upgraded.plan.version.id).toBe(dear.version.id);
        expect(upgraded.coveredUntil).toBe(paid.outcome === 'paid' ? '2027-07-03' : '2027-06-03');
        const invoices = await invoicesOf(subscription);
        expect(await overlapsOf(subscription)).toBe(0);
        expect(await endingsOf(subscription)).toEqual([]);
        if (paid.outcome === 'paid') {
          tally.paymentFirst += 1;
          // June was bought at the old price, and is raised with May.
          expect(invoices.filter((i) => i.status === 'issued')).toEqual([]);
          expect((await upgradesOf(subscription)).map((u) => u.period)).toEqual([
            '[2027-05-03,2027-06-03)',
            '[2027-06-03,2027-07-03)',
          ]);
          expect(await coverOf(subscription)).toEqual([
            { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
            { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
          ]);
          expect(await held(who, new Date('2027-06-10T09:00:00.000Z'))).toMatchObject({
            standing: SubscriptionStanding.Paid,
            planVersionId: dear.version.id,
          });
        } else {
          tally.upgradeFirst += 1;
          expect(paid.outcome).toBe('reconciliation');
          expect(invoices.find((i) => i.id === renewal.id)).toMatchObject({
            status: 'void',
            void_reason: 'replaced',
          });
          expect(invoices.filter((i) => i.status === 'issued')).toEqual([
            expect.objectContaining({
              start: '2027-06-03',
              end: '2027-07-03',
              total: '25000',
              plan_version_id: dear.version.id,
            }),
          ]);
          expect((await upgradesOf(subscription)).map((u) => u.period)).toEqual([
            '[2027-05-03,2027-06-03)',
          ]);
          expect(
            await count(
              `SELECT count(*)::int AS n FROM fee_reconciliation_items
                WHERE subscription_invoice_id = $1 AND outcome = 'invoice_void'`,
              [renewal.id],
            ),
          ).toBe(1);
        }
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `upgrade against the renewal's payment, 6 rounds: payment first ${tally.paymentFirst}, upgrade first ${tally.upgradeFirst}`,
      );
    });

    it('three upgrades at once raise the month once, issue nothing, and record one change', async () => {
      const record = await subscribedAndPaid(cheap);
      at('2027-05-10T09:00:00.000Z');
      const results = await Promise.allSettled([upgrade(dear), upgrade(dear), upgrade(dear)]);
      expect(results.map((result) => result.status)).toEqual(Array<string>(3).fill('fulfilled'));
      expect(await upgradesOf(record.subscription.id)).toHaveLength(1);
      expect(await invoicesOf(record.subscription.id)).toHaveLength(1);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM audit_events WHERE action = $1 AND target_id = $2`,
          [AuditAction.SubscriptionChanged, record.subscription.id],
        ),
      ).toBe(1);
    });
  });

  /* ================================================================ chargebacks */

  describe('a lost dispute ends the month the payment bought (FEE-019, extended on 2026-12-15)', () => {
    it('of the month in force: reverses the payment once, ends the month today beside its row, voids the renewal, and lapses at once with no dunning; the organization is told', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const renewal = (await invoicesOf(subscription))[1]!;
      const before = await periodRows(subscription);

      at('2027-05-28T09:00:00.000Z');
      expect(await lose(may!.id)).toEqual({
        invoiceId: may!.id,
        outcome: 'charged_back',
        duplicate: false,
      });
      await expectChargedBack(may!.id);
      expect(await chargebackOf(may!.id)).toEqual({ ends_on: '2027-05-28', amount: '25000' });
      expect(await periodRows(subscription)).toEqual(before);
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-05-28)' },
      ]);
      expect(await reversedByChargeback(may!.id)).toEqual(expect.any(String));
      // A cover a chargeback cut short has no dunning sequence.
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect((await invoicesOf(subscription))[1]).toMatchObject({
        id: renewal.id,
        status: 'void',
        void_reason: 'lapsed',
      });
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob();
      expect(await stepsOf(subscription)).toEqual([]);

      await harness.deliverOutbox();
      const [notice] = await noticesOf(OrganizationNoticeKind.SubscriptionChargedBack);
      expect(notice!.details).toEqual({
        invoiceId: may!.id,
        periodStart: '2027-05-03',
        periodEnd: '2027-06-03',
        endsOn: '2027-05-28',
      });
      expect(notice!.reason).toContain('That month stopped covering on 2027-05-28');
      expect(notice!.reason).toContain('Listings are not affected.');
      expect(await noticesOf(OrganizationNoticeKind.SubscriptionLapsed)).toHaveLength(1);
    });

    it('of a month paid in advance: ended before it begins; the month in force runs to its end, and then the subscription lapses with no dunning unless that month is paid again', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      at('2027-05-28T09:00:00.000Z');
      await pay(june.id);

      at('2027-05-29T09:00:00.000Z');
      await lose(june.id);
      await expectChargedBack(june.id);
      expect(await chargebackOf(june.id)).toMatchObject({ ends_on: '2027-06-03' });
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
        { granted: '[2027-06-03,2027-07-03)', live: 'empty' },
      ]);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Paid });

      // June covers nothing, so it is invoiced again, as the next month not covered.
      await runJob();
      const again = (await invoicesOf(subscription)).find((i) => i.status === 'issued')!;
      expect(again).toMatchObject({ start: '2027-06-03', end: '2027-07-03', total: '25000' });
      expect((await read()).dunning).toBeNull();

      at('2027-06-02T23:59:59.000Z');
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Paid });
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect((await invoicesOf(subscription)).find((i) => i.id === again.id)).toMatchObject({
        status: 'void',
        void_reason: 'lapsed',
      });
      expect(await stepsOf(subscription)).toEqual([]);
    });

    it('of a month paid in advance, paid again before the month in force ends: no break', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      await pay(june.id);
      at('2027-05-29T09:00:00.000Z');
      await lose(june.id);
      await runJob();
      const again = (await invoicesOf(subscription)).find((i) => i.status === 'issued')!;
      await pay(again.id);

      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        coveredUntil: '2027-07-03',
      });
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
        { granted: '[2027-06-03,2027-07-03)', live: 'empty' },
        { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
      ]);
      expect(await overlapsOf(subscription)).toBe(0);
    });

    it('of a month already over: only the payment is reversed, and the month in force runs on', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);

      at('2027-06-10T09:00:00.000Z');
      await lose(may!.id);
      await expectChargedBack(may!.id);
      expect(await chargebackOf(may!.id)).toMatchObject({ ends_on: '2027-06-10' });
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
        { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
      ]);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      });
      await harness.deliverOutbox();
      expect(
        (await noticesOf(OrganizationNoticeKind.SubscriptionChargedBack))[0]!.reason,
      ).toContain(
        'a month that had already ended. The payment was reversed, and nothing else changed.',
      );
      // June ends as any month does: unpaid, its sequence runs its fourteen days.
      at('2027-07-03T09:00:00.000Z');
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Dunning });
    });

    it('of a month an upgrade had already ended under the first rule of 2026-12-15: only the payment is reversed, the fresh month runs on, and the notice names the upgrade, not a loss', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-20T09:00:00.000Z');
      await endedByEarlierUpgrade(subscription, '2027-05-20', dear);

      at('2027-05-25T09:00:00.000Z');
      await lose(may!.id);
      await expectChargedBack(may!.id);
      expect(await chargebackOf(may!.id)).toMatchObject({ ends_on: '2027-05-25' });
      // The upgrade's ending, five days earlier, still decides where May stops.
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-05-20)' },
      ]);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: dear.version.id,
      });
      await harness.deliverOutbox();
      const [notice] = await noticesOf(OrganizationNoticeKind.SubscriptionChargedBack);
      expect(notice!.reason).toContain(
        'a month the upgrade of 2027-05-20 had already ended. The payment was reversed, and nothing else changed.',
      );
      expect(notice!.reason).not.toContain('entitlements it gave ended');
      expect(notice!.details).toMatchObject({ endsOn: '2027-05-25', upgradedOn: '2027-05-20' });

      // The fresh month is paid as any month is, and covers from the upgrade.
      const fresh = (await invoicesOf(subscription)).find((i) => i.status === 'issued')!;
      expect([fresh.start, fresh.end, fresh.total]).toEqual(['2027-05-20', '2027-06-20', '25000']);
      await pay(fresh.id);
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        coveredUntil: '2027-06-20',
        planVersionId: dear.version.id,
      });
    });

    it('of a month an upgrade raised: the month ends today like any other, with no dunning, and the upgrade keeps nothing alive', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-20T09:00:00.000Z');
      await upgrade(dear);

      at('2027-05-25T09:00:00.000Z');
      await lose(may!.id);
      await expectChargedBack(may!.id);
      expect(await chargebackOf(may!.id)).toEqual({ ends_on: '2027-05-25', amount: '5000' });
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-05-25)' },
      ]);
      // The upgrade stands as a record, and raises a month that no longer covers.
      expect(await upgradesOf(subscription)).toHaveLength(1);
      expect(await endingsOf(subscription)).toEqual([]);
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect(await held()).toMatchObject({ source: 'baseline' });
      await harness.deliverOutbox();
      const [notice] = await noticesOf(OrganizationNoticeKind.SubscriptionChargedBack);
      expect(notice!.reason).toContain('That month stopped covering on 2027-05-25');
      expect(notice!.details).toEqual({
        invoiceId: may!.id,
        periodStart: '2027-05-03',
        periodEnd: '2027-06-03',
        endsOn: '2027-05-25',
      });
    });

    it('of the month in force while the next is paid: nothing is held until the next begins, an upgrade is refused meanwhile, and the subscription resumes', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-05-28T09:00:00.000Z');
      await pay((await invoicesOf(subscription))[1]!.id);

      at('2027-05-29T09:00:00.000Z');
      await lose(may!.id);
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-05-29)' },
        { granted: '[2027-06-03,2027-07-03)', live: '[2027-06-03,2027-07-03)' },
      ]);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });
      expect(await held()).toMatchObject({ source: 'baseline' });
      const inGap = await read();
      expect(inGap.standing).toBe(SubscriptionStanding.None);
      expect(inGap.coveredUntil).toBe('2027-07-03');
      expect(await refusalOf(() => upgrade(dear))).toMatchObject({
        code: ErrorCode.SUBSCRIPTION_STATE_INVALID,
      });
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });

      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: cheap.version.id,
      });
      // Once June begins, an upgrade raises it at once. Nothing is billed for
      // the gap the chargeback left, or for June again.
      const upgraded = await upgrade(dear);
      expect(upgraded.coveredUntil).toBe('2027-07-03');
      expect(upgraded.openInvoiceId).toBeNull();
      expect((await invoicesOf(subscription)).filter((i) => i.status === 'issued')).toEqual([]);
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-06-03,2027-07-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-06-03T00:00:00.000Z',
        },
      ]);
      expect(upgraded.entitlements).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      });
    });

    it('delivered before its payment: the payment still pays, is reversed in the same transaction, and its month covers nothing', async () => {
      const record = await subscribed(dear);
      const subscription = record.subscription.id;
      const invoice = record.openInvoiceId!;

      expect(await lose(invoice)).toMatchObject({ outcome: 'charged_back' });
      expect(await ledgerOf(invoice)).toEqual({ kinds: [], net: [] });
      expect(await stateOf(subscription)).toEqual({ state: 'pending', end_reason: null });

      expect(await pay(invoice)).toMatchObject({ outcome: 'paid' });
      await expectChargedBack(invoice);
      expect(await reversedByChargeback(invoice)).toBeNull();
      expect(await coverOf(subscription)).toEqual([
        { granted: '[2027-05-03,2027-06-03)', live: 'empty' },
      ]);
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect(await held()).toMatchObject({ source: 'baseline' });
    });

    it('applies a chargeback once, however often it is delivered, and reports after it change nothing', async () => {
      const record = await subscribedAndPaid(dear);
      const invoice = (await invoicesOf(record.subscription.id))[0]!.id;
      at('2027-05-20T09:00:00.000Z');
      const lost = await eventFor(invoice, { type: 'dispute.lost' });
      const deliveries = await Promise.allSettled(Array.from({ length: 4 }, () => apply(lost)));
      expect(deliveries.map((delivery) => delivery.status)).toEqual(
        Array<string>(4).fill('fulfilled'),
      );
      await expectChargedBack(invoice);
      expect(await apply(lost)).toMatchObject({ duplicate: true });
      expect(
        await count(
          `SELECT count(*)::int AS n FROM subscription_payment_events WHERE provider_event_id = $1`,
          [lost.id],
        ),
      ).toBe(1);

      // A second loss is recorded; a win after the chargeback goes to finance.
      expect(await lose(invoice)).toMatchObject({ outcome: 'recorded' });
      expect(await apply(await eventFor(invoice, { type: 'dispute.won' }))).toMatchObject({
        outcome: 'reconciliation',
      });
      await expectChargedBack(invoice);
      expect(
        await query(
          `SELECT outcome FROM fee_reconciliation_items WHERE subscription_invoice_id = $1`,
          [invoice],
        ),
      ).toEqual([{ outcome: 'subscription_dispute' }]);
    });

    it('moves nothing for a dispute opened or won, lost after a win, lost for another amount, or lost on a voided invoice; each goes to finance', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      const [may] = await invoicesOf(subscription);
      at('2027-05-20T09:00:00.000Z');
      for (const type of ['dispute.opened', 'dispute.won', 'dispute.lost'] as const) {
        expect(await apply(await eventFor(may!.id, { type }))).toMatchObject({
          outcome: 'reconciliation',
        });
      }
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Paid });

      // A renewal voided by a scheduled change, then disputed; and a loss for another amount.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const renewal = (await invoicesOf(subscription))[1]!;
      await changeSubscription(harness, await signedIn(), agency.organizationId, {
        nextPlanVersionId: cheap.version.id,
      });
      expect((await invoicesOf(subscription)).find((i) => i.id === renewal.id)).toMatchObject({
        status: 'void',
      });
      expect(await lose(renewal.id)).toMatchObject({ outcome: 'reconciliation' });
      const replacement = (await invoicesOf(subscription)).find((i) => i.status === 'issued')!;
      expect(await lose(replacement.id, { amountMinor: 1 })).toMatchObject({
        outcome: 'reconciliation',
      });

      expect(await count(`SELECT count(*)::int AS n FROM subscription_chargebacks`)).toBe(0);
      expect(
        await count(`SELECT count(*)::int AS n FROM ledger_postings WHERE kind = 'reversal'`),
      ).toBe(0);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });
      expect(
        await query(
          `SELECT outcome, count(*)::int AS n FROM fee_reconciliation_items
            WHERE origin = 'provider_event' GROUP BY outcome`,
        ),
      ).toEqual([{ outcome: 'subscription_dispute', n: 5 }]);
    });

    /* ---------------------------------------------- a payment racing its chargeback */

    describe('a payment and its chargeback applied at the same moment (FEE-019, INV-B6)', () => {
      let subscription: string;
      let june: string;

      beforeEach(async () => {
        const record = await subscribedAndPaid(dear);
        subscription = record.subscription.id;
        at('2027-05-27T09:00:00.000Z');
        await runJob();
        june = (await invoicesOf(subscription))[1]!.id;
        at('2027-05-28T09:00:00.000Z');
      });

      it('forced, the payment commits first: the chargeback waits on the subscription, then finds the invoice paid and reverses it', async () => {
        const holder = await connection();
        let paying: Promise<unknown>;
        let charging: Promise<unknown>;
        try {
          await holder.query('BEGIN');
          // The payment takes the subscription's lock, writes the invoice and
          // its month, and stops at the ledger.
          await holder.query('LOCK TABLE ledger_postings IN SHARE MODE');
          paying = pay(june);
          await waitUntilWaiting(1);
          charging = lose(june);
          await waitUntilWaiting(2);
          await holder.query('COMMIT');
          expect(await paying).toMatchObject({ outcome: 'paid' });
          expect(await charging).toMatchObject({ outcome: 'charged_back' });
        } finally {
          await holder.end();
        }
        await expectChargedBack(june);
        expect(await reversedByChargeback(june)).toEqual(expect.any(String));
        expect(await coverOf(subscription)).toEqual([
          { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-06-03)' },
          { granted: '[2027-06-03,2027-07-03)', live: 'empty' },
        ]);
      });

      it('forced, the chargeback commits first: the payment waits on the subscription, then pays and reverses in one', async () => {
        const holder = await connection();
        let charging: Promise<unknown>;
        let paying: Promise<unknown>;
        try {
          await holder.query('BEGIN');
          // The chargeback takes the subscription's lock, records its event,
          // and stops at its own row.
          await holder.query('LOCK TABLE subscription_chargebacks IN SHARE MODE');
          charging = lose(june);
          await waitUntilWaiting(1);
          paying = pay(june);
          await waitUntilWaiting(2);
          await holder.query('COMMIT');
          expect(await charging).toMatchObject({ outcome: 'charged_back' });
          expect(await paying).toMatchObject({ outcome: 'paid' });
        } finally {
          await holder.end();
        }
        await expectChargedBack(june);
        expect(await reversedByChargeback(june)).toBeNull();
      });

      it('forced at commit, the payment first and a chargeback written blind to it: the chargeback waits for the payment, then is refused at its check', async () => {
        const [holder, charger] = [await connection(), await connection()];
        let paying: Promise<unknown>;
        try {
          await holder.query('BEGIN');
          // The payment takes the subscription's lock, writes the invoice and
          // its month, and stops at the ledger.
          await holder.query('LOCK TABLE ledger_postings IN SHARE MODE');
          paying = pay(june);
          await waitUntilWaiting(1);
          // Written as no use-case would: without the subscription's lock, on
          // the invoice read unpaid, and with no reversal.
          await charger.query('BEGIN');
          const eventId = randomUUID();
          await charger.query(
            `INSERT INTO subscription_payment_events
               (id, provider, provider_event_id, type, provider_reference, amount_minor, currency,
                occurred_at, received_at, invoice_id, outcome, reconciliation_reason, note)
             SELECT $1, provider, $3, 'dispute.lost', provider_reference,
                    total_amount_minor, currency, now(), now(), id, 'charged_back', NULL, 'raw'
               FROM subscription_invoices WHERE id = $2`,
            [eventId, june, `raw-lost-${eventId}`],
          );
          // Its row key-shares the subscription the payment holds, so it waits
          // for the payment's commit; then it checks.
          const checking = charger
            .query(
              `INSERT INTO subscription_chargebacks
                 (id, event_id, invoice_id, subscription_id, amount_minor, currency, ends_on,
                  charged_back_at, recorded_at)
               SELECT $1, $2, id, subscription_id, total_amount_minor, currency, period_start,
                      now(), now()
                 FROM subscription_invoices WHERE id = $3`,
              [randomUUID(), eventId, june],
            )
            .then(() => refusal(charger.query('SET CONSTRAINTS ALL IMMEDIATE')));
          await waitUntilWaiting(2);
          await holder.query('COMMIT');
          expect(await paying).toMatchObject({ outcome: 'paid' });
          expect(await checking).toBe('23514:subscription_chargebacks_reversed');
          await charger.query('ROLLBACK');
        } finally {
          await Promise.all([holder.end(), charger.end()]);
        }
        expect(await chargebackOf(june)).toBeNull();
        expect((await ledgerOf(june)).kinds).toEqual(['subscription_paid']);
      });
    });

    it('ten rounds free-running: every invoice ends paid, charged back, reversed exactly once, and its money at zero', async () => {
      const rounds: Subscriber[] = [];
      const invoices: string[] = [];
      for (let n = 1; n <= 10; n += 1) {
        const who = await subscriberFor(n);
        rounds.push(who);
        invoices.push((await subscribed(dear, who)).openInvoiceId!);
      }
      const tally = { reversedByChargeback: 0, reversedByPayment: 0 };
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      for (const [round, invoice] of invoices.entries()) {
        // Even rounds hold the payment back a little, odd rounds the
        // chargeback, so both orders of commit come up.
        const results = await Promise.allSettled([
          (async () => {
            if (round % 2 === 0) await pause(40);
            return pay(invoice);
          })(),
          (async () => {
            if (round % 2 === 1) await pause(40);
            return lose(invoice);
          })(),
        ]);
        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
        await expectChargedBack(invoice);
        if ((await reversedByChargeback(invoice)) === null) tally.reversedByPayment += 1;
        else tally.reversedByChargeback += 1;
      }
      for (const who of rounds) {
        expect(await held(who)).toMatchObject({ source: 'baseline' });
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `subscription payment against chargeback, 10 rounds: reversed by the chargeback ${tally.reversedByChargeback}, by the payment ${tally.reversedByPayment}`,
      );
    });

    it('an upgrade and a chargeback of the month in force, at once, in rounds: the chargeback lapses the subscription either way, an upgrade made first keeping nothing alive; the payment is reversed once either way', async () => {
      const rounds: Subscriber[] = [];
      const mays: string[] = [];
      for (const n of [1, 2, 3, 4, 5, 6]) {
        const who = await subscriberFor(n);
        rounds.push(who);
        const record = await subscribedAndPaid(cheap, who);
        mays.push((await invoicesOf(record.subscription.id))[0]!.id);
      }
      at('2027-05-20T09:00:00.000Z');
      const tally = { chargebackFirst: 0, upgradeFirst: 0 };
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      for (const [round, who] of rounds.entries()) {
        const signedInNow = await signedIn(who);
        const [upgrading, charging] = await Promise.allSettled([
          (async () => {
            if (round % 2 === 0) await pause(40);
            return changeSubscription(harness, signedInNow, who.organizationId, {
              nextPlanVersionId: dear.version.id,
            });
          })(),
          (async () => {
            if (round % 2 === 1) await pause(40);
            return lose(mays[round]!);
          })(),
        ]);
        expect(charging.status).toBe('fulfilled');
        await expectChargedBack(mays[round]!);
        const [row] = await query<Array<{ id: string; state: string }>>(
          `SELECT id, state FROM organization_subscriptions WHERE organization_id = $1`,
          [who.organizationId],
        );
        // Either way the month ends today, with no dunning, and nothing is held.
        expect(row!.state).toBe('lapsed');
        expect(await held(who)).toMatchObject({ source: 'baseline' });
        expect(await coverOf(row!.id)).toEqual([
          { granted: '[2027-05-03,2027-06-03)', live: '[2027-05-03,2027-05-20)' },
        ]);
        expect(await endingsOf(row!.id)).toEqual([]);
        if (upgrading.status === 'rejected') {
          tally.chargebackFirst += 1;
          // The upgrade waited on the subscription's lock and then found it no
          // longer open: as for any change after a lapse, nothing to change.
          expect((upgrading.reason as Refusal).code).toBe(ErrorCode.NOT_FOUND);
          expect(await upgradesOf(row!.id)).toEqual([]);
        } else {
          tally.upgradeFirst += 1;
          expect(upgrading.value.plan.version.id).toBe(dear.version.id);
          expect(await upgradesOf(row!.id)).toHaveLength(1);
        }
      }
      console.warn(
        `upgrade against a chargeback of the month in force, 6 rounds: chargeback first ${tally.chargebackFirst}, upgrade first ${tally.upgradeFirst}`,
      );
    });
  });

  /* ========================================================= the database alone */

  describe('the database, on its own', () => {
    it('refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an invoice, and any change', async () => {
      const record = await subscribedAndPaid(dear);
      const [may] = await invoicesOf(record.subscription.id);
      const event = async (type: string, outcome: string, amount = 25_000) => {
        const id = randomUUID();
        await query(
          `INSERT INTO subscription_payment_events
             (id, provider, provider_event_id, type, provider_reference, amount_minor, currency,
              occurred_at, received_at, invoice_id, outcome, reconciliation_reason, note)
           SELECT $1, provider, $6, $2, provider_reference, $3, currency,
                  now(), now(), id, $4,
                  CASE WHEN $4 = 'reconciliation' THEN 'subscription_dispute' END, 'raw'
             FROM subscription_invoices WHERE id = $5`,
          [id, type, amount, outcome, may!.id, `raw-${id}`],
        );
        return id;
      };
      const chargeback = (
        eventId: string,
        amount = 25_000,
        subscriptionId = record.subscription.id,
      ) =>
        query(
          `INSERT INTO subscription_chargebacks
             (id, event_id, invoice_id, subscription_id, amount_minor, currency, ends_on,
              charged_back_at, recorded_at)
           VALUES ($1, $2, $3, $4, $5, 'GHS', '2027-05-03', now(), now())`,
          [randomUUID(), eventId, may!.id, subscriptionId, amount],
        );

      const opened = await event('dispute.opened', 'reconciliation');
      expect(await refusal(chargeback(opened))).toBe(
        '23514:subscription_chargebacks_from_lost_dispute',
      );
      const queued = await event('dispute.lost', 'reconciliation');
      expect(await refusal(chargeback(queued))).toBe(
        '23514:subscription_chargebacks_from_lost_dispute',
      );
      const partial = await event('dispute.lost', 'charged_back', 100);
      expect(await refusal(chargeback(partial, 100))).toBe(
        '23514:subscription_chargebacks_from_lost_dispute',
      );
      const lost = await event('dispute.lost', 'charged_back');
      const other = await subscribedAndPaid(dear, await subscriberFor(1));
      expect(await refusal(chargeback(lost, 25_000, other.subscription.id))).toBe(
        '23514:subscription_chargebacks_from_lost_dispute',
      );

      await lose(may!.id);
      expect(await refusal(chargeback(lost))).toBe(
        '23505:subscription_chargebacks_once_per_invoice',
      );
      // A second chargeback of the same lost dispute would also be a second
      // for its invoice: `_once_per_event` stands behind `_once_per_invoice`
      // and `_from_lost_dispute`, which refuse it first.
      expect(
        await refusal(query(`UPDATE subscription_chargebacks SET ends_on = '2027-05-20'`)),
      ).toBe('23514:subscription_chargebacks_immutable');
      expect(await refusal(query(`DELETE FROM subscription_chargebacks`))).toBe(
        '23514:subscription_chargebacks_immutable',
      );
    });

    it('refuses at commit a chargeback of a paid invoice whose payment is not reversed', async () => {
      const record = await subscribedAndPaid(dear);
      const [may] = await invoicesOf(record.subscription.id);
      const client = await connection();
      try {
        await client.query('BEGIN');
        const eventId = randomUUID();
        await client.query(
          `INSERT INTO subscription_payment_events
             (id, provider, provider_event_id, type, provider_reference, amount_minor, currency,
              occurred_at, received_at, invoice_id, outcome, reconciliation_reason, note)
           SELECT $1, provider, $3, 'dispute.lost', provider_reference,
                  total_amount_minor, currency, now(), now(), id, 'charged_back', NULL, 'raw'
             FROM subscription_invoices WHERE id = $2`,
          [eventId, may!.id, `raw-${eventId}`],
        );
        await client.query(
          `INSERT INTO subscription_chargebacks
             (id, event_id, invoice_id, subscription_id, amount_minor, currency, ends_on,
              charged_back_at, recorded_at)
           VALUES ($1, $2, $3, $4, 25000, 'GHS', '2027-05-03', now(), now())`,
          [randomUUID(), eventId, may!.id, record.subscription.id],
        );
        expect(await refusal(client.query('COMMIT'))).toBe(
          '23514:subscription_chargebacks_reversed',
        );
      } finally {
        await client.end();
      }
      expect(await chargebackOf(may!.id)).toBeNull();
    });

    it('refuses an ending that does not shorten a period of its own subscription, one not for a dearer version, a second, any change, and one whose subscription is not moved to its version by commit', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const periodId = (
        await query<Array<{ id: string }>>(
          `SELECT id FROM subscription_periods WHERE subscription_id = $1`,
          [subscription],
        )
      )[0]!.id;
      const ending = (
        input: { endsOn?: string; to?: string; period?: string; subscription?: string } = {},
      ) =>
        query(
          `INSERT INTO subscription_period_endings
             (id, period_id, subscription_id, ends_on, upgraded_to, recorded_by, recorded_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [
            randomUUID(),
            input.period ?? periodId,
            input.subscription ?? subscription,
            input.endsOn ?? '2027-05-10',
            input.to ?? dear.version.id,
            agency.administrator.userId,
          ],
        );
      const other = await subscribedAndPaid(cheap, await subscriberFor(1));

      expect(await refusal(ending({ endsOn: '2027-06-03' }))).toBe(
        '23514:subscription_period_endings_shorten',
      );
      expect(await refusal(ending({ subscription: other.subscription.id }))).toBe(
        '23514:subscription_period_endings_shorten',
      );
      const twin = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 50_00 });
      expect(await refusal(ending({ to: twin.version.id }))).toBe(
        '23514:subscription_period_endings_from_upgrade',
      );
      expect(await refusal(ending({ to: cheap.version.id }))).toBe(
        '23514:subscription_period_endings_from_upgrade',
      );
      // Written without moving the subscription to the version: refused at commit.
      expect(
        await refusal(
          harness.dataSource.transaction(async (manager) => {
            await manager.query(
              `INSERT INTO subscription_period_endings
               (id, period_id, subscription_id, ends_on, upgraded_to, recorded_by, recorded_at)
             VALUES ($1, $2, $3, '2027-05-10', $4, $5, now())`,
              [randomUUID(), periodId, subscription, dear.version.id, agency.administrator.userId],
            );
          }),
        ),
      ).toBe('23514:subscription_period_endings_upgraded');

      // An ending the first rule of 2026-12-15 recorded, which stands.
      at('2027-05-10T09:00:00.000Z');
      await endedByEarlierUpgrade(subscription, '2027-05-10', dear);
      expect(await endingsOf(subscription)).toEqual([
        { period: '[2027-05-03,2027-06-03)', ends_on: '2027-05-10', upgraded_to: dear.version.id },
      ]);
      expect(await refusal(ending({ to: dear.version.id }))).toBe(
        '23514:subscription_period_endings_from_upgrade',
      );
      const priciest = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 900_00 });
      expect(await refusal(ending({ to: priciest.version.id, endsOn: '2027-05-11' }))).toBe(
        '23505:subscription_period_endings_once',
      );
      expect(
        await refusal(query(`UPDATE subscription_period_endings SET ends_on = '2027-05-11'`)),
      ).toBe('23514:subscription_period_endings_immutable');
      expect(await refusal(query(`DELETE FROM subscription_period_endings`))).toBe(
        '23514:subscription_period_endings_immutable',
      );
      // An ending is a record: its migration will not be reverted while one exists.
      expect(await revertRefusal(new SubscriptionEndingsAndPauses1797500000000())).toMatch(
        /^Cannot revert SubscriptionEndingsAndPauses1797500000000 while it holds records the earlier schema cannot: 1 period ending\(s\)/,
      );
    });

    it('refuses an upgrade of a period not its subscription’s, of a subscription not live, or of a period over by then; one not dearer than every version the period has run on; any change; and one whose subscription is not moved to its version by commit', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      const periodOf = async (subscriptionId: string) =>
        (
          await query<Array<{ id: string }>>(
            `SELECT id FROM subscription_periods WHERE subscription_id = $1`,
            [subscriptionId],
          )
        )[0]!.id;
      const periodId = await periodOf(subscription);
      // One statement, so one transaction: a row the guard lets through is
      // still refused at commit unless the subscription moved to its version.
      const raise = (
        input: { to?: string; period?: string; subscription?: string; at?: string } = {},
      ) =>
        query(
          `INSERT INTO subscription_period_upgrades
             (id, period_id, subscription_id, upgraded_to, effective_at, recorded_by, recorded_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [
            randomUUID(),
            input.period ?? periodId,
            input.subscription ?? subscription,
            input.to ?? dear.version.id,
            input.at ?? '2027-05-10T09:00:00.000Z',
            agency.administrator.userId,
          ],
        );
      const other = await subscribedAndPaid(cheap, await subscriberFor(1));

      expect(await refusal(raise({ subscription: other.subscription.id }))).toBe(
        '23514:subscription_period_upgrades_in_force',
      );
      // May covers its dates to 2 June: on 3 June it is over.
      expect(await refusal(raise({ at: '2027-06-03T00:00:00.000Z' }))).toBe(
        '23514:subscription_period_upgrades_in_force',
      );
      const twin = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 50_00 });
      expect(await refusal(raise({ to: twin.version.id }))).toBe(
        '23514:subscription_period_upgrades_dearer',
      );
      const cheaper = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 10_00 });
      expect(await refusal(raise({ to: cheaper.version.id }))).toBe(
        '23514:subscription_period_upgrades_dearer',
      );
      // The use-cases price every plan in the billing currency, so only a
      // version written past them can be in another. However large its
      // amount, it is not dearer: amounts in two currencies do not compare.
      const foreign = randomUUID();
      await query(
        `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
           tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
           trial_days, terms, available_from, ends_at, created_by, created_at)
         SELECT $1, v.plan_id,
                (SELECT max(version) + 1 FROM subscription_plan_versions WHERE plan_id = v.plan_id),
                v.price_minor * 10, CASE WHEN v.currency = 'USD' THEN 'GHS' ELSE 'USD' END,
                v.tax_treatment, v.promoted_placements, v.analytics_depth, v.feed_access,
                v.staff_seats, v.trial_days, v.terms, v.available_from, NULL, v.created_by,
                v.created_at
           FROM subscription_plan_versions v WHERE v.id = $2`,
        [foreign, twin.version.id],
      );
      expect(await refusal(raise({ to: foreign }))).toBe(
        '23514:subscription_period_upgrades_dearer',
      );
      expect(await refusal(raise())).toBe('23514:subscription_period_upgrades_moved');
      expect(await upgradesOf(subscription)).toEqual([]);

      // Raised once, a period is never raised to a version it has run on or
      // below it. `_once` stands behind `_dearer`, which refuses first.
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      const later = '2027-05-11T09:00:00.000Z';
      expect(await refusal(raise({ to: dear.version.id, at: later }))).toBe(
        '23514:subscription_period_upgrades_dearer',
      );
      const middle = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 120_00 });
      expect(await refusal(raise({ to: middle.version.id, at: later }))).toBe(
        '23514:subscription_period_upgrades_dearer',
      );
      expect(
        await refusal(query(`UPDATE subscription_period_upgrades SET effective_at = now()`)),
      ).toBe('23514:subscription_period_upgrades_immutable');
      expect(await refusal(query(`DELETE FROM subscription_period_upgrades`))).toBe(
        '23514:subscription_period_upgrades_immutable',
      );

      // A subscription no longer live raises nothing, even with a month that
      // still covers: set here by hand, as no application path reaches it.
      const otherPeriod = await periodOf(other.subscription.id);
      await query(
        `UPDATE organization_subscriptions
            SET state = 'lapsed', end_reason = 'lapsed', ended_at = now(), version = version + 1
          WHERE id = $1`,
        [other.subscription.id],
      );
      expect(
        await refusal(raise({ period: otherPeriod, subscription: other.subscription.id })),
      ).toBe('23514:subscription_period_upgrades_in_force');
      expect(await upgradesOf(subscription)).toHaveLength(1);
    });

    it('reads where the cover ends from what each period still covers, not from the dates it was granted', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await endedByEarlierUpgrade(subscription, '2027-05-10', dear);
      const fresh = (await invoicesOf(subscription)).find((i) => i.status === 'issued')!;
      expect(fresh).toMatchObject({ start: '2027-05-10', end: '2027-06-10' });
      // As granted, May runs to 3 June. It covers to 10 May now, where the
      // next period and the next invoice must start.
      const grant = (from: string, to: string) =>
        query(
          `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
             period, granted_at)
           VALUES ($1, $2, NULL, $3, 'trial', daterange($4::date, $5::date, '[)'), now())`,
          [randomUUID(), subscription, dear.version.id, from, to],
        );
      expect(await refusal(grant('2027-06-03', '2027-07-03'))).toBe(
        '23514:subscription_periods_contiguous',
      );
      expect(await refusal(grant('2027-05-10', '2027-06-10'))).toBe(
        '23514:subscription_periods_trial_valid',
      );
      const invoice = (start: string, end: string) =>
        query(
          `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
             currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
             period_start, period_end, status, provider, provider_reference, issued_at)
           SELECT $1::uuid, subscription_id, organization_id, plan_version_id, currency,
                  fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
                  $3::date, $4::date, 'issued', provider, 'raw-' || $1::text, issued_at
             FROM subscription_invoices WHERE id = $2`,
          [randomUUID(), fresh.id, start, end],
        );
      expect(await refusal(invoice('2027-06-03', '2027-07-03'))).toBe(
        '23514:subscription_invoices_next_period',
      );
      expect(await refusal(invoice('2027-05-10', '2027-06-10'))).toBe(
        '23505:subscription_invoices_one_per_period',
      );
      // `subscription_periods_no_overlap` stands behind `_contiguous`: a
      // period must start where every other still-covered range ends, so it
      // cannot overlap one. The mutation run records it as a backstop.
      expect(await overlapsOf(subscription)).toBe(0);
    });

    it('will not revert its migration while it holds a chargeback, and says why rather than failing a check', async () => {
      const record = await subscribedAndPaid(dear);
      await lose((await invoicesOf(record.subscription.id))[0]!.id);
      await harness.deliverOutbox();
      const message = await revertRefusal(new SubscriptionEndingsAndPauses1797500000000());
      expect(message).toMatch(/^Cannot revert SubscriptionEndingsAndPauses1797500000000/);
      expect(message).toContain('1 chargeback(s)');
      expect(message).toContain('1 charged-back event(s)');
      expect(message).toContain('1 chargeback notice(s)');
      expect(message).not.toContain('subscription_payment_events_outcome_valid');
      expect(await count(`SELECT count(*)::int AS n FROM subscription_chargebacks`)).toBe(1);
    });
  });

  /* ============================================================ collection off */

  describe('dunning pauses while fee collection is off (ADS-024, FEE-017)', () => {
    it('stops the clock while collection is off and resumes it without resetting: the steps and the lapse move later by exactly the time it was off', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-06-04T09:00:00.000Z');
      await runJob();
      expect((await stepsOf(subscription)).map((s) => [s.step, s.due_on])).toEqual([
        ['overdue', '2027-06-03'],
      ]);

      // Off from 5 June, noon: two and a half of the fourteen days have run.
      at('2027-06-05T12:00:00.000Z');
      await runJob(false);
      at('2027-06-08T12:00:00.000Z');
      await runJob(false);
      expect(await stepsOf(subscription)).toHaveLength(1);
      expect((await read()).dunning).toMatchObject({
        stepsTaken: ['overdue'],
        // If collection resumed now: eleven and a half days from now.
        lapsesOn: '2027-06-20',
        paused: true,
      });

      // Past the day it would have lapsed, it holds everything, and the job lapses nothing.
      at('2027-06-17T09:00:00.000Z');
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: dear.version.id,
      });
      await runJob(false);
      expect(await stateOf(subscription)).toEqual({ state: 'live', end_reason: null });

      // On again from 20 June, noon: fifteen days off, so everything moves fifteen days.
      at('2027-06-20T12:00:00.000Z');
      await runJob();
      expect(
        await query(`SELECT started_at, ended_at FROM fee_collection_pauses ORDER BY started_at`),
      ).toEqual([
        {
          started_at: new Date('2027-06-05T12:00:00.000Z'),
          ended_at: new Date('2027-06-20T12:00:00.000Z'),
        },
      ]);
      expect((await read()).dunning).toMatchObject({ lapsesOn: '2027-07-02', paused: false });
      at('2027-06-21T09:00:00.000Z');
      await runJob();
      at('2027-06-25T09:00:00.000Z');
      await runJob();
      expect((await stepsOf(subscription)).map((s) => [s.step, s.due_on])).toEqual([
        ['overdue', '2027-06-03'],
        ['reminder', '2027-06-21'],
        ['final_notice', '2027-06-25'],
      ]);
      await harness.deliverOutbox();
      expect(
        (await noticesOf(OrganizationNoticeKind.SubscriptionPaymentOverdue)).map((notice) => [
          notice.details['step'],
          notice.details['lapsesOn'],
        ]),
      ).toEqual([
        ['overdue', '2027-06-17'],
        ['reminder', '2027-07-02'],
        ['final_notice', '2027-07-02'],
      ]);

      // A reset at the resume would lapse it on 4 July, noon; it lapses on 2 July.
      at('2027-07-01T23:59:59.000Z');
      expect(await held()).toMatchObject({ planVersionId: dear.version.id });
      at('2027-07-02T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
    });

    it('does not revive a subscription past its fourteenth day when collection stops', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      at('2027-05-27T09:00:00.000Z');
      await runJob();

      at('2027-06-17T12:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      at('2027-06-18T09:00:00.000Z');
      await runJob(false);
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect(await held()).toMatchObject({ source: 'baseline' });

      at('2027-06-25T09:00:00.000Z');
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      expect(await held()).toMatchObject({ source: 'baseline' });
      expect(await invoicesOf(subscription)).toHaveLength(2);
    });

    it('pauses the first invoice’s fourteen days too: never paid, it ends later by exactly the time collection was off', async () => {
      const record = await subscribed(dear);
      const subscription = record.subscription.id;
      await runJob();
      at('2027-05-06T09:00:00.000Z');
      await runJob();
      at('2027-05-08T00:00:00.000Z');
      await runJob(false);
      at('2027-05-20T00:00:00.000Z');
      await runJob();
      expect((await read()).dunning).toMatchObject({ lapsesOn: '2027-05-29', paused: false });
      at('2027-05-22T09:00:00.000Z');
      await runJob();
      expect((await stepsOf(subscription)).map((s) => [s.step, s.due_on])).toEqual([
        ['overdue', '2027-05-03'],
        ['reminder', '2027-05-06'],
        ['final_notice', '2027-05-22'],
      ]);

      at('2027-05-28T23:59:59.000Z');
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'pending', end_reason: null });
      at('2027-05-29T00:00:00.000Z');
      await runJob();
      expect(await stateOf(subscription)).toEqual({ state: 'ended', end_reason: 'never_paid' });
    });

    it('ends a cancelled subscription with the month paid for, paused or not', async () => {
      const record = await subscribedAndPaid(dear);
      at('2027-05-10T09:00:00.000Z');
      await changeSubscription(harness, await signedIn(), agency.organizationId, {
        cancelAtPeriodEnd: true,
      });
      at('2027-05-20T09:00:00.000Z');
      await runJob(false);
      at('2027-06-03T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
      await runJob(false);
      expect(await stateOf(record.subscription.id)).toEqual({
        state: 'ended',
        end_reason: 'cancelled',
      });
    });

    it('invoices nothing and tells nobody to pay while collection is off; the month’s sequence starts when it resumes', async () => {
      const record = await subscribedAndPaid(dear);
      const subscription = record.subscription.id;
      at('2027-05-20T09:00:00.000Z');
      await runJob(false);
      at('2027-05-27T09:00:00.000Z');
      await runJob(false);
      at('2027-06-05T09:00:00.000Z');
      await runJob(false);
      expect(await invoicesOf(subscription)).toHaveLength(1);
      expect(await stepsOf(subscription)).toEqual([]);
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Dunning });
      expect((await read()).dunning).toEqual({
        invoiceId: null,
        startedOn: '2027-06-03',
        stepsTaken: [],
        lapsesOn: '2027-06-19',
        paused: true,
      });

      at('2027-06-08T00:00:00.000Z');
      await runJob();
      const [, june] = await invoicesOf(subscription);
      expect(june).toMatchObject({ status: 'issued', start: '2027-06-03', end: '2027-07-03' });
      // Day 0 is the month's first day, written now; the days after it count
      // from the resumption.
      expect((await stepsOf(subscription)).map((s) => [s.step, s.due_on])).toEqual([
        ['overdue', '2027-06-03'],
      ]);
      at('2027-06-10T23:59:59.000Z');
      await runJob();
      expect(await stepsOf(subscription)).toHaveLength(1);
      at('2027-06-11T00:00:00.000Z');
      await runJob();
      expect((await stepsOf(subscription)).map((s) => s.step)).toEqual(['overdue', 'reminder']);
      at('2027-06-21T23:59:59.000Z');
      expect(await held()).toMatchObject({ standing: SubscriptionStanding.Dunning });
      at('2027-06-22T00:00:00.000Z');
      expect(await held()).toMatchObject({ source: 'baseline' });
    });

    it('opens one pause when several workers see collection off at once, and closes it once when they see it back on, in rounds; a boot records nothing', async () => {
      for (let round = 0; round < 3; round += 1) {
        at(new Date(Date.parse(START) + round * 2 * DAY_MS).toISOString());
        await Promise.all([runJob(false), runJob(false), runJob(false)]);
        expect(
          await count(
            `SELECT count(*)::int AS n FROM fee_collection_pauses WHERE ended_at IS NULL`,
          ),
        ).toBe(1);
        harness.clock.advanceSeconds(3600);
        await Promise.all([runJob(), runJob(), runJob()]);
        expect(
          await count(
            `SELECT count(*)::int AS n FROM fee_collection_pauses WHERE ended_at IS NULL`,
          ),
        ).toBe(0);
      }
      expect(await count(`SELECT count(*)::int AS n FROM fee_collection_pauses`)).toBe(3);

      const off = await bootApplication(START, { payments: false });
      await off.close();
      expect(await count(`SELECT count(*)::int AS n FROM fee_collection_pauses`)).toBe(3);
    });

    it('keeps the record of when collection was off, in the database', async () => {
      const insert = (startedAt: string, endedAt: string | null = null) =>
        query(`INSERT INTO fee_collection_pauses (id, started_at, ended_at) VALUES ($1, $2, $3)`, [
          randomUUID(),
          startedAt,
          endedAt,
        ]);
      expect(await refusal(insert('2027-06-01T00:00:00Z', '2027-06-02T00:00:00Z'))).toBe(
        '23514:fee_collection_pauses_closed_once',
      );
      await insert('2027-06-05T00:00:00Z');
      // Two open pauses always overlap, so the exclusion refuses the second
      // before `fee_collection_pauses_one_open` is consulted.
      expect(await refusal(insert('2027-06-06T00:00:00Z'))).toBe(
        '23P01:fee_collection_pauses_no_overlap',
      );
      expect(
        await refusal(query(`UPDATE fee_collection_pauses SET ended_at = '2027-06-04T00:00:00Z'`)),
      ).toBe('23514:fee_collection_pauses_ordered');
      await query(`UPDATE fee_collection_pauses SET ended_at = '2027-06-10T00:00:00Z'`);
      expect(
        await refusal(query(`UPDATE fee_collection_pauses SET ended_at = '2027-06-11T00:00:00Z'`)),
      ).toBe('23514:fee_collection_pauses_closed_once');
      expect(await refusal(query(`UPDATE fee_collection_pauses SET ended_at = NULL`))).toBe(
        '23514:fee_collection_pauses_closed_once',
      );
      expect(
        await refusal(
          query(`UPDATE fee_collection_pauses SET started_at = '2027-06-04T00:00:00Z'`),
        ),
      ).toBe('23514:fee_collection_pauses_closed_once');
      expect(await refusal(insert('2027-06-07T00:00:00Z'))).toBe(
        '23P01:fee_collection_pauses_no_overlap',
      );
      expect(await refusal(query(`DELETE FROM fee_collection_pauses`))).toBe(
        '23514:fee_collection_pauses_immutable',
      );
    });
  });
});
