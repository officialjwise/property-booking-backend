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
import { SubscriptionUpgradesCarried1797530000000 } from '../../src/infrastructure/database/migrations/1797530000000-SubscriptionUpgradesCarried';
import { SubscriptionImmediateUpgrades1797540000000 } from '../../src/infrastructure/database/migrations/1797540000000-SubscriptionImmediateUpgrades';
import { SubscriptionUpgradeChargebacks1797600000000 } from '../../src/infrastructure/database/migrations/1797600000000-SubscriptionUpgradeChargebacks';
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
 * - An upgrade is carried by one invoice at its price before a downgrade
 *   takes effect (ADR-0010, later still on 2026-12-15). A change to a
 *   cheaper version asked for before then applies from the invoice after the
 *   one that first charges the upgraded price. Proven for a genuine upgrade,
 *   which notices no difference, and for the loop the rule closes, with the
 *   races against the invoice that carries the upgrade and a guard the
 *   database holds on its own.
 * - The immediate upgrade belongs to the organization, once until it is paid
 *   for (ADR-0010, 2026-12-16). An organization holding an upgrade it took
 *   at once, with no invoice at its price paid since, gets its next upgrade
 *   when that upgrade's invoice is paid, on this subscription or a later
 *   one. Proven for the honest customer, who never meets it, and for
 *   cancelling and subscribing again, which does not reset it, with the
 *   races and the guards the database holds on its own. Three tests above
 *   asserted a second upgrade in force at once before any invoice; each now
 *   pays an invoice between, or asserts the wait, and the evidence file says
 *   which.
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
   *
   * Since 2026-12-16 a subscription standing at an upgrade no invoice has
   * carried is its organization's one immediate upgrade
   * (`organization_subscriptions_upgrade_recorded`), and
   * `SubscriptionImmediateUpgrades1797540000000` recorded one for each such
   * subscription it found. This writes that record too, as the migration
   * leaves a database the first rule wrote to.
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
      await manager.query(
        `INSERT INTO subscription_immediate_upgrades
           (id, organization_id, subscription_id, upgraded_to, taken_at, taken_by)
         SELECT gen_random_uuid(), s.organization_id, s.id, $2, $3, $4
           FROM organization_subscriptions s WHERE s.id = $1`,
        [subscriptionId, to.version.id, harness.clock.now(), agency.administrator.userId],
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
      // Since 2026-12-16 a second upgrade is in force at once only after an
      // invoice at the first one's price is paid (ADR-0010): June, paid in
      // advance at the middle version, carries it.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      at('2027-05-28T09:00:00.000Z');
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
          effective_at: '2027-05-28T09:00:00.000Z',
        },
        {
          period: '[2027-06-03,2027-07-03)',
          upgraded_to: dear.version.id,
          effective_at: '2027-05-28T09:00:00.000Z',
        },
      ]);
      const versionAt = async (instant: string) =>
        (await held(agency, new Date(instant))).planVersionId;
      expect(await versionAt('2027-05-10T08:59:59.999Z')).toBe(cheap.version.id);
      expect(await versionAt('2027-05-10T09:00:00.000Z')).toBe(middle.version.id);
      expect(await versionAt('2027-05-28T08:59:59.999Z')).toBe(middle.version.id);
      expect(await versionAt('2027-05-28T09:00:00.000Z')).toBe(dear.version.id);
      expect(await versionAt('2027-06-02T23:59:59.999Z')).toBe(dear.version.id);
      expect(await versionAt('2027-07-02T23:59:59.999Z')).toBe(dear.version.id);
      expect(await invoicesOf(subscription)).toHaveLength(2);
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

    it('the window the product owner accepted: upgraded on the second day, then changed back and cancelled before the next invoice, the month runs out on the better plan and nothing more is charged; the change back waits for the month after the next invoice', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);

      // Changing back before any invoice charged the upgrade waits a month
      // more: the next invoice is at the upgraded price, and the change
      // applies from the one after (ADR-0010, later still on 2026-12-15).
      // Until then this invoice was at the cheaper price.
      at('2027-05-05T09:00:00.000Z');
      const back = await upgrade(cheap);
      expect(back.plan.version.id).toBe(dear.version.id);
      expect(back.nextPlan!.version.id).toBe(cheap.version.id);
      expect(back.nextPlanFrom).toBe('2027-07-03');
      expect(back.entitlements).toMatchObject({ planVersionId: dear.version.id });
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      expect((await invoicesOf(subscription))[1]).toMatchObject({
        status: 'issued',
        start: '2027-06-03',
        total: '25000',
        plan_version_id: dear.version.id,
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
        ['void', 'cancelled', '25000'],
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

  /* ========================================================= upgrades, carried */

  describe('an upgrade is carried by one invoice at its price before a downgrade takes effect (ADR-0010, later still on 2026-12-15; ADS-021, ADS-022, ADS-023, ADS-025)', () => {
    /** Each invoice as [status, month, total, version], earliest first. */
    const billOf = async (subscriptionId: string) =>
      (await invoicesOf(subscriptionId)).map((i) => [
        i.status,
        i.start,
        i.total,
        i.plan_version_id,
      ]);
    /** A change of plan to any version: an upgrade when it is dearer, otherwise from a later month. */
    const changeTo = (plan: PlanVersionRecord, who: Subscriber = agency) => upgrade(plan, who);
    const scheduledFromOf = async (subscriptionId: string) =>
      (
        await query<Array<{ scheduled_from: string | null }>>(
          `SELECT scheduled_from::text AS scheduled_from FROM organization_subscriptions WHERE id = $1`,
          [subscriptionId],
        )
      )[0]!.scheduled_from;
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('changed back before any invoice charged the upgrade: the next invoice is at the upgraded price, paying it keeps the change waiting, and the change applies from the invoice after it', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);

      at('2027-05-05T09:00:00.000Z');
      const back = await changeTo(cheap);
      expect(back.plan.version.id).toBe(dear.version.id);
      expect(back.nextPlan!.version.id).toBe(cheap.version.id);
      // Not June, the next month invoiced: July, the month after it.
      expect(back).toMatchObject({ coveredUntil: '2027-06-03', nextPlanFrom: '2027-07-03' });
      expect(back.entitlements).toMatchObject({ planVersionId: dear.version.id });
      expect(await scheduledFromOf(subscription)).toBe('2027-07-03');
      expect(
        await query<Array<{ metadata: Record<string, unknown> }>>(
          `SELECT metadata FROM audit_events WHERE action = $1 AND target_id = $2
            ORDER BY occurred_at`,
          [AuditAction.SubscriptionChanged, subscription],
        ),
      ).toEqual([
        { metadata: expect.objectContaining({ upgrade: true }) as unknown },
        {
          metadata: {
            fromPlanVersionId: dear.version.id,
            scheduledPlanVersionId: cheap.version.id,
            scheduledFrom: '2027-07-03',
          },
        },
      ]);

      // June is invoiced at the upgraded price: the invoice that carries it.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      expect(june).toMatchObject({
        status: 'issued',
        start: '2027-06-03',
        end: '2027-07-03',
        total: '25000',
        plan_version_id: dear.version.id,
      });
      await pay(june.id);
      const paid = await read();
      expect(paid.plan.version.id).toBe(dear.version.id);
      expect(paid.nextPlan!.version.id).toBe(cheap.version.id);
      expect(paid).toMatchObject({ coveredUntil: '2027-07-03', nextPlanFrom: '2027-07-03' });

      // June runs on the upgraded version; July is invoiced at the cheaper
      // one, and runs on it.
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      const july = (await invoicesOf(subscription))[2]!;
      expect(july).toMatchObject({
        status: 'issued',
        start: '2027-07-03',
        total: '5000',
        plan_version_id: cheap.version.id,
      });
      await pay(july.id);
      const after = await read();
      expect(after.plan.version.id).toBe(cheap.version.id);
      expect(after).toMatchObject({ nextPlan: null, nextPlanFrom: null });
      expect(await scheduledFromOf(subscription)).toBeNull();
      expect(await held(agency, new Date('2027-07-02T23:59:59.999Z'))).toMatchObject({
        planVersionId: dear.version.id,
      });
      expect(await held(agency, new Date('2027-07-03T00:00:00.000Z'))).toMatchObject({
        planVersionId: cheap.version.id,
        entitlements: { ...LITTLE, staffSeats: null },
      });
      // One month at the dearer rate: what the upgrade cost.
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '25000', dear.version.id],
        ['paid', '2027-07-03', '5000', cheap.version.id],
      ]);
    });

    it('a genuine upgrade notices no difference: kept, each month is invoiced as before; changed back once the upgraded price was paid, the change applies from the next month, as before', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        coveredUntil: '2027-06-03',
        openInvoiceId: null,
      });
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[2]!.id);
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '25000', dear.version.id],
        ['paid', '2027-07-03', '25000', dear.version.id],
      ]);

      // Changed back after the upgraded price was paid: from the next month,
      // the month the next invoice is for, as any change is.
      at('2027-07-10T09:00:00.000Z');
      const back = await changeTo(cheap);
      expect(back.nextPlan!.version.id).toBe(cheap.version.id);
      expect(back).toMatchObject({ coveredUntil: '2027-08-03', nextPlanFrom: '2027-08-03' });
      expect(await scheduledFromOf(subscription)).toBeNull();
      at('2027-07-27T09:00:00.000Z');
      await runJob();
      expect((await invoicesOf(subscription))[3]).toMatchObject({
        status: 'issued',
        start: '2027-08-03',
        total: '5000',
        plan_version_id: cheap.version.id,
      });
      // Left unpaid, August's sequence holds the version it is invoiced at.
      expect(await held(agency, new Date('2027-08-05T09:00:00.000Z'))).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: cheap.version.id,
      });
    });

    it('changed back while the invoice that carries the upgrade is open: it is left as it is, and clearing the change leaves it too', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      expect(june).toMatchObject({ status: 'issued', total: '25000' });

      at('2027-05-28T09:00:00.000Z');
      const back = await changeTo(cheap);
      expect(back).toMatchObject({
        openInvoiceId: june.id,
        coveredUntil: '2027-06-03',
        nextPlanFrom: '2027-07-03',
      });
      harness.clock.advanceSeconds(1);
      const cleared = await changeSubscription(harness, await signedIn(), agency.organizationId, {
        nextPlanVersionId: null,
      });
      expect(cleared).toMatchObject({ nextPlan: null, nextPlanFrom: null, openInvoiceId: june.id });
      expect(await scheduledFromOf(subscription)).toBeNull();
      harness.clock.advanceSeconds(1);
      expect(await changeTo(cheap)).toMatchObject({
        nextPlanFrom: '2027-07-03',
        openInvoiceId: june.id,
      });
      // Nothing was replaced: June stands at the upgraded price.
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
      expect(
        await count(`SELECT count(*)::int AS n FROM audit_events WHERE action = $1`, [
          AuditAction.SubscriptionInvoiceVoided,
        ]),
      ).toBe(0);

      // Paid, it carries the upgrade, and the change waits for July.
      await pay(june.id);
      const paid = await read();
      expect(paid.nextPlan!.version.id).toBe(cheap.version.id);
      expect(paid).toMatchObject({ coveredUntil: '2027-07-03', nextPlanFrom: '2027-07-03' });
    });

    it('in the dunning sequence of the month that carries the upgrade, changed back, or upgraded there and changed back: that month stays at the upgraded price, and so do the entitlements it grants while unpaid', async () => {
      const other = await subscriberFor(1);
      const before = await subscribedAndPaid(cheap);
      const during = await subscribedAndPaid(cheap, other);
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(before.subscription.id))[1]!;
      expect(june).toMatchObject({ total: '25000' });

      // Both Junes unpaid, their sequences under way.
      at('2027-06-04T09:00:00.000Z');
      await runJob();
      const back = await changeTo(cheap);
      expect(back).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        openInvoiceId: june.id,
        coveredUntil: '2027-06-03',
        nextPlanFrom: '2027-07-03',
      });
      expect(back.dunning).toMatchObject({ invoiceId: june.id, startedOn: '2027-06-03' });

      // Upgraded in the sequence, June is repriced; changed back, it stays.
      await upgrade(dear, other);
      const repriced = (await invoicesOf(during.subscription.id)).find(
        (i) => i.status === 'issued',
      )!;
      expect(repriced).toMatchObject({ start: '2027-06-03', total: '25000' });
      harness.clock.advanceSeconds(1);
      const otherBack = await changeTo(cheap, other);
      expect(otherBack).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        openInvoiceId: repriced.id,
        nextPlanFrom: '2027-07-03',
      });

      // While unpaid, each holds what June is invoiced at: the upgrade.
      for (const who of [agency, other]) {
        expect(await held(who, new Date('2027-06-05T09:00:00.000Z'))).toMatchObject({
          standing: SubscriptionStanding.Dunning,
          planVersionId: dear.version.id,
          entitlements: { ...EVERYTHING, staffSeats: null },
        });
      }
      await pay(june.id);
      await pay(repriced.id);
      for (const [who, subscription] of [
        [agency, before.subscription.id],
        [other, during.subscription.id],
      ] as const) {
        const now = await read(who);
        expect(now).toMatchObject({ coveredUntil: '2027-07-03', nextPlanFrom: '2027-07-03' });
        expect(now.nextPlan!.version.id).toBe(cheap.version.id);
        expect((await billOf(subscription)).filter(([status]) => status === 'paid')).toEqual([
          ['paid', '2027-05-03', '5000', cheap.version.id],
          ['paid', '2027-06-03', '25000', dear.version.id],
        ]);
      }
      // July, the month the change waited for, left unpaid: its sequence
      // holds the version it is invoiced at, the cheaper one.
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      for (const who of [agency, other]) {
        expect(await held(who, new Date('2027-07-05T09:00:00.000Z'))).toMatchObject({
          standing: SubscriptionStanding.Dunning,
          planVersionId: cheap.version.id,
        });
      }
    });

    it('cancelled and resumed after changing back: the month is invoiced again at the upgraded price', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-05T09:00:00.000Z');
      await changeTo(cheap);
      at('2027-05-27T09:00:00.000Z');
      await runJob();

      at('2027-05-28T09:00:00.000Z');
      await changeSubscription(harness, await signedIn(), agency.organizationId, {
        cancelAtPeriodEnd: true,
      });
      harness.clock.advanceSeconds(1);
      const resumed = await changeSubscription(harness, await signedIn(), agency.organizationId, {
        cancelAtPeriodEnd: false,
      });
      expect(resumed.subscription.cancelAtPeriodEnd).toBe(false);
      expect(resumed.nextPlan!.version.id).toBe(cheap.version.id);
      expect(resumed.nextPlanFrom).toBe('2027-07-03');
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['void', '2027-06-03', '25000', dear.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
    });

    it('upgraded twice and changed back to the version between: the next invoice is at the dearest, the latest upgrade’s', async () => {
      const middle = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 120_00,
      });
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      // Since 2026-12-16 the second upgrade is in force at once only after an
      // invoice at the first one's price is paid (ADR-0010): June, at the
      // middle version, carries it.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      at('2027-05-28T09:00:00.000Z');
      expect((await upgrade(dear)).plan.version.id).toBe(dear.version.id);
      at('2027-05-29T09:00:00.000Z');
      expect((await changeTo(middle)).nextPlanFrom).toBe('2027-08-03');
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[2]!.id);
      at('2027-07-27T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '12000', middle.version.id],
        ['paid', '2027-07-03', '25000', dear.version.id],
        ['issued', '2027-08-03', '12000', middle.version.id],
      ]);
    });

    it('an upgrade while a change back waits replaces it: since 2026-12-16 the upgrade waits for the next invoice, at its price, and the change back no longer waits', async () => {
      const middle = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 120_00,
      });
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-11T09:00:00.000Z');
      expect((await changeTo(cheap)).nextPlanFrom).toBe('2027-07-03');
      // Until an invoice at the first upgrade's price is paid, the
      // organization's flag is set: this upgrade waits for its invoice
      // (ADR-0010, 2026-12-16). Until 2026-12-16 it was in force at once.
      // Once that invoice is paid, an upgrade over a change back still
      // waiting is in force at once and clears it: the per-organization
      // block proves that.
      at('2027-05-12T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded.plan.version.id).toBe(middle.version.id);
      expect(upgraded.nextPlan!.version.id).toBe(dear.version.id);
      expect(upgraded).toMatchObject({
        nextPlanFrom: '2027-06-03',
        immediateUpgradeAvailable: false,
      });
      expect(upgraded.entitlements).toMatchObject({ planVersionId: middle.version.id });
      expect(await scheduledFromOf(subscription)).toBeNull();
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
      // Paid in advance: in force with the month it pays for.
      await pay((await invoicesOf(subscription))[1]!.id);
      expect((await held()).planVersionId).toBe(middle.version.id);
      expect((await read()).immediateUpgradeAvailable).toBe(true);
      at('2027-06-03T00:00:00.000Z');
      expect((await held()).planVersionId).toBe(dear.version.id);
    });

    it('a version as dear as the upgrade is no downgrade: it applies from the next month, and that invoice carries the upgrade', async () => {
      const twin = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 250_00,
      });
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-11T09:00:00.000Z');
      expect(await changeTo(twin)).toMatchObject({
        coveredUntil: '2027-06-03',
        nextPlanFrom: '2027-06-03',
      });
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      // Carried at the upgraded price, so a cheaper version applies from the next month.
      at('2027-06-10T09:00:00.000Z');
      expect(await changeTo(cheap)).toMatchObject({
        coveredUntil: '2027-07-03',
        nextPlanFrom: '2027-07-03',
      });
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '25000', twin.version.id],
      ]);
    });

    it('from a trial, upgraded and changed back: the first invoice is at the upgraded price, and the change applies from the month after it', async () => {
      const trial = await publishPlan(harness, {
        entitlements: LITTLE,
        priceMinor: 50_00,
        trialDays: 14,
      });
      const record = await subscribed(trial);
      const subscription = record.subscription.id;
      at('2027-05-05T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-06T09:00:00.000Z');
      expect(await changeTo(trial)).toMatchObject({
        standing: SubscriptionStanding.Trial,
        coveredUntil: '2027-05-17',
        nextPlanFrom: '2027-06-17',
      });
      at('2027-05-10T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[0]!.id);
      at('2027-06-10T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-17', '25000', dear.version.id],
        ['issued', '2027-06-17', '5000', trial.version.id],
      ]);
    });

    it('upgraded to a promotion that ends before the next month: carried by the invoice at its plan’s standard version, whatever that costs (ADS-026)', async () => {
      const standard = await publishPlan(harness, { priceMinor: 100_00 });
      const promotion = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 150_00,
        endsAt: new Date('2027-05-31T00:00:00.000Z'),
      });
      const other = await subscriberFor(1);
      const record = await subscribedAndPaid(cheap);
      const theirs = await subscribedAndPaid(cheap, other);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(promotion);
      await upgrade(promotion, other);
      at('2027-05-11T09:00:00.000Z');
      expect((await changeTo(cheap)).nextPlanFrom).toBe('2027-07-03');
      // The other changes to the standard version the promotion ends into:
      // cheaper than the promotion, so it waits too.
      expect((await changeTo(standard, other)).nextPlanFrom).toBe('2027-07-03');
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      await pay((await invoicesOf(theirs.subscription.id))[1]!.id);
      // June was invoiced at that version anyway, so paying it brings the
      // change into force, and nothing is left waiting.
      const otherNow = await read(other);
      expect(otherNow.plan.version.id).toBe(standard.version.id);
      expect(otherNow).toMatchObject({ nextPlan: null, nextPlanFrom: null });
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '10000', standard.version.id],
        ['issued', '2027-07-03', '5000', cheap.version.id],
      ]);
      expect(await billOf(theirs.subscription.id)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '10000', standard.version.id],
        ['issued', '2027-07-03', '10000', standard.version.id],
      ]);
    });

    it('upgrading and changing back, repeated, costs a month at the upgraded price each time: the loop that held the dearer plan at the cheaper price every month is closed', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      /** Upgraded on the month's second day and changed back on its third, as the loop did. */
      const loop = async (month: string, appliesFrom: string) => {
        at(`${month}-04T09:00:00.000Z`);
        await upgrade(dear);
        at(`${month}-05T09:00:00.000Z`);
        expect((await changeTo(cheap)).nextPlanFrom).toBe(appliesFrom);
      };
      /** The job invoices the next month, and it is paid at once. */
      const renew = async (on: string) => {
        at(on);
        await runJob();
        await pay((await read()).openInvoiceId!);
      };
      await loop('2027-05', '2027-07-03');
      await renew('2027-05-27T09:00:00.000Z');
      await renew('2027-06-26T09:00:00.000Z');
      await loop('2027-07', '2027-09-03');
      await renew('2027-07-27T09:00:00.000Z');
      await renew('2027-08-27T09:00:00.000Z');
      // Under the rule this one replaces, each of these was at the cheaper
      // price. Now every upgrade is followed by an invoice at its price
      // before a cheaper one.
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '25000', dear.version.id],
        ['paid', '2027-07-03', '5000', cheap.version.id],
        ['paid', '2027-08-03', '25000', dear.version.id],
        ['paid', '2027-09-03', '5000', cheap.version.id],
      ]);
      // What was held: the cheaper plan until each upgrade's instant, and
      // after the second change back takes effect.
      const versionAt = async (instant: string) =>
        (await held(agency, new Date(instant))).planVersionId;
      expect(await versionAt('2027-05-04T08:59:59.999Z')).toBe(cheap.version.id);
      expect(await versionAt('2027-06-15T09:00:00.000Z')).toBe(dear.version.id);
      expect(await versionAt('2027-07-04T08:59:59.999Z')).toBe(cheap.version.id);
      expect(await versionAt('2027-08-15T09:00:00.000Z')).toBe(dear.version.id);
      expect(await versionAt('2027-09-03T00:00:00.000Z')).toBe(cheap.version.id);
      // What the rule leaves open, pinned so that changing it is a decision:
      // July, invoiced at the cheaper price, runs on the dearer plan from its
      // upgrade, as May did. Upgraded every other month, an organization
      // holds the dearer plan nearly always, paying the two prices in turn.
      // The product owner accepted this on 2026-12-16 as known and bounded:
      // at most half the difference, for a deliberate action every month;
      // upgrades are at once because punishing one is bad, and downgrades
      // wait because one at once is a refund by another name. Revisit only
      // when a real customer is seen doing it (ADR-0010). Each upgrade here
      // is in force at once because June and August, at the upgraded price,
      // carried the one before it (ADR-0010, 2026-12-16).
      expect(await versionAt('2027-07-15T09:00:00.000Z')).toBe(dear.version.id);
    });

    it('a change back and the payment of the invoice that carries the upgrade, at once, in rounds: either way that invoice is paid at the upgraded price, and the change applies from the month after it', async () => {
      const rounds: Subscriber[] = [];
      const records: SubscriptionRecord[] = [];
      for (const n of [1, 2, 3, 4, 5, 6]) {
        const who = await subscriberFor(n);
        rounds.push(who);
        records.push(await subscribedAndPaid(cheap, who));
      }
      at('2027-05-10T09:00:00.000Z');
      for (const who of rounds) await upgrade(dear, who);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-05-30T09:00:00.000Z');
      const tally = { paymentFirst: 0, changeFirst: 0 };
      for (const [round, who] of rounds.entries()) {
        const subscription = records[round]!.subscription.id;
        const june = (await invoicesOf(subscription))[1]!;
        const signedInNow = await signedIn(who);
        await Promise.all([
          (async () => {
            if (round % 2 === 0) await pause(40);
            return changeSubscription(harness, signedInNow, who.organizationId, {
              nextPlanVersionId: cheap.version.id,
            });
          })(),
          (async () => {
            if (round % 2 === 1) await pause(40);
            return pay(june.id);
          })(),
        ]);
        // Seen first, the payment carried the upgrade, so the change applies
        // from the next month; seen second, the change waits for the month
        // after the payment's. The same month either way.
        const waited = await scheduledFromOf(subscription);
        if (waited === null) tally.paymentFirst += 1;
        else {
          expect(waited).toBe('2027-07-03');
          tally.changeFirst += 1;
        }
        const now = await read(who);
        expect(now.plan.version.id).toBe(dear.version.id);
        expect(now.nextPlan!.version.id).toBe(cheap.version.id);
        expect(now).toMatchObject({
          coveredUntil: '2027-07-03',
          nextPlanFrom: '2027-07-03',
          openInvoiceId: null,
        });
        expect(await billOf(subscription)).toEqual([
          ['paid', '2027-05-03', '5000', cheap.version.id],
          ['paid', '2027-06-03', '25000', dear.version.id],
        ]);
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `change back against the carrying invoice's payment, 6 rounds: payment first ${tally.paymentFirst}, change first ${tally.changeFirst}`,
      );
    });

    it('a change back and the billing job invoicing the month that carries the upgrade, forced in both orders on the subscription’s row: that month is invoiced at the upgraded price either way', async () => {
      const other = await subscriberFor(1);
      const changeFirst = await subscribedAndPaid(cheap);
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      /**
       * Holds a lock while `first`, then `second`, are seen waiting, then lets
       * them go: `first` commits before `second` reads anything it wrote.
       */
      const inOrder = async (
        hold: { readonly sql: string; readonly parameters: unknown[] },
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
      ) => {
        const holder = await connection();
        try {
          await holder.query('BEGIN');
          await holder.query(hold.sql, hold.parameters);
          const one = first();
          one.catch(() => undefined);
          await waitUntilWaiting(1);
          const two = second();
          two.catch(() => undefined);
          await waitUntilWaiting(2);
          await holder.query('COMMIT');
          await Promise.all([one, two]);
        } finally {
          await holder.end();
        }
      };

      // The change first: the subscription's row is held, the change waits on
      // it, holding its organization's, and the job queues behind the change.
      at('2027-05-27T09:00:00.000Z');
      const signedInNow = await signedIn();
      await inOrder(
        {
          sql: `SELECT 1 FROM organization_subscriptions WHERE id = $1 FOR UPDATE`,
          parameters: [changeFirst.subscription.id],
        },
        () =>
          changeSubscription(harness, signedInNow, agency.organizationId, {
            nextPlanVersionId: cheap.version.id,
          }),
        () => runJob(),
      );
      // The change came first, so it waits for the month after June.
      expect(await scheduledFromOf(changeFirst.subscription.id)).toBe('2027-07-03');
      const agencyNow = await read();
      expect(agencyNow.nextPlan!.version.id).toBe(cheap.version.id);
      expect(agencyNow.nextPlanFrom).toBe('2027-07-03');
      expect(await billOf(changeFirst.subscription.id)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
      // Paid, so the later runs neither dun nor lapse it.
      await pay(agencyNow.openInvoiceId!);

      // The other organization subscribes now, so the job has a month of its
      // own to invoice, and races the change to it.
      const jobFirst = await subscribedAndPaid(cheap, other);
      at('2027-06-04T09:00:00.000Z');
      await upgrade(dear, other);
      // The job first: it takes the subscription's row, writes the invoice,
      // and stops at the outbox; the change waits on the organization's row,
      // which the invoice's reference to it holds a share of.
      at('2027-06-21T09:00:00.000Z');
      const otherSignedIn = await signedIn(other);
      await inOrder(
        { sql: 'LOCK TABLE outbox_events IN SHARE MODE', parameters: [] },
        () => runJob(),
        () =>
          changeSubscription(harness, otherSignedIn, other.organizationId, {
            nextPlanVersionId: cheap.version.id,
          }),
      );
      // The invoice came first, so the change left it and waits for the
      // month after it.
      const otherNow = await read(other);
      expect(otherNow.nextPlan!.version.id).toBe(cheap.version.id);
      expect(otherNow.nextPlanFrom).toBe('2027-07-27');
      expect(await billOf(jobFirst.subscription.id)).toEqual([
        ['paid', '2027-05-27', '5000', cheap.version.id],
        ['issued', '2027-06-27', '25000', dear.version.id],
      ]);
    });

    it('the database refuses an invoice cheaper than an upgrade no invoice has charged yet, and a month to wait for with no change named; it lets one through at the upgraded price, in another currency, and once the upgrade is carried', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      /** `code:constraint` of the write, or 'accepted', in a transaction always rolled back. */
      const verdict = async (sql: string, parameters: unknown[]): Promise<string> => {
        const runner = harness.dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          await runner.query(sql, parameters);
          return 'accepted';
        } catch (error) {
          const refused = (error as Refusal).driverError ?? (error as Refusal);
          return `${refused.code}:${refused.constraint}`;
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      };
      /** An invoice written past the use-cases, at a version's own figures. */
      const invoiceAt = (version: string, start: string, end: string) =>
        verdict(
          `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
             currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
             period_start, period_end, status, provider, provider_reference, issued_at)
           SELECT $1::uuid, s.id, s.organization_id, v.id, v.currency, v.price_minor,
                  v.tax_treatment, 0, v.price_minor, $4::date, $5::date, 'issued',
                  (SELECT provider FROM subscription_invoices WHERE subscription_id = s.id LIMIT 1),
                  'raw-' || $1::text, now()
             FROM organization_subscriptions s, subscription_plan_versions v
            WHERE s.id = $2 AND v.id = $3`,
          [randomUUID(), subscription, version, start, end],
        );
      // The use-cases price every plan in the billing currency, so only a
      // version written past them can be in another.
      const foreign = randomUUID();
      await query(
        `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
           tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
           trial_days, terms, available_from, ends_at, created_by, created_at)
         SELECT $1, v.plan_id,
                (SELECT max(version) + 1 FROM subscription_plan_versions WHERE plan_id = v.plan_id),
                1, CASE WHEN v.currency = 'USD' THEN 'GHS' ELSE 'USD' END,
                v.tax_treatment, v.promoted_placements, v.analytics_depth, v.feed_access,
                v.staff_seats, v.trial_days, v.terms, v.available_from, NULL, v.created_by,
                v.created_at
           FROM subscription_plan_versions v WHERE v.id = $2`,
        [foreign, cheap.version.id],
      );

      // Before any upgrade, June may be at any version.
      expect(await invoiceAt(cheap.version.id, '2027-06-03', '2027-07-03')).toBe('accepted');
      at('2027-05-10T09:00:00.000Z');
      await upgrade(dear);
      expect(await invoiceAt(cheap.version.id, '2027-06-03', '2027-07-03')).toBe(
        '23514:subscription_invoices_upgrade_carried',
      );
      expect(await invoiceAt(dear.version.id, '2027-06-03', '2027-07-03')).toBe('accepted');
      // Amounts in two currencies do not compare: not judged.
      expect(await invoiceAt(foreign, '2027-06-03', '2027-07-03')).toBe('accepted');
      expect(
        await verdict(
          `UPDATE organization_subscriptions SET scheduled_from = '2027-07-03', version = version + 1
            WHERE id = $1`,
          [subscription],
        ),
      ).toBe('23514:organization_subscriptions_scheduled_from_names_a_change');

      // Carried by June, paid at the upgraded price: July may be cheaper.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      expect(await invoiceAt(cheap.version.id, '2027-07-03', '2027-08-03')).toBe('accepted');
    });

    it('the database lets a promotion’s month through at its plan’s standard version once the promotion has ended, and nothing else cheaper: not another plan’s standard version, not another promotion of the plan, not before it ends; and it compares no month granted in another currency', async () => {
      const standard = await publishPlan(harness, { priceMinor: 100_00 });
      const ended = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 150_00,
        endsAt: new Date('2027-05-31T00:00:00.000Z'),
      });
      const laterStandard = await publishPlan(harness, { priceMinor: 100_00 });
      const running = await publishPlan(harness, {
        planId: laterStandard.plan.id,
        priceMinor: 150_00,
        endsAt: new Date('2027-12-31T00:00:00.000Z'),
      });
      const second = await subscriberFor(1);
      const third = await subscriberFor(2);
      const onEnded = (await subscribedAndPaid(cheap)).subscription.id;
      const onRunning = (await subscribedAndPaid(cheap, second)).subscription.id;
      const inTwoCurrencies = (await subscribedAndPaid(cheap, third)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(ended);
      await upgrade(running, second);

      /** `code:constraint` of the first step refused, or 'accepted', in a transaction always rolled back. */
      const verdict = async (
        steps: ReadonlyArray<readonly [string, unknown[]]>,
      ): Promise<string> => {
        const runner = harness.dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          for (const [sql, parameters] of steps) await runner.query(sql, parameters);
          return 'accepted';
        } catch (error) {
          const refused = (error as Refusal).driverError ?? (error as Refusal);
          return `${refused.code}:${refused.constraint}`;
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      };
      /** June's invoice, written past the use-cases at a version's own figures. */
      const june = (subscription: string, version: string): readonly [string, unknown[]] => [
        `INSERT INTO subscription_invoices (id, subscription_id, organization_id, plan_version_id,
           currency, fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
           period_start, period_end, status, provider, provider_reference, issued_at)
         SELECT $1::uuid, s.id, s.organization_id, v.id, v.currency, v.price_minor,
                v.tax_treatment, 0, v.price_minor, '2027-06-03', '2027-07-03', 'issued',
                (SELECT provider FROM subscription_invoices WHERE subscription_id = s.id LIMIT 1),
                'raw-' || $1::text, now()
           FROM organization_subscriptions s, subscription_plan_versions v
          WHERE s.id = $2 AND v.id = $3`,
        [randomUUID(), subscription, version],
      ];
      /** Another version of `like`'s plan, written past the use-cases. */
      const versionOf = async (
        like: string,
        priceMinor: number,
        options: { readonly endsAt?: string; readonly foreign?: boolean } = {},
      ): Promise<string> => {
        const id = randomUUID();
        await query(
          `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
             tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
             trial_days, terms, available_from, ends_at, created_by, created_at)
           SELECT $1, v.plan_id,
                  (SELECT max(version) + 1 FROM subscription_plan_versions WHERE plan_id = v.plan_id),
                  $3, CASE WHEN $4::boolean
                           THEN CASE WHEN v.currency = 'USD' THEN 'GHS' ELSE 'USD' END
                           ELSE v.currency END,
                  v.tax_treatment, v.promoted_placements, v.analytics_depth, v.feed_access,
                  v.staff_seats, v.trial_days, v.terms, v.available_from, $5::timestamptz,
                  v.created_by, v.created_at
             FROM subscription_plan_versions v WHERE v.id = $2`,
          [id, like, priceMinor, options.foreign ?? false, options.endsAt ?? null],
        );
        return id;
      };
      const refused = '23514:subscription_invoices_upgrade_carried';

      // The promotion ended on 31 May, before June's first day: June at its
      // plan's standard version is let through, whatever that costs (ADS-026).
      expect(await verdict([june(onEnded, standard.version.id)])).toBe('accepted');
      // Nothing else cheaper is: another plan's standard version, or another
      // promotion of the same plan.
      expect(await verdict([june(onEnded, cheap.version.id)])).toBe(refused);
      const anotherPromotion = await versionOf(standard.version.id, 120_00, {
        endsAt: '2027-12-31T00:00:00.000Z',
      });
      expect(await verdict([june(onEnded, anotherPromotion)])).toBe(refused);
      // A promotion still running in June: its plan's standard version is a
      // downgrade like any other, and the promotion's own price is not.
      expect(await verdict([june(onRunning, laterStandard.version.id)])).toBe(refused);
      expect(await verdict([june(onRunning, running.version.id)])).toBe('accepted');
      // A month granted in one currency does not compare with a version
      // standing in another, whatever the amounts: nothing is judged.
      const foreignDear = await versionOf(cheap.version.id, 250_00, { foreign: true });
      const foreignCheap = await versionOf(cheap.version.id, 1_00, { foreign: true });
      expect(
        await verdict([
          [
            `UPDATE organization_subscriptions SET plan_version_id = $2, version = version + 1
              WHERE id = $1`,
            [inTwoCurrencies, foreignDear],
          ],
          june(inTwoCurrencies, foreignCheap),
        ]),
      ).toBe('accepted');
    });

    it('will not revert its migration while a downgrade waits for an upgrade to be carried, and says why', async () => {
      await subscribedAndPaid(cheap);
      expect(await revertRefusal(new SubscriptionUpgradesCarried1797530000000())).toBe('reverted');
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-05T09:00:00.000Z');
      await changeTo(cheap);
      expect(await revertRefusal(new SubscriptionUpgradesCarried1797530000000())).toContain(
        '1 downgrade(s) waiting for an upgrade to be carried',
      );
    });
  });

  /* ======================================= the immediate upgrade, once per organization */

  describe('the immediate upgrade belongs to the organization, once until it is paid for (ADR-0010, 2026-12-16; ADS-021, ADS-022, ADS-023, ADS-025)', () => {
    let middle: PlanVersionRecord;

    beforeEach(async () => {
      middle = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 120_00,
      });
    });

    /** Each invoice as [status, month, total, version], earliest first. */
    const billOf = async (subscriptionId: string) =>
      (await invoicesOf(subscriptionId)).map((i) => [
        i.status,
        i.start,
        i.total,
        i.plan_version_id,
      ]);
    const cancel = async (who: Subscriber = agency) =>
      changeSubscription(harness, await signedIn(who), who.organizationId, {
        cancelAtPeriodEnd: true,
      });
    /** The organization's immediate upgrades, in the order taken. */
    const immediateUpgradesOf = (who: Subscriber = agency) =>
      query<
        Array<{
          subscription_id: string;
          upgraded_to: string;
          taken_at: string;
          carried_by: string | null;
        }>
      >(
        `SELECT subscription_id, upgraded_to,
                to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS taken_at,
                carried_by_invoice_id AS carried_by
           FROM subscription_immediate_upgrades
          WHERE organization_id = $1 ORDER BY taken_at, id`,
        [who.organizationId],
      );
    const versionHeld = async (who: Subscriber = agency) => (await held(who)).planVersionId;
    const changesOf = (subscriptionId: string) =>
      query<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_events WHERE action = $1 AND target_id = $2
          ORDER BY occurred_at`,
        [AuditAction.SubscriptionChanged, subscriptionId],
      );
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('an honest customer never meets it: upgraded, the upgraded price paid, and upgraded again at once', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      expect(record.immediateUpgradeAvailable).toBe(true);

      at('2027-05-10T09:00:00.000Z');
      const first = await upgrade(middle);
      expect(first.plan.version.id).toBe(middle.version.id);
      expect(first).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        immediateUpgradeAvailable: false,
      });
      expect(first.entitlements).toMatchObject({ planVersionId: middle.version.id });

      // June, invoiced at the upgraded price and paid, carries it.
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      expect(june).toMatchObject({ total: '12000', plan_version_id: middle.version.id });
      expect((await read()).immediateUpgradeAvailable).toBe(false);
      await pay(june.id);
      expect((await read()).immediateUpgradeAvailable).toBe(true);

      at('2027-06-10T09:00:00.000Z');
      const second = await upgrade(dear);
      expect(second.plan.version.id).toBe(dear.version.id);
      expect(second).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        immediateUpgradeAvailable: false,
      });
      expect(second.entitlements).toMatchObject({ planVersionId: dear.version.id });
      expect(await immediateUpgradesOf()).toEqual([
        {
          subscription_id: subscription,
          upgraded_to: middle.version.id,
          taken_at: '2027-05-10T09:00:00.000Z',
          carried_by: june.id,
        },
        {
          subscription_id: subscription,
          upgraded_to: dear.version.id,
          taken_at: '2027-06-10T09:00:00.000Z',
          carried_by: null,
        },
      ]);
      // Recorded where each happened: the upgrade names its record, and the
      // payment the one it carried.
      const ids = await query<Array<{ id: string }>>(
        `SELECT id FROM subscription_immediate_upgrades ORDER BY taken_at`,
      );
      expect((await changesOf(subscription)).map((row) => row.metadata.immediateUpgradeId)).toEqual(
        ids.map((row) => row.id),
      );
      expect(
        await query(
          `SELECT metadata->>'immediateUpgradeCarried' AS carried FROM audit_events
            WHERE action = $1 AND target_id = $2`,
          [AuditAction.SubscriptionInvoicePaid, june.id],
        ),
      ).toEqual([{ carried: ids[0]!.id }]);
    });

    it('upgraded at once, cancelled and subscribed again: the next upgrade waits for its invoice, changes nothing held, and is in force with the month that invoice pays for', async () => {
      const first = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-04T09:00:00.000Z');
      expect((await upgrade(dear)).plan.version.id).toBe(dear.version.id);
      at('2027-05-05T09:00:00.000Z');
      await cancel();
      // The month runs out on the better plan and nothing more is charged:
      // the window the product owner accepted, once.
      at('2027-06-02T23:59:59.999Z');
      expect(await versionHeld()).toBe(dear.version.id);

      at('2027-06-03T09:00:00.000Z');
      const second = (await subscribedAndPaid(cheap)).subscription.id;
      expect(await stateOf(first)).toEqual({ state: 'ended', end_reason: 'cancelled' });
      expect(await billOf(first)).toEqual([['paid', '2027-05-03', '5000', cheap.version.id]]);
      // The flag is the organization's: subscribing again does not reset it.
      expect((await read()).immediateUpgradeAvailable).toBe(false);

      at('2027-06-04T09:00:00.000Z');
      const waiting = await upgrade(dear);
      expect(waiting.subscription.id).toBe(second);
      expect(waiting.plan.version.id).toBe(cheap.version.id);
      expect(waiting.nextPlan!.version.id).toBe(dear.version.id);
      expect(waiting).toMatchObject({
        coveredUntil: '2027-07-03',
        nextPlanFrom: '2027-07-03',
        openInvoiceId: null,
        immediateUpgradeAvailable: false,
      });
      expect(waiting.entitlements).toMatchObject({ planVersionId: cheap.version.id });
      expect(await upgradesOf(second)).toEqual([]);
      expect((await changesOf(second)).map((row) => row.metadata)).toEqual([
        {
          fromPlanVersionId: cheap.version.id,
          scheduledPlanVersionId: dear.version.id,
          scheduledFrom: null,
          upgradeWaitsForInvoice: true,
        },
      ]);

      // Its invoice is the next, at its price; until it is paid nothing changes.
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      expect(await billOf(second)).toEqual([
        ['paid', '2027-06-03', '5000', cheap.version.id],
        ['issued', '2027-07-03', '25000', dear.version.id],
      ]);
      expect(await versionHeld()).toBe(cheap.version.id);
      // Paid in advance: in force from the first day of the month it pays
      // for, not from the payment.
      await pay((await read()).openInvoiceId!);
      const paid = await read();
      expect(paid.plan.version.id).toBe(dear.version.id);
      expect(paid).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        coveredUntil: '2027-08-03',
        immediateUpgradeAvailable: true,
      });
      expect(paid.entitlements).toMatchObject({ planVersionId: cheap.version.id });
      at('2027-07-02T23:59:59.999Z');
      expect(await versionHeld()).toBe(cheap.version.id);
      at('2027-07-03T00:00:00.000Z');
      expect(await versionHeld()).toBe(dear.version.id);
      // Carried by the later subscription's invoice; the record stays with
      // the subscription that took it.
      expect(await immediateUpgradesOf()).toEqual([
        {
          subscription_id: first,
          upgraded_to: dear.version.id,
          taken_at: '2027-05-04T09:00:00.000Z',
          carried_by: (await invoicesOf(second))[1]!.id,
        },
      ]);
    });

    it('the loop the rule closes: upgraded at once, cancelled and subscribed again, month after month; the difference is held unpaid once, and only an invoice at the upgraded price clears the flag', async () => {
      // May: the window the product owner accepted, once.
      const may = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);
      expect(await versionHeld()).toBe(dear.version.id);
      at('2027-05-05T09:00:00.000Z');
      await cancel();
      /** Subscribed again, upgraded and cancelled: the loop, a month later. */
      const again = async (month: string) => {
        at(`${month}-03T09:00:00.000Z`);
        const subscription = (await subscribedAndPaid(cheap)).subscription.id;
        expect((await read()).immediateUpgradeAvailable).toBe(false);
        at(`${month}-04T09:00:00.000Z`);
        expect((await upgrade(dear)).plan.version.id).toBe(cheap.version.id);
        expect(await versionHeld()).toBe(cheap.version.id);
        at(`${month}-05T09:00:00.000Z`);
        await cancel();
        at(`${month}-20T09:00:00.000Z`);
        expect(await versionHeld()).toBe(cheap.version.id);
        return subscription;
      };
      const june = await again('2027-06');
      const july = await again('2027-07');
      // One immediate upgrade, ever, and still not carried.
      expect(await immediateUpgradesOf()).toEqual([
        {
          subscription_id: may,
          upgraded_to: dear.version.id,
          taken_at: '2027-05-04T09:00:00.000Z',
          carried_by: null,
        },
      ]);
      expect(await upgradesOf(june)).toEqual([]);
      expect(await upgradesOf(july)).toEqual([]);
      // Each month at the cheaper price, and the dearer plan held in May alone.
      expect(await billOf(june)).toEqual([['paid', '2027-06-03', '5000', cheap.version.id]]);
      expect(await billOf(july)).toEqual([['paid', '2027-07-03', '5000', cheap.version.id]]);

      // August: subscribed again, and the upgrade's invoice paid. It is in
      // force with its month, and the flag is clear.
      at('2027-08-03T09:00:00.000Z');
      const august = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-08-04T09:00:00.000Z');
      await upgrade(dear);
      at('2027-08-27T09:00:00.000Z');
      await runJob();
      await pay((await read()).openInvoiceId!);
      expect((await read()).immediateUpgradeAvailable).toBe(true);
      at('2027-09-03T00:00:00.000Z');
      expect(await versionHeld()).toBe(dear.version.id);
      expect((await immediateUpgradesOf()).map((row) => row.carried_by)).toEqual([
        (await invoicesOf(august))[1]!.id,
      ]);
    });

    it('a fresh trial, on another plan, does not reset it either: the upgrade waits for the first invoice, at the trial’s end, and the trial runs out on its own version', async () => {
      const trialPlan = await publishPlan(harness, {
        entitlements: LITTLE,
        priceMinor: 50_00,
        trialDays: 14,
      });
      await subscribedAndPaid(cheap);
      at('2027-05-04T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-05T09:00:00.000Z');
      await cancel();

      at('2027-06-03T09:00:00.000Z');
      const trial = await subscribed(trialPlan);
      expect(trial).toMatchObject({
        standing: SubscriptionStanding.Trial,
        immediateUpgradeAvailable: false,
      });
      at('2027-06-04T09:00:00.000Z');
      const waiting = await upgrade(dear);
      expect(waiting.plan.version.id).toBe(trialPlan.version.id);
      expect(waiting.nextPlan!.version.id).toBe(dear.version.id);
      expect(waiting).toMatchObject({ coveredUntil: '2027-06-17', nextPlanFrom: '2027-06-17' });
      expect(waiting.entitlements).toMatchObject({
        standing: SubscriptionStanding.Trial,
        planVersionId: trialPlan.version.id,
      });
      expect(await upgradesOf(trial.subscription.id)).toEqual([]);
      // The first invoice, seven days before the trial ends, is at its price.
      at('2027-06-10T09:00:00.000Z');
      await runJob();
      expect(await billOf(trial.subscription.id)).toEqual([
        ['issued', '2027-06-17', '25000', dear.version.id],
      ]);
      expect(await versionHeld()).toBe(trialPlan.version.id);
    });

    it('two upgrades before an invoice: the first is in force at once, and the second waits for the next invoice, which carries the first; an honest customer who upgrades twice in a month meets the rule', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-20T09:00:00.000Z');
      const second = await upgrade(dear);
      expect(second.plan.version.id).toBe(middle.version.id);
      expect(second.nextPlan!.version.id).toBe(dear.version.id);
      expect(second).toMatchObject({
        nextPlanFrom: '2027-06-03',
        immediateUpgradeAvailable: false,
      });
      expect(second.entitlements).toMatchObject({ planVersionId: middle.version.id });
      expect(await upgradesOf(subscription)).toEqual([
        {
          period: '[2027-05-03,2027-06-03)',
          upgraded_to: middle.version.id,
          effective_at: '2027-05-10T09:00:00.000Z',
        },
      ]);

      at('2027-05-27T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
      await pay((await invoicesOf(subscription))[1]!.id);
      const paid = await read();
      expect(paid.plan.version.id).toBe(dear.version.id);
      expect(paid).toMatchObject({
        nextPlan: null,
        coveredUntil: '2027-07-03',
        immediateUpgradeAvailable: true,
      });
      const versionAt = async (instant: string) =>
        (await held(agency, new Date(instant))).planVersionId;
      expect(await versionAt('2027-05-20T09:00:00.000Z')).toBe(middle.version.id);
      expect(await versionAt('2027-06-02T23:59:59.999Z')).toBe(middle.version.id);
      expect(await versionAt('2027-06-03T00:00:00.000Z')).toBe(dear.version.id);
      expect((await immediateUpgradesOf()).map((row) => [row.upgraded_to, row.carried_by])).toEqual(
        [[middle.version.id, (await invoicesOf(subscription))[1]!.id]],
      );
    });

    it('once the invoice that carries the first upgrade is paid, an upgrade over a change back still waiting for its month is in force at once and clears it, month and all; the next invoice is at its price', async () => {
      // The carry rule's "an upgrade while a change back waits" proved this
      // until 2026-12-16. Its upgrade now waits, because the flag is set
      // until June is paid. Paid, June carries the first upgrade and clears
      // the flag, while the change back still waits for July, as the carry
      // rule has it: an upgrade then is in force at once, as before.
      const subscription = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-11T09:00:00.000Z');
      expect((await upgrade(cheap)).nextPlanFrom).toBe('2027-07-03');
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscription))[1]!.id);
      const waiting = await read();
      expect(waiting.nextPlan!.version.id).toBe(cheap.version.id);
      expect(waiting).toMatchObject({
        nextPlanFrom: '2027-07-03',
        immediateUpgradeAvailable: true,
      });

      at('2027-06-10T09:00:00.000Z');
      const upgraded = await upgrade(dear);
      expect(upgraded.plan.version.id).toBe(dear.version.id);
      expect(upgraded).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        immediateUpgradeAvailable: false,
      });
      expect(upgraded.entitlements).toMatchObject({ planVersionId: dear.version.id });
      expect(
        await query(
          `SELECT scheduled_plan_version_id AS scheduled, scheduled_from
             FROM organization_subscriptions WHERE id = $1`,
          [subscription],
        ),
      ).toEqual([{ scheduled: null, scheduled_from: null }]);
      expect(
        (await immediateUpgradesOf()).map((row) => [row.upgraded_to, row.carried_by !== null]),
      ).toEqual([
        [middle.version.id, true],
        [dear.version.id, false],
      ]);

      at('2027-06-26T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '12000', middle.version.id],
        ['issued', '2027-07-03', '25000', dear.version.id],
      ]);
    });

    it('a waiting upgrade withdrawn, by null or by naming the version in force: its invoice is replaced at the price in force, and the flag stays until an invoice at the first upgrade’s price is paid', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-20T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-27T09:00:00.000Z');
      await runJob();

      at('2027-05-28T09:00:00.000Z');
      const cleared = await changeSubscription(harness, await signedIn(), agency.organizationId, {
        nextPlanVersionId: null,
      });
      expect(cleared.plan.version.id).toBe(middle.version.id);
      expect(cleared).toMatchObject({
        nextPlan: null,
        nextPlanFrom: null,
        immediateUpgradeAvailable: false,
      });
      // Asked for again, it waits again; withdrawn by naming the version in force.
      at('2027-05-29T09:00:00.000Z');
      expect((await upgrade(dear)).nextPlan!.version.id).toBe(dear.version.id);
      at('2027-05-30T09:00:00.000Z');
      expect(await upgrade(middle)).toMatchObject({ nextPlan: null, nextPlanFrom: null });
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['void', '2027-06-03', '25000', dear.version.id],
        ['void', '2027-06-03', '12000', middle.version.id],
        ['void', '2027-06-03', '25000', dear.version.id],
        ['issued', '2027-06-03', '12000', middle.version.id],
      ]);
      await pay((await read()).openInvoiceId!);
      expect((await read()).immediateUpgradeAvailable).toBe(true);
      at('2027-06-10T09:00:00.000Z');
      expect((await upgrade(dear)).plan.version.id).toBe(dear.version.id);
    });

    it('a waiting upgrade’s month paid late: through its dunning the subscription holds its own version, never the waiting one, and the upgrade is in force from the payment; the month is at the dearer price, as invoiced', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-20T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;

      at('2027-06-03T09:00:00.000Z');
      await runJob();
      const dunning = await read();
      expect(dunning).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        immediateUpgradeAvailable: false,
      });
      expect(dunning.plan.version.id).toBe(middle.version.id);
      expect(dunning.nextPlan!.version.id).toBe(dear.version.id);
      expect(dunning.entitlements).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: middle.version.id,
      });
      at('2027-06-06T09:00:00.000Z');
      await runJob();
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: middle.version.id,
      });

      await pay(june.id);
      const paid = await read();
      expect(paid.plan.version.id).toBe(dear.version.id);
      expect(paid).toMatchObject({
        standing: SubscriptionStanding.Paid,
        nextPlan: null,
        dunning: null,
        coveredUntil: '2027-07-03',
        immediateUpgradeAvailable: true,
      });
      expect(paid.entitlements).toMatchObject({
        standing: SubscriptionStanding.Paid,
        planVersionId: dear.version.id,
      });
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '25000', dear.version.id],
      ]);
    });

    it('a change to a version as dear, waiting for an unpaid month, is held through that month’s dunning, as before: only a dearer one waits for the payment', async () => {
      // `pmtp_organization_entitlements` leaves out a waiting version dearer
      // than the subscription's own. One as dear is no upgrade: it is a
      // change from the next month, as it always was, and its month's
      // dunning holds it, as before 2026-12-16.
      const twin = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 120_00 });
      const subscription = (await subscribedAndPaid(middle)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      const changed = await upgrade(twin);
      expect(changed.plan.version.id).toBe(middle.version.id);
      expect(changed.nextPlan!.version.id).toBe(twin.version.id);
      expect(changed).toMatchObject({
        nextPlanFrom: '2027-06-03',
        immediateUpgradeAvailable: true,
      });
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      expect(await billOf(subscription)).toEqual([
        ['paid', '2027-05-03', '12000', middle.version.id],
        ['issued', '2027-06-03', '12000', twin.version.id],
      ]);

      at('2027-06-03T09:00:00.000Z');
      await runJob();
      expect(await held()).toMatchObject({
        standing: SubscriptionStanding.Dunning,
        planVersionId: twin.version.id,
      });
      expect(await immediateUpgradesOf()).toEqual([]);
    });

    it('a waiting upgrade never paid for: the subscription lapses on its own version, and the flag stays set for the next subscription', async () => {
      const record = await subscribedAndPaid(cheap);
      const subscription = record.subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-20T09:00:00.000Z');
      await upgrade(dear);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      for (const day of ['2027-06-03', '2027-06-06', '2027-06-10']) {
        at(`${day}T09:00:00.000Z`);
        await runJob();
        expect(await held()).toMatchObject({
          standing: SubscriptionStanding.Dunning,
          planVersionId: middle.version.id,
        });
      }
      at('2027-06-17T09:00:00.000Z');
      await runJob();
      expect(await stateOf(subscription)).toMatchObject({ state: 'lapsed' });
      expect(await held()).toMatchObject({ source: 'baseline', planVersionId: null });
      expect((await read()).immediateUpgradeAvailable).toBe(false);

      at('2027-06-20T09:00:00.000Z');
      const next = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-06-21T09:00:00.000Z');
      expect((await upgrade(dear)).plan.version.id).toBe(cheap.version.id);
      expect(await upgradesOf(next)).toEqual([]);
      expect((await immediateUpgradesOf()).map((row) => [row.upgraded_to, row.carried_by])).toEqual(
        [[middle.version.id, null]],
      );
    });

    it('two upgrades asked for at once, in rounds: whichever is first is in force at once, the other waits, and the organization records one immediate upgrade', async () => {
      const rounds: Subscriber[] = [];
      for (const n of [1, 2, 3, 4, 5, 6]) {
        const who = await subscriberFor(n);
        rounds.push(who);
        await subscribedAndPaid(cheap, who);
      }
      at('2027-05-10T09:00:00.000Z');
      const tally = { middleFirst: 0, dearFirst: 0 };
      for (const [round, who] of rounds.entries()) {
        const signedInNow = await signedIn(who);
        const ask = async (plan: PlanVersionRecord, delayed: boolean) => {
          if (delayed) await pause(40);
          return changeSubscription(harness, signedInNow, who.organizationId, {
            nextPlanVersionId: plan.version.id,
          });
        };
        await Promise.all([ask(middle, round % 2 === 0), ask(dear, round % 2 === 1)]);
        const now = await read(who);
        const taken = await immediateUpgradesOf(who);
        expect(taken).toHaveLength(1);
        expect(taken[0]).toMatchObject({ upgraded_to: now.plan.version.id, carried_by: null });
        expect(now.immediateUpgradeAvailable).toBe(false);
        expect(now.entitlements.planVersionId).toBe(now.plan.version.id);
        if (now.plan.version.id === middle.version.id) {
          tally.middleFirst += 1;
          // The dearer one waits for the next invoice.
          expect(now.nextPlan!.version.id).toBe(dear.version.id);
          expect(now.nextPlanFrom).toBe('2027-06-03');
        } else {
          tally.dearFirst += 1;
          expect(now.plan.version.id).toBe(dear.version.id);
          // The other is cheaper than an upgrade not yet carried: it waits
          // for the month after the next invoice (the carry rule).
          expect(now.nextPlan!.version.id).toBe(middle.version.id);
          expect(now.nextPlanFrom).toBe('2027-07-03');
        }
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `two upgrades at once, 6 rounds: middle first ${tally.middleFirst}, dear first ${tally.dearFirst}`,
      );
    });

    it('an upgrade and the payment that would carry the flag, forced in both orders on the subscription’s row: paid first, the upgrade is in force at once; asked first, it waits, its invoice is reissued at its price, and the payment for the void one goes to finance', async () => {
      const other = await subscriberFor(1);
      /**
       * Holds a lock while `first`, then `second`, are seen waiting, then lets
       * them go: `first` commits before `second` reads anything it wrote.
       */
      const inOrder = async (
        subscription: string,
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
      ) => {
        const holder = await connection();
        try {
          await holder.query('BEGIN');
          await holder.query(`SELECT 1 FROM organization_subscriptions WHERE id = $1 FOR UPDATE`, [
            subscription,
          ]);
          const one = first();
          one.catch(() => undefined);
          await waitUntilWaiting(1);
          const two = second();
          two.catch(() => undefined);
          await waitUntilWaiting(2);
          await holder.query('COMMIT');
          await Promise.all([one, two]);
        } finally {
          await holder.end();
        }
      };
      const paymentFirst = (await subscribedAndPaid(cheap)).subscription.id;
      const upgradeFirst = (await subscribedAndPaid(cheap, other)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      await upgrade(middle, other);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      at('2027-05-30T09:00:00.000Z');

      // The payment first: it waits on the subscription's row, and the
      // upgrade queues behind it, holding its organization's.
      const june = (await invoicesOf(paymentFirst))[1]!;
      const signedInNow = await signedIn();
      await inOrder(
        paymentFirst,
        () => pay(june.id),
        () =>
          changeSubscription(harness, signedInNow, agency.organizationId, {
            nextPlanVersionId: dear.version.id,
          }),
      );
      const paidFirst = await read();
      expect(paidFirst.plan.version.id).toBe(dear.version.id);
      expect(paidFirst).toMatchObject({
        nextPlan: null,
        coveredUntil: '2027-07-03',
        immediateUpgradeAvailable: false,
      });
      expect(paidFirst.entitlements).toMatchObject({ planVersionId: dear.version.id });
      expect((await immediateUpgradesOf()).map((row) => [row.upgraded_to, row.carried_by])).toEqual(
        [
          [middle.version.id, june.id],
          [dear.version.id, null],
        ],
      );
      expect(await billOf(paymentFirst)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['paid', '2027-06-03', '12000', middle.version.id],
      ]);

      // The upgrade first: it waits on the subscription's row, holding its
      // organization's, and the payment queues behind it.
      const otherJune = (await invoicesOf(upgradeFirst))[1]!;
      const otherSignedIn = await signedIn(other);
      let outcome: string | undefined;
      await inOrder(
        upgradeFirst,
        () =>
          changeSubscription(harness, otherSignedIn, other.organizationId, {
            nextPlanVersionId: dear.version.id,
          }),
        async () => {
          outcome = (await pay(otherJune.id)).outcome;
        },
      );
      expect(outcome).toBe('reconciliation');
      const askedFirst = await read(other);
      expect(askedFirst.plan.version.id).toBe(middle.version.id);
      expect(askedFirst.nextPlan!.version.id).toBe(dear.version.id);
      expect(askedFirst).toMatchObject({
        nextPlanFrom: '2027-06-03',
        immediateUpgradeAvailable: false,
      });
      expect(askedFirst.entitlements).toMatchObject({ planVersionId: middle.version.id });
      expect(await billOf(upgradeFirst)).toEqual([
        ['paid', '2027-05-03', '5000', cheap.version.id],
        ['void', '2027-06-03', '12000', middle.version.id],
        ['issued', '2027-06-03', '25000', dear.version.id],
      ]);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM fee_reconciliation_items
            WHERE subscription_invoice_id = $1 AND outcome = 'invoice_void'`,
          [otherJune.id],
        ),
      ).toBe(1);
      expect((await immediateUpgradesOf(other)).map((row) => row.carried_by)).toEqual([null]);
      // Its reissued invoice paid, the upgrade is in force with June, and
      // the flag is clear.
      await pay((await read(other)).openInvoiceId!);
      expect(await read(other)).toMatchObject({ immediateUpgradeAvailable: true });
      at('2027-06-03T00:00:00.000Z');
      expect(await versionHeld(other)).toBe(dear.version.id);
    });

    it('an upgrade to a promotion that ends before the next month is carried by that month at its plan’s standard version, whatever it costs (ADS-026); and only that: not another plan’s promotion, not one still running, not a month billed at another promotion', async () => {
      const second = await subscriberFor(1);
      const standard = await publishPlan(harness, { priceMinor: 100_00 });
      const ended = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 150_00,
        endsAt: new Date('2027-05-31T00:00:00.000Z'),
      });
      const running = await publishPlan(harness, {
        planId: standard.plan.id,
        priceMinor: 120_00,
        endsAt: new Date('2027-12-31T00:00:00.000Z'),
      });
      const otherPlan = await publishPlan(harness, { priceMinor: 100_00 });
      const otherPromotion = await publishPlan(harness, {
        planId: otherPlan.plan.id,
        priceMinor: 150_00,
        endsAt: new Date('2027-05-31T00:00:00.000Z'),
      });
      const subscription = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(ended);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      expect(june).toMatchObject({ total: '10000', plan_version_id: standard.version.id });
      await pay(june.id);
      expect((await read()).immediateUpgradeAvailable).toBe(true);
      expect((await immediateUpgradesOf()).map((row) => row.carried_by)).toEqual([june.id]);

      // The same rule, asked of the database directly: it is the one the
      // payment and the guard both read.
      at('2027-06-03T09:00:00.000Z');
      const onPromotion = (await subscribedAndPaid(running, second)).openInvoiceId!;
      const carries = async (
        who: Subscriber,
        upgradedTo: string,
        invoiceId: string,
      ): Promise<boolean> =>
        (
          await query<Array<{ carries: boolean }>>(
            `SELECT pmtp_subscription_upgrade_carried_by($1, $2, '2027-05-10T09:00:00Z', $3) AS carries`,
            [who.organizationId, upgradedTo, invoiceId],
          )
        )[0]!.carries;
      expect(await carries(agency, ended.version.id, june.id)).toBe(true);
      // Not a promotion of another plan, however it ended.
      expect(await carries(agency, otherPromotion.version.id, june.id)).toBe(false);
      // Not a promotion still running when the month begins.
      expect(await carries(agency, running.version.id, june.id)).toBe(false);
      // Not a month billed at another promotion of the plan, cheaper.
      expect(await carries(second, ended.version.id, onPromotion)).toBe(false);
    });

    it('the database holds one immediate upgrade not carried per organization, born uncarried on a subscription of its own organization, carried once by an invoice of its organization paid since at its price, and otherwise never changed or deleted', async () => {
      const other = await subscriberFor(1);
      const agencySubscription = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      at('2027-05-11T09:00:00.000Z');
      const otherRecord = await subscribedAndPaid(dear, other);
      const otherSubscription = otherRecord.subscription.id;
      const otherPaid = otherRecord.openInvoiceId!;
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const [may, june] = await invoicesOf(agencySubscription);
      const [taken] = await query<Array<{ id: string }>>(
        `SELECT id FROM subscription_immediate_upgrades WHERE organization_id = $1`,
        [agency.organizationId],
      );
      const priciest = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 900_00 });
      // The use-cases price every plan in the billing currency, so only a
      // version written past them can be in another.
      const foreign = randomUUID();
      await query(
        `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
           tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
           trial_days, terms, available_from, ends_at, created_by, created_at)
         SELECT $1, v.plan_id,
                (SELECT max(version) + 1 FROM subscription_plan_versions WHERE plan_id = v.plan_id),
                1, CASE WHEN v.currency = 'USD' THEN 'GHS' ELSE 'USD' END,
                v.tax_treatment, v.promoted_placements, v.analytics_depth, v.feed_access,
                v.staff_seats, v.trial_days, v.terms, v.available_from, NULL, v.created_by,
                v.created_at
           FROM subscription_plan_versions v WHERE v.id = $2`,
        [foreign, cheap.version.id],
      );

      /** `code:constraint` of the first step refused, or 'accepted', in a transaction always rolled back. */
      const verdict = async (
        ...steps: ReadonlyArray<readonly [string, unknown[]]>
      ): Promise<string> => {
        const runner = harness.dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          for (const [sql, parameters] of steps) await runner.query(sql, parameters);
          return 'accepted';
        } catch (error) {
          const refused = (error as Refusal).driverError ?? (error as Refusal);
          return `${refused.code}:${refused.constraint}`;
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      };
      /** An immediate upgrade written past the use-cases. */
      const takenRow = (
        id: string,
        input: {
          organization: string;
          subscription: string;
          to: string;
          at: string;
          carriedBy?: string;
        },
      ): readonly [string, unknown[]] => [
        `INSERT INTO subscription_immediate_upgrades (id, organization_id, subscription_id,
           upgraded_to, taken_at, taken_by, carried_by_invoice_id, carried_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::uuid, CASE WHEN $7::uuid IS NULL THEN NULL ELSE now() END)`,
        [
          id,
          input.organization,
          input.subscription,
          input.to,
          input.at,
          agency.administrator.userId,
          input.carriedBy ?? null,
        ],
      ];
      const carry = (id: string, invoice: string): readonly [string, unknown[]] => [
        `UPDATE subscription_immediate_upgrades SET carried_by_invoice_id = $2, carried_at = now()
          WHERE id = $1`,
        [id, invoice],
      ];
      const atPrice = '23514:subscription_immediate_upgrades_carried_at_its_price';
      const fresh = randomUUID();
      const onOther = (to: string, takenAt: string) =>
        takenRow(fresh, {
          organization: other.organizationId,
          subscription: otherSubscription,
          to,
          at: takenAt,
        });

      // One not carried per organization.
      expect(
        await verdict(
          takenRow(randomUUID(), {
            organization: agency.organizationId,
            subscription: agencySubscription,
            to: dear.version.id,
            at: '2027-05-12T09:00:00Z',
          }),
        ),
      ).toBe('23505:subscription_immediate_upgrades_one_uncarried');
      // Born uncarried, on a subscription of its own organization.
      expect(
        await verdict(
          takenRow(randomUUID(), {
            organization: other.organizationId,
            subscription: otherSubscription,
            to: middle.version.id,
            at: '2027-05-10T09:00:00Z',
            carriedBy: otherPaid,
          }),
        ),
      ).toBe('23514:subscription_immediate_upgrades_taken');
      expect(
        await verdict(
          takenRow(randomUUID(), {
            organization: other.organizationId,
            subscription: agencySubscription,
            to: middle.version.id,
            at: '2027-05-10T09:00:00Z',
          }),
        ),
      ).toBe('23514:subscription_immediate_upgrades_taken');
      // Never deleted, and nothing about it changes but its carrying.
      expect(
        await verdict([`DELETE FROM subscription_immediate_upgrades WHERE id = $1`, [taken!.id]]),
      ).toBe('23514:subscription_immediate_upgrades_immutable');
      for (const change of [
        `taken_at = taken_at - interval '1 day'`,
        `upgraded_to = '${dear.version.id}'`,
        `taken_by = taken_by`,
      ]) {
        expect(
          await verdict([
            `UPDATE subscription_immediate_upgrades SET ${change} WHERE id = $1`,
            [taken!.id],
          ]),
          change,
        ).toBe('23514:subscription_immediate_upgrades_immutable');
      }
      // Carried only by an invoice of its organization, paid since the
      // upgrade, not charged back, at its price or dearer in its currency.
      expect(await verdict(carry(taken!.id, june!.id))).toBe(atPrice); // not paid
      expect(await verdict(carry(taken!.id, may!.id))).toBe(atPrice); // paid before, and cheaper
      expect(await verdict(carry(taken!.id, otherPaid))).toBe(atPrice); // another organization's
      // On the other organization, whose month was paid on 11 May at the
      // dear version: dearer than that, or taken after it was paid, it is
      // not carried; in another currency, nothing is compared, so it is not
      // carried either.
      expect(
        await verdict(
          onOther(priciest.version.id, '2027-05-10T09:00:00Z'),
          carry(fresh, otherPaid),
        ),
      ).toBe(atPrice);
      expect(
        await verdict(onOther(dear.version.id, '2027-05-12T09:00:00Z'), carry(fresh, otherPaid)),
      ).toBe(atPrice);
      expect(await verdict(onOther(foreign, '2027-05-10T09:00:00Z'), carry(fresh, otherPaid))).toBe(
        atPrice,
      );
      // At its price, paid since: carried; but only whole.
      expect(
        await verdict(onOther(dear.version.id, '2027-05-10T09:00:00Z'), carry(fresh, otherPaid)),
      ).toBe('accepted');
      expect(
        await verdict(onOther(middle.version.id, '2027-05-10T09:00:00Z'), carry(fresh, otherPaid)),
      ).toBe('accepted');
      expect(
        await verdict(onOther(dear.version.id, '2027-05-10T09:00:00Z'), [
          `UPDATE subscription_immediate_upgrades SET carried_by_invoice_id = $2 WHERE id = $1`,
          [fresh, otherPaid],
        ]),
      ).toBe('23514:subscription_immediate_upgrades_carried_whole');
      // A carry changes nothing else about the record: not the version it
      // names, nor when it was taken, though the invoice would carry either.
      for (const [change, value] of [
        ['upgraded_to', middle.version.id],
        ['taken_at', '2027-05-09T09:00:00Z'],
      ] as const) {
        expect(
          await verdict(onOther(dear.version.id, '2027-05-10T09:00:00Z'), [
            `UPDATE subscription_immediate_upgrades
                SET carried_by_invoice_id = $2, carried_at = now(), ${change} = $3
              WHERE id = $1`,
            [fresh, otherPaid, value],
          ]),
          change,
        ).toBe('23514:subscription_immediate_upgrades_immutable');
      }

      // June paid at the upgraded price carries it, once.
      await pay(june!.id);
      expect((await immediateUpgradesOf()).map((row) => row.carried_by)).toEqual([june!.id]);
      expect(await verdict(carry(taken!.id, june!.id))).toBe(
        '23514:subscription_immediate_upgrades_immutable',
      );
      expect(
        await verdict([
          `UPDATE subscription_immediate_upgrades SET carried_by_invoice_id = NULL, carried_at = NULL
            WHERE id = $1`,
          [taken!.id],
        ]),
      ).toBe('23514:subscription_immediate_upgrades_immutable');
      // Charged back, June carries nothing it had not carried already: not
      // even the upgrade its chargeback gave back, beside it, as the flag
      // again (2026-12-18). Another taken now would be a second flag.
      await lose(june!.id);
      const rows = () =>
        query<Array<{ id: string; carried_by: string | null; reinstates: string | null }>>(
          `SELECT id, carried_by_invoice_id AS carried_by, reinstates_id AS reinstates
             FROM subscription_immediate_upgrades WHERE organization_id = $1
            ORDER BY reinstated_at NULLS FIRST`,
          [agency.organizationId],
        );
      const [carriedByJune, givenBack] = await rows();
      expect(carriedByJune).toEqual({ id: taken!.id, carried_by: june!.id, reinstates: null });
      expect(givenBack).toEqual({
        id: expect.any(String),
        carried_by: null,
        reinstates: taken!.id,
      });
      expect(await verdict(carry(givenBack!.id, june!.id))).toBe(atPrice);
      expect(
        await verdict(
          takenRow(fresh, {
            organization: agency.organizationId,
            subscription: agencySubscription,
            to: middle.version.id,
            at: '2027-05-10T09:00:00Z',
          }),
        ),
      ).toBe('23505:subscription_immediate_upgrades_one_uncarried');
      expect(await rows()).toEqual([carriedByJune, givenBack]);
    });

    it('the database refuses at commit a live subscription standing at an upgrade no invoice has carried unless that is its organization’s one immediate upgrade, naming it and that version; and will not revert its migration while one is recorded', async () => {
      expect(await revertRefusal(new SubscriptionImmediateUpgrades1797540000000())).toBe(
        'reverted',
      );
      const earlier = (await subscribedAndPaid(cheap)).subscription.id;
      at('2027-05-05T09:00:00.000Z');
      await cancel();
      at('2027-06-03T09:00:00.000Z');
      const subscription = (await subscribedAndPaid(cheap)).subscription.id;
      /** Moves the subscription to the dear version past the use-cases, with `alongside`, and commits. */
      const moved = (alongside?: { readonly to: string; readonly on: string }) =>
        refusal(
          harness.dataSource.transaction(async (manager) => {
            await manager.query(
              `UPDATE organization_subscriptions SET plan_version_id = $2, version = version + 1
                WHERE id = $1`,
              [subscription, dear.version.id],
            );
            if (alongside) {
              await manager.query(
                `INSERT INTO subscription_immediate_upgrades
                   (id, organization_id, subscription_id, upgraded_to, taken_at, taken_by)
                 VALUES (gen_random_uuid(), $1, $2, $3, now(), $4)`,
                [agency.organizationId, alongside.on, alongside.to, agency.administrator.userId],
              );
            }
          }),
        );
      const refused = '23514:organization_subscriptions_upgrade_recorded';
      expect(await moved()).toBe(refused);
      expect(await moved({ to: middle.version.id, on: subscription })).toBe(refused);
      expect(await moved({ to: dear.version.id, on: earlier })).toBe(refused);
      expect(await immediateUpgradesOf()).toEqual([]);

      // A record already carried is not the one: upgraded at once and carried
      // by July, then changed back from August, the subscription stands at
      // the cheaper version again, and moving it up past the use-cases is
      // refused although a record names it and that version.
      at('2027-06-04T09:00:00.000Z');
      await upgrade(dear);
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      await pay((await read()).openInvoiceId!);
      at('2027-06-27T09:00:00.000Z');
      expect((await upgrade(cheap)).nextPlanFrom).toBe('2027-08-03');
      at('2027-07-27T09:00:00.000Z');
      await runJob();
      await pay((await read()).openInvoiceId!);
      expect((await read()).plan.version.id).toBe(cheap.version.id);
      expect(await immediateUpgradesOf()).toEqual([
        expect.objectContaining({ subscription_id: subscription, upgraded_to: dear.version.id }),
      ]);
      expect((await immediateUpgradesOf())[0]!.carried_by).not.toBeNull();
      expect(await moved()).toBe(refused);

      // Its organization's one immediate upgrade, naming it and the version.
      expect(await moved({ to: dear.version.id, on: subscription })).toBe('accepted');
      expect((await read()).immediateUpgradeAvailable).toBe(false);
      expect(await revertRefusal(new SubscriptionImmediateUpgrades1797540000000())).toMatch(
        /^Cannot revert SubscriptionImmediateUpgrades1797540000000 while it holds records the earlier schema cannot: 2 immediate upgrade\(s\)/,
      );

      // Amounts in two currencies are not compared: moved past the use-cases
      // to a version in another currency, dearer by amount than the month
      // last granted, the subscription needs no record of its own, and the
      // one that names the dear version does not stand in for it.
      const foreign = randomUUID();
      await query(
        `INSERT INTO subscription_plan_versions (id, plan_id, version, price_minor, currency,
           tax_treatment, promoted_placements, analytics_depth, feed_access, staff_seats,
           trial_days, terms, available_from, ends_at, created_by, created_at)
         SELECT $1, v.plan_id,
                (SELECT max(version) + 1 FROM subscription_plan_versions WHERE plan_id = v.plan_id),
                90000, CASE WHEN v.currency = 'USD' THEN 'GHS' ELSE 'USD' END,
                v.tax_treatment, v.promoted_placements, v.analytics_depth, v.feed_access,
                v.staff_seats, v.trial_days, v.terms, v.available_from, NULL, v.created_by,
                v.created_at
           FROM subscription_plan_versions v WHERE v.id = $2`,
        [foreign, cheap.version.id],
      );
      expect(
        await refusal(
          harness.dataSource.transaction((manager) =>
            manager.query(
              `UPDATE organization_subscriptions SET plan_version_id = $2, version = version + 1
                WHERE id = $1`,
              [subscription, foreign],
            ),
          ),
        ),
      ).toBe('accepted');
    });
  });

  /* ============================== a chargeback gives back the courtesy it bought */

  describe('a chargeback gives back the courtesy its payment bought (the product owner, 2026-12-18; FEE-019, ADS-021, ADS-023, ADS-025)', () => {
    let middle: PlanVersionRecord;

    beforeEach(async () => {
      middle = await publishPlan(harness, {
        entitlements: { ...LITTLE, feedAccess: true },
        priceMinor: 120_00,
      });
    });

    interface FlagRow {
      readonly id: string;
      readonly subscription_id: string;
      readonly upgraded_to: string;
      readonly taken_at: string;
      readonly taken_by: string;
      readonly carried_by: string | null;
      readonly reinstates: string | null;
      /** The invoice whose chargeback recorded this row again. */
      readonly charged_back: string | null;
      readonly reinstated_at: string | null;
    }
    /** The organization's immediate upgrades: those taken, then those recorded again. */
    const flagRowsOf = (who: Subscriber = agency) =>
      query<FlagRow[]>(
        `SELECT u.id, u.subscription_id, u.upgraded_to,
                to_char(u.taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS taken_at,
                u.taken_by, u.carried_by_invoice_id AS carried_by, u.reinstates_id AS reinstates,
                c.invoice_id AS charged_back,
                to_char(u.reinstated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS reinstated_at
           FROM subscription_immediate_upgrades u
           LEFT JOIN subscription_chargebacks c ON c.id = u.reinstated_by_chargeback_id
          WHERE u.organization_id = $1
          ORDER BY u.reinstated_at NULLS FIRST, u.taken_at, u.id`,
        [who.organizationId],
      );
    const available = async (who: Subscriber = agency) =>
      (await read(who)).immediateUpgradeAvailable;
    const cancel = async (who: Subscriber = agency) =>
      changeSubscription(harness, await signedIn(who), who.organizationId, {
        cancelAtPeriodEnd: true,
      });
    const recordedAgainIn = async (invoiceId: string) =>
      (
        await query<Array<{ again: string | null }>>(
          `SELECT metadata->>'immediateUpgradeRecordedAgain' AS again FROM audit_events
            WHERE action = $1 AND target_id = $2`,
          [AuditAction.SubscriptionInvoiceChargedBack, invoiceId],
        )
      )[0]!.again;

    /**
     * Subscribed at the cheap plan on 3 May and upgraded at once on 10 May;
     * June, invoiced at the upgraded price and paid on 27 May, carried the
     * upgrade, so the flag is clear.
     */
    const carried = async (who: Subscriber = agency) => {
      const subscription = (await subscribedAndPaid(cheap, who)).subscription.id;
      at('2027-05-10T09:00:00.000Z');
      expect((await upgrade(middle, who)).plan.version.id).toBe(middle.version.id);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const june = (await invoicesOf(subscription))[1]!;
      expect(june).toMatchObject({ total: '12000', plan_version_id: middle.version.id });
      await pay(june.id);
      expect(await available(who)).toBe(true);
      const [taken, ...none] = await flagRowsOf(who);
      expect(none).toEqual([]);
      expect(taken).toMatchObject({ carried_by: june.id, reinstates: null });
      return { subscription, june: june.id, taken: taken! };
    };
    /** The row recorded again, as the chargeback of `invoiceId` writes it. */
    const recordedAgain = (
      taken: FlagRow,
      invoiceId: string,
      instant: string,
      carriedBy: string | null,
    ): FlagRow => ({
      id: expect.any(String) as string,
      subscription_id: taken.subscription_id,
      upgraded_to: taken.upgraded_to,
      taken_at: taken.taken_at,
      taken_by: taken.taken_by,
      carried_by: carriedBy,
      reinstates: taken.id,
      charged_back: invoiceId,
      reinstated_at: instant,
    });

    it('charged back, the invoice that carried it gives the flag back, beside it: the row it carried is untouched, and the next upgrade waits for its invoice until one at the upgraded price is paid', async () => {
      const { subscription, june, taken } = await carried();

      at('2027-06-10T09:00:00.000Z');
      expect(await lose(june)).toMatchObject({ outcome: 'charged_back' });
      await expectChargedBack(june);
      // June was the month in force and nothing later is paid for: the
      // subscription lapses, as for any chargeback.
      expect(await stateOf(subscription)).toEqual({ state: 'lapsed', end_reason: 'lapsed' });
      const rows = await flagRowsOf();
      expect(rows).toEqual([taken, recordedAgain(taken, june, '2027-06-10T09:00:00.000Z', null)]);
      expect(await recordedAgainIn(june)).toBe(rows[1]!.id);

      // The organization subscribes again; its next upgrade waits for its invoice.
      const again = (await subscribedAndPaid(cheap)).subscription.id;
      expect(await available()).toBe(false);
      at('2027-06-11T09:00:00.000Z');
      const waiting = await upgrade(middle);
      expect(waiting.plan.version.id).toBe(cheap.version.id);
      expect(waiting.nextPlan!.version.id).toBe(middle.version.id);
      expect(waiting.entitlements).toMatchObject({ planVersionId: cheap.version.id });

      // That invoice, at the upgraded price and paid, carries the row recorded again.
      at('2027-07-03T09:00:00.000Z');
      await runJob();
      const next = (await invoicesOf(again))[1]!;
      expect(next).toMatchObject({ total: '12000', plan_version_id: middle.version.id });
      await pay(next.id);
      expect(await available()).toBe(true);
      expect(await flagRowsOf()).toEqual([
        taken,
        recordedAgain(taken, june, '2027-06-10T09:00:00.000Z', next.id),
      ]);
    });

    it('a month at the upgraded price already paid, carrying nothing, carries it at once, as it would have carried the upgrade: the flag stays clear', async () => {
      const { subscription, june, taken } = await carried();
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      const july = (await invoicesOf(subscription))[2]!;
      expect(july).toMatchObject({ total: '12000', plan_version_id: middle.version.id });
      await pay(july.id);

      at('2027-07-10T09:00:00.000Z');
      await lose(june);
      await expectChargedBack(june);
      expect(await stateOf(subscription)).toMatchObject({ state: 'live' });
      expect(await flagRowsOf()).toEqual([
        taken,
        recordedAgain(taken, june, '2027-07-10T09:00:00.000Z', july.id),
      ]);
      expect(await available()).toBe(true);
    });

    it('one month at the upgraded price pays for one courtesy: an invoice that carried a later upgrade does not carry the one given back', async () => {
      const { subscription, june, taken } = await carried();
      at('2027-06-10T09:00:00.000Z');
      expect((await upgrade(dear)).plan.version.id).toBe(dear.version.id);
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      const july = (await invoicesOf(subscription))[2]!;
      expect(july).toMatchObject({ plan_version_id: dear.version.id });
      await pay(july.id);
      expect(await available()).toBe(true);

      at('2027-07-10T09:00:00.000Z');
      await lose(june);
      const [first, later, again] = await flagRowsOf();
      expect(first).toEqual(taken);
      expect(later).toMatchObject({ upgraded_to: dear.version.id, carried_by: july.id });
      expect(again).toEqual(recordedAgain(taken, june, '2027-07-10T09:00:00.000Z', null));
      expect(await available()).toBe(false);
    });

    it('the flag is one per organization: set already when the chargeback comes, it stays set, and nothing more is recorded', async () => {
      const { june, taken } = await carried();
      at('2027-06-10T09:00:00.000Z');
      await upgrade(dear);
      expect(await available()).toBe(false);

      at('2027-06-12T09:00:00.000Z');
      await lose(june);
      await expectChargedBack(june);
      const [first, later, ...none] = await flagRowsOf();
      expect(first).toEqual(taken);
      expect(later).toMatchObject({ upgraded_to: dear.version.id, carried_by: null });
      expect(none).toEqual([]);
      expect(await recordedAgainIn(june)).toBeNull();
      expect(await available()).toBe(false);
    });

    /* ------------------------------------------- forced orders, two subscriptions */

    /**
     * The organization's June carried the upgrade; the subscription was then
     * cancelled and ran out on 3 July, and a second was taken that day. So the
     * chargeback of June and whatever the second subscription does take
     * different subscriptions' locks, and only the flag's lock orders them.
     */
    const onTwoSubscriptions = async () => {
      const found = await carried();
      at('2027-05-28T09:00:00.000Z');
      await cancel();
      at('2027-07-03T09:00:00.000Z');
      return found;
    };
    /**
     * Holds the audit trail, which each writer reaches just after reading the
     * flag, while `first`, then `second`, are seen waiting; then lets them go.
     * `second` waits at the flag's lock, or, were the lock not taken, at the
     * audit trail too, having read the flag blind to `first`.
     */
    const forced = async <A, B>(
      first: () => Promise<A>,
      second: () => Promise<B>,
    ): Promise<[A, B]> => {
      const holder = await connection();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE audit_events IN SHARE MODE');
        const one = first();
        one.catch(() => undefined);
        await waitUntilWaiting(1);
        const two = second();
        two.catch(() => undefined);
        await waitUntilWaiting(2);
        await holder.query('COMMIT');
        return [await one, await two];
      } finally {
        await holder.end();
      }
    };

    describe('a payment at the upgraded price, on the next subscription, and the chargeback: the same either way', () => {
      it('forced, the payment reads the flag first: the chargeback then finds it paid, and records the upgrade again carried by it', async () => {
        const { june, taken } = await onTwoSubscriptions();
        const second = await subscribed(middle);
        const first = second.openInvoiceId!;

        const [paid, lost] = await forced(
          () => pay(first),
          () => lose(june),
        );
        expect(paid).toMatchObject({ outcome: 'paid' });
        expect(lost).toMatchObject({ outcome: 'charged_back' });
        expect(await flagRowsOf()).toEqual([
          taken,
          recordedAgain(taken, june, '2027-07-03T09:00:00.000Z', first),
        ]);
        expect(await available()).toBe(true);
      });

      it('forced, the chargeback reads the flag first: the payment then finds the upgrade recorded again, and carries it', async () => {
        const { june, taken } = await onTwoSubscriptions();
        const second = await subscribed(middle);
        const first = second.openInvoiceId!;

        const [lost, paid] = await forced(
          () => lose(june),
          () => pay(first),
        );
        expect(lost).toMatchObject({ outcome: 'charged_back' });
        expect(paid).toMatchObject({ outcome: 'paid' });
        expect(await flagRowsOf()).toEqual([
          taken,
          recordedAgain(taken, june, '2027-07-03T09:00:00.000Z', first),
        ]);
        expect(await available()).toBe(true);
      });
    });

    describe('an upgrade on the next subscription, and the chargeback', () => {
      /** Signed in beforehand: signing in writes to the audit trail the forced order holds. */
      const upgradeAsSignedIn = async (plan: PlanVersionRecord) => {
        const administrator = await signedIn();
        return () =>
          changeSubscription(harness, administrator, agency.organizationId, {
            nextPlanVersionId: plan.version.id,
          });
      };

      it('forced, the upgrade reads the flag first: it is in force at once, and the chargeback, finding the flag set, records nothing more', async () => {
        const { june, taken } = await onTwoSubscriptions();
        await subscribedAndPaid(cheap);
        at('2027-07-04T09:00:00.000Z');

        const upgradeToDear = await upgradeAsSignedIn(dear);
        const [upgraded] = await forced(upgradeToDear, () => lose(june));
        expect(upgraded.plan.version.id).toBe(dear.version.id);
        expect(upgraded.nextPlan).toBeNull();
        const [first, later, ...none] = await flagRowsOf();
        expect(first).toEqual(taken);
        expect(later).toMatchObject({ upgraded_to: dear.version.id, carried_by: null });
        expect(none).toEqual([]);
        expect(await recordedAgainIn(june)).toBeNull();
        expect(await available()).toBe(false);
      });

      it('forced, the chargeback reads the flag first: the upgrade then finds it set, and waits for its invoice', async () => {
        const { june, taken } = await onTwoSubscriptions();
        await subscribedAndPaid(cheap);
        at('2027-07-04T09:00:00.000Z');

        const upgradeToDear = await upgradeAsSignedIn(dear);
        const [, waiting] = await forced(() => lose(june), upgradeToDear);
        expect(waiting.plan.version.id).toBe(cheap.version.id);
        expect(waiting.nextPlan!.version.id).toBe(dear.version.id);
        expect(waiting.entitlements).toMatchObject({ planVersionId: cheap.version.id });
        expect(await flagRowsOf()).toEqual([
          taken,
          recordedAgain(taken, june, '2027-07-04T09:00:00.000Z', null),
        ]);
        expect(await available()).toBe(false);
      });
    });

    /* ------------------------------------------------------------ the database */

    it('the database records an upgrade again only beside the chargeback of the invoice that carried it, exactly as it was taken; lets an invoice carry one; never edits a row recorded again; and refuses at commit a chargeback that gave nothing back while the flag was clear', async () => {
      const { subscription, june, taken } = await carried();
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      const july = (await invoicesOf(subscription))[2]!.id;
      await pay(july);
      at('2027-07-10T09:00:00.000Z');
      await lose(june);
      const [, again] = await flagRowsOf();
      expect(again).toMatchObject({ reinstates: taken.id, carried_by: july });
      const [found] = await query<Array<{ id: string }>>(
        `SELECT id FROM subscription_chargebacks WHERE invoice_id = $1`,
        [june],
      );
      const chargeback = found!.id;

      /** `code:constraint` of the first step refused, or 'accepted', in a transaction always rolled back. */
      const verdict = async (
        ...steps: ReadonlyArray<readonly [string, unknown[]]>
      ): Promise<string> => {
        const runner = harness.dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          for (const [sql, parameters] of steps) await runner.query(sql, parameters);
          return 'accepted';
        } catch (error) {
          const refused = (error as Refusal).driverError ?? (error as Refusal);
          return `${refused.code}:${refused.constraint}`;
        } finally {
          await runner.rollbackTransaction();
          await runner.release();
        }
      };
      /** A row recorded again, written past the use-cases, as `taken` was taken unless overridden. */
      const againRow = (
        overrides: Partial<{
          reinstates: string;
          chargeback: string;
          to: string;
          at: string;
          carriedBy: string | null;
        }> = {},
      ): readonly [string, unknown[]] => [
        `INSERT INTO subscription_immediate_upgrades (id, organization_id, subscription_id,
           upgraded_to, taken_at, taken_by, carried_by_invoice_id, carried_at, reinstates_id,
           reinstated_by_chargeback_id, reinstated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::uuid,
                 CASE WHEN $7::uuid IS NULL THEN NULL ELSE now() END, $8, $9, now())`,
        [
          randomUUID(),
          agency.organizationId,
          subscription,
          overrides.to ?? taken.upgraded_to,
          overrides.at ?? taken.taken_at,
          taken.taken_by,
          overrides.carriedBy ?? null,
          overrides.reinstates ?? taken.id,
          overrides.chargeback ?? chargeback,
        ],
      ];
      const byItsChargeback = '23514:subscription_immediate_upgrades_reinstated_by_its_chargeback';

      // Once per carry undone, and once per chargeback.
      expect(await verdict(againRow())).toBe(
        '23505:subscription_immediate_upgrades_reinstated_once',
      );
      // Exactly as it was taken.
      expect(await verdict(againRow({ to: dear.version.id }))).toBe(byItsChargeback);
      expect(await verdict(againRow({ at: '2027-05-11T09:00:00Z' }))).toBe(byItsChargeback);
      // Only beside the chargeback of the invoice that carried it: July was
      // never charged back.
      expect(await verdict(againRow({ reinstates: again!.id }))).toBe(byItsChargeback);
      // Born carried only by an invoice the carry rule accepts: June was charged back.
      expect(
        await verdict(
          [
            `ALTER TABLE subscription_immediate_upgrades DROP CONSTRAINT subscription_immediate_upgrades_reinstated_once`,
            [],
          ],
          againRow({ carriedBy: june }),
        ),
      ).toBe('23514:subscription_immediate_upgrades_carried_at_its_price');
      // One invoice carries one upgrade.
      const fresh = randomUUID();
      expect(
        await verdict(
          [
            `INSERT INTO subscription_immediate_upgrades (id, organization_id, subscription_id,
               upgraded_to, taken_at, taken_by)
             VALUES ($1, $2, $3, $4, '2027-05-11T09:00:00Z', $5)`,
            [fresh, agency.organizationId, subscription, middle.version.id, taken.taken_by],
          ],
          [
            `UPDATE subscription_immediate_upgrades SET carried_by_invoice_id = $2, carried_at = now()
              WHERE id = $1`,
            [fresh, july],
          ],
        ),
      ).toBe('23505:subscription_immediate_upgrades_one_per_invoice');
      // A row recorded again is never edited or deleted.
      for (const step of [
        `UPDATE subscription_immediate_upgrades SET reinstated_at = now() WHERE id = $1`,
        `UPDATE subscription_immediate_upgrades SET reinstated_by_chargeback_id = NULL, reinstates_id = NULL, reinstated_at = NULL WHERE id = $1`,
        `DELETE FROM subscription_immediate_upgrades WHERE id = $1`,
      ]) {
        expect(await verdict([step, [again!.id]])).toBe(
          '23514:subscription_immediate_upgrades_immutable',
        );
      }

      // With the use-case's recording switched off, the database still
      // refuses, at commit, the chargeback of July, which carried the row
      // recorded again, while the flag is clear.
      const payments = use(ApplySubscriptionPaymentUseCase) as unknown as {
        recordUpgradeAgain: () => Promise<string | null>;
      };
      const silenced = vi.spyOn(payments, 'recordUpgradeAgain').mockResolvedValue(null);
      try {
        at('2027-07-12T09:00:00.000Z');
        expect(await refusal(lose(july))).toBe('23514:subscription_chargebacks_upgrade_reinstated');
      } finally {
        silenced.mockRestore();
      }
      expect(await chargebackOf(july)).toBeNull();
      // Switched back on, it is given back, and carried by nothing yet.
      await lose(july);
      const rows = await flagRowsOf();
      expect(rows).toHaveLength(3);
      expect(rows[2]).toEqual(recordedAgain(again!, july, '2027-07-12T09:00:00.000Z', null));
      expect(await available()).toBe(false);
    });

    it('the migration records again every carry a chargeback undid before it, exactly as the application does now; and will not revert while one is recorded, and says why', async () => {
      const other = await subscriberFor(1);
      // Both upgraded at once, and both Junes paid at the upgraded price.
      // The agency's July is paid too, so its undone carry is carried by July;
      // the other organization's goes back to being its flag.
      const subscriptions = [
        (await subscribedAndPaid(cheap)).subscription.id,
        (await subscribedAndPaid(cheap, other)).subscription.id,
      ];
      at('2027-05-10T09:00:00.000Z');
      await upgrade(middle);
      await upgrade(middle, other);
      at('2027-05-27T09:00:00.000Z');
      await runJob();
      const junes: string[] = [];
      for (const subscription of subscriptions) {
        junes.push((await invoicesOf(subscription))[1]!.id);
        await pay(junes.at(-1)!);
      }
      at('2027-06-26T09:00:00.000Z');
      await runJob();
      await pay((await invoicesOf(subscriptions[0]!))[2]!.id);
      at('2027-07-10T09:00:00.000Z');
      for (const june of junes) await lose(june);
      const withoutCarriedAt = async () => [...(await flagRowsOf()), ...(await flagRowsOf(other))];
      const written = await withoutCarriedAt();
      expect(written.filter((row) => row.reinstates !== null)).toHaveLength(2);

      const migration = new SubscriptionUpgradeChargebacks1797600000000();
      expect(await revertRefusal(migration)).toContain(
        '2 upgrade(s) recorded again after a chargeback',
      );

      // The two rows the application wrote, taken away in a transaction
      // always rolled back; then the migration, reverted and applied again,
      // as on a database the chargebacks reached before it.
      const runner = harness.dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          `ALTER TABLE subscription_immediate_upgrades DISABLE TRIGGER subscription_immediate_upgrades_guarded`,
        );
        await runner.query(
          `DELETE FROM subscription_immediate_upgrades WHERE reinstates_id IS NOT NULL`,
        );
        await runner.query(
          `ALTER TABLE subscription_immediate_upgrades ENABLE TRIGGER subscription_immediate_upgrades_guarded`,
        );
        await migration.down(runner);
        await migration.up(runner);
        const reread = async (who: Subscriber): Promise<FlagRow[]> =>
          (await runner.query(
            `SELECT u.id, u.subscription_id, u.upgraded_to,
                    to_char(u.taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS taken_at,
                    u.taken_by, u.carried_by_invoice_id AS carried_by, u.reinstates_id AS reinstates,
                    c.invoice_id AS charged_back,
                    to_char(u.reinstated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS reinstated_at
               FROM subscription_immediate_upgrades u
               LEFT JOIN subscription_chargebacks c ON c.id = u.reinstated_by_chargeback_id
              WHERE u.organization_id = $1
              ORDER BY u.reinstated_at NULLS FIRST, u.taken_at, u.id`,
            [who.organizationId],
          )) as FlagRow[];
        const migrated = [...(await reread(agency)), ...(await reread(other))];
        const sansId = (row: FlagRow) => ({ ...row, id: undefined });
        expect(migrated.map(sansId)).toEqual(written.map(sansId));
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
      expect(await withoutCarriedAt()).toEqual(written);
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
