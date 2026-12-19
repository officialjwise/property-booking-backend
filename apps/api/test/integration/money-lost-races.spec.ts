import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { Client } from 'pg';
import { AppError } from '../../src/common/errors/app-error';
import { JobRuns } from '../../src/common/jobs/job-runs';
import { APPLY_ATTEMPTS as DISPUTE_ATTEMPTS } from '../../src/modules/fees/application/fee-disputes.use-cases';
import { ISSUE_ATTEMPTS } from '../../src/modules/fees/application/fee-invoice.use-cases';
import { APPLY_ATTEMPTS as PAYMENT_ATTEMPTS } from '../../src/modules/fees/application/fee-payment.use-cases';
import {
  RUN_ATTEMPTS,
  RunFeeReconciliationUseCase,
} from '../../src/modules/fees/application/fee-reconciliation.use-cases';
import { ApplySubscriptionPaymentUseCase } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import { SUBSCRIPTION_ATTEMPTS } from '../../src/modules/fees/application/subscriptions/subscription-support';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import type { VerifiedPaymentEvent } from '../../src/modules/payments/public';
import { SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import {
  applyDispute,
  applyFeeEvent,
  disputeEvent,
  draftListing,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { inline, loseEveryAttempt, type Statement } from '../support/lost-races';
import {
  changeSubscription,
  paySubscription,
  publishPlan,
  runSubscriptionBilling,
  subscribe,
} from '../support/subscription-flows';

/** 09:00 in Accra, which keeps UTC: the property's calendar day is the instant's. */
const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

/**
 * Where money lives, a race lost on every attempt is refused `CONFLICT`
 * (409), never the driver's `40P01` (PLT-030, INV-B). Each fee and
 * subscription path runs `READ COMMITTED` in a retry loop of its own, and
 * at each loop's exit `refusingLostConflict` turns a deadlock into the
 * refusal. `lost-race-refusals.md` maps them; these tests force them.
 *
 * READ COMMITTED never raises `40001`, so the only race these loops can
 * lose to the engine is a deadlock. Each test makes one, on every attempt,
 * with `loseEveryAttempt` (`test/support/lost-races.ts`): a rival holds a
 * lock the path needs late, and closes a cycle on a lock the path holds as
 * soon as it waits. Nothing is mocked in the path.
 */
describe('a fee or subscription path that loses every attempt (PLT-030, INV-B)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;
  const owner = () => signedInAgain(harness, world.owner);

  /** The path's refusal: the platform's own code, carrying nothing of the driver. */
  const expectLostRace = (refused: unknown) => {
    expect(refused).toBeInstanceOf(AppError);
    expect(refused).toMatchObject({ code: ErrorCode.CONFLICT, httpStatus: 409 });
    expect(refused).not.toHaveProperty('driverError');
    expect(refused).not.toHaveProperty('query');
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    use(SandboxPaymentGateway).resetSettlement();
    harness.clock.set(START);
    world = await catalogueWorld(harness);
  });

  /* ================================================================ listing fees */

  describe('listing fees', () => {
    let listingId: string;
    let invoice: ListingFeeInvoiceEntity;

    beforeEach(async () => {
      await scheduleFee(harness, await feeAdministrator(harness), 150_00);
      listingId = await draftListing(harness, world);
      ({ invoice } = await issueInvoice(harness, await owner(), listingId));
    });

    /** A row in the payment events with the event's own provider and id, uncommitted. */
    const holdEventId = (rival: Client, event: VerifiedPaymentEvent) =>
      rival.query(
        `INSERT INTO listing_fee_payment_events
           (id, provider, provider_event_id, type, provider_reference, amount_minor, currency,
            occurred_at, received_at, invoice_id, outcome, reconciliation_reason, note)
         VALUES ($1, $2, $3, 'payment.processing', $4, $5, $6, now(), now(), $7, 'recorded', NULL,
                 'the rival')`,
        [
          randomUUID(),
          event.provider,
          event.id,
          event.providerReference,
          event.amountMinor,
          event.currency,
          invoice.id,
        ],
      );

    it('refuses a payment that loses every attempt with CONFLICT, and pays nothing (FEE-006, INV-B12)', async () => {
      const event = feeEvent(harness, invoice);
      // The attempt marks the invoice paid, grants its period and posts it,
      // then records the event, and waits on the rival's row of that id.
      const refused = await loseEveryAttempt(harness, {
        attempts: PAYMENT_ATTEMPTS,
        hold: (rival) => holdEventId(rival, event),
        close: [`SELECT 1 FROM listing_fee_invoices WHERE id = $1 FOR UPDATE`, [invoice.id]],
        work: () => applyFeeEvent(harness, event),
      });

      expectLostRace(refused);
      expect(
        (
          await query<Array<{ status: string }>>(
            `SELECT status FROM listing_fee_invoices WHERE id = $1`,
            [invoice.id],
          )
        )[0]!.status,
      ).toBe('issued');
      expect(
        await count(`SELECT count(*)::int AS n FROM listing_fee_periods WHERE invoice_id = $1`, [
          invoice.id,
        ]),
      ).toBe(0);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM ledger_postings
            WHERE source_type = 'listing_fee_invoice' AND source_id = $1`,
          [invoice.id],
        ),
      ).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_payment_events`)).toBe(0);
    });

    it('refuses a dispute that loses every attempt with CONFLICT, and opens nothing (FEE-019, PAY-053)', async () => {
      await applyFeeEvent(harness, feeEvent(harness, invoice));
      const event = disputeEvent(harness, invoice, 'opened');
      // The attempt opens the dispute, then records the event, and waits on
      // the rival's row of that id. The rival closes the cycle by opening
      // the same dispute, whose key the attempt's uncommitted row holds.
      const refused = await loseEveryAttempt(harness, {
        attempts: DISPUTE_ATTEMPTS,
        hold: (rival) => holdEventId(rival, event),
        close: [
          `INSERT INTO listing_fee_disputes
               (id, invoice_id, provider, provider_reference, status, amount_minor, currency,
                opened_at, decided_at)
             VALUES ($1, $2, $3, $4, 'open', $5, $6, now(), NULL)`,
          [
            randomUUID(),
            invoice.id,
            event.provider,
            event.providerReference,
            event.amountMinor,
            event.currency,
          ],
        ],
        work: () => applyDispute(harness, event),
      });

      expectLostRace(refused);
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_disputes`)).toBe(0);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM listing_fee_payment_events WHERE provider_event_id = $1`,
          [event.id],
        ),
      ).toBe(0);
    });

    it('refuses an invoice that loses every attempt with CONFLICT, and leaves the open one (FEE-021)', async () => {
      // A day on, the open invoice's period has begun unpaid: issuing now
      // voids it and issues a fresh one. The attempt voids it, then inserts
      // the new invoice, whose fee the rival holds.
      harness.clock.set(new Date(Date.parse(START) + DAY_MS).toISOString());
      const refused = await loseEveryAttempt(harness, {
        attempts: ISSUE_ATTEMPTS,
        hold: (rival) =>
          rival.query(`SELECT 1 FROM listing_fees WHERE id = $1 FOR UPDATE`, [
            invoice.listingFeeId,
          ]),
        close: [`SELECT 1 FROM listing_fee_invoices WHERE id = $1 FOR UPDATE`, [invoice.id]],
        work: async () => issueInvoice(harness, await owner(), listingId),
      });

      expectLostRace(refused);
      expect(
        await query<Array<{ id: string; status: string }>>(
          `SELECT id, status FROM listing_fee_invoices WHERE listing_id = $1`,
          [listingId],
        ),
      ).toEqual([{ id: invoice.id, status: 'issued' }]);
    });

    it('refuses a reconciliation run that loses every attempt with CONFLICT, and records no run (PAY-050)', async () => {
      // Two payments the provider's report does not carry: two lines, both
      // `missing`, written in order of their event ids. The attempt writes
      // the first and waits on the rival's second.
      const first = feeEvent(harness, invoice, { id: `sbx_evt_a_${randomUUID()}` });
      const second = feeEvent(harness, invoice, { id: `sbx_evt_b_${randomUUID()}` });
      await applyFeeEvent(harness, first);
      await applyFeeEvent(harness, second);
      const settlementDate = START.slice(0, 10);
      const runId = randomUUID();
      /** A `missing` line for the event, under the rival's own run. */
      const line = (event: VerifiedPaymentEvent): Statement => [
        `INSERT INTO fee_reconciliation_items
           (id, origin, outcome, kind, provider, provider_event_id, provider_reference,
            invoice_id, settlement_date, run_id, platform_amount_minor, provider_amount_minor,
            currency, note, found_at)
         VALUES ($1, 'settlement', 'missing', 'payment', $2, $3, $4, $5, $6, $7, $8, NULL, $9,
                 'the rival', now())`,
        [
          randomUUID(),
          event.provider,
          event.id,
          event.providerReference,
          invoice.id,
          settlementDate,
          runId,
          event.amountMinor,
          event.currency,
        ],
      ];

      const refused = await loseEveryAttempt(harness, {
        attempts: RUN_ATTEMPTS,
        hold: async (rival) => {
          await rival.query(
            `INSERT INTO fee_reconciliation_runs
               (id, provider, settlement_date, result_digest, matched, mismatched, missing,
                unexpected, ran_at, ran_by)
             VALUES ($1, $2, $3, repeat('0', 64), 0, 0, 1, 0, now(), NULL)`,
            [runId, second.provider, settlementDate],
          );
          await rival.query(inline(rival, line(second)));
        },
        close: line(first),
        work: () => use(RunFeeReconciliationUseCase).forSystem(settlementDate),
      });

      expectLostRace(refused);
      expect(await count(`SELECT count(*)::int AS n FROM fee_reconciliation_runs`)).toBe(0);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM fee_reconciliation_items WHERE origin = 'settlement'`,
        ),
      ).toBe(0);
    });
  });

  /* ================================================================ subscriptions */

  describe('subscriptions', () => {
    /** The plan version's row, locked: what an insert naming it must wait for. */
    const holdVersion = (rival: Client, versionId: string) =>
      rival.query(`SELECT 1 FROM subscription_plan_versions WHERE id = $1 FOR UPDATE`, [versionId]);
    const lockOrganization = (): Statement => [
      `SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE`,
      [world.ownerOrganization],
    ];
    const lockSubscription = (subscriptionId: string): Statement => [
      `SELECT 1 FROM organization_subscriptions WHERE id = $1 FOR UPDATE`,
      [subscriptionId],
    ];
    const invoicesOf = (subscriptionId: string) =>
      query<Array<{ id: string; status: string }>>(
        `SELECT id, status FROM subscription_invoices WHERE subscription_id = $1
          ORDER BY period_start, issued_at`,
        [subscriptionId],
      );

    it('refuses a subscription that loses every attempt with CONFLICT, and starts none (ADS-020, ADS-023)', async () => {
      const plan = await publishPlan(harness);
      const administrator = await owner();
      // The attempt locks the organization, then inserts the subscription,
      // which names the version the rival holds.
      const refused = await loseEveryAttempt(harness, {
        attempts: SUBSCRIPTION_ATTEMPTS,
        hold: (rival) => holdVersion(rival, plan.version.id),
        close: lockOrganization(),
        work: () => subscribe(harness, administrator, world.ownerOrganization, plan.version.id),
      });

      expectLostRace(refused);
      expect(await count(`SELECT count(*)::int AS n FROM organization_subscriptions`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM subscription_invoices`)).toBe(0);
    });

    it('refuses a payment that loses every attempt with CONFLICT, and grants nothing (ADS-024, INV-B12)', async () => {
      const plan = await publishPlan(harness);
      const record = await subscribe(
        harness,
        await owner(),
        world.ownerOrganization,
        plan.version.id,
      );
      const invoiceId = record.openInvoiceId!;
      const [row] = await query<
        Array<{ provider: string; reference: string; total: string; currency: string }>
      >(
        `SELECT provider, provider_reference AS reference, total_amount_minor::text AS total, currency
           FROM subscription_invoices WHERE id = $1`,
        [invoiceId],
      );
      const event: VerifiedPaymentEvent = {
        provider: row!.provider,
        id: `sbx_evt_${randomUUID()}`,
        type: 'payment.succeeded',
        providerReference: row!.reference,
        amountMinor: Number(row!.total),
        currency: row!.currency,
        occurredAt: harness.clock.now(),
      };
      // The attempt locks the subscription, records the event, marks the
      // invoice paid, and grants its month, which names the version the
      // rival holds.
      const refused = await loseEveryAttempt(harness, {
        attempts: SUBSCRIPTION_ATTEMPTS,
        hold: (rival) => holdVersion(rival, plan.version.id),
        close: lockSubscription(record.subscription.id),
        work: () => use(ApplySubscriptionPaymentUseCase).apply(event),
      });

      expectLostRace(refused);
      expect(await invoicesOf(record.subscription.id)).toEqual([
        { id: invoiceId, status: 'issued' },
      ]);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM subscription_periods WHERE subscription_id = $1`,
          [record.subscription.id],
        ),
      ).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM subscription_payment_events`)).toBe(0);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM ledger_postings WHERE source_type = 'subscription_invoice'`,
        ),
      ).toBe(0);
    });

    it('refuses an upgrade that loses every attempt with CONFLICT, and leaves the plan (ADS-021, ADS-022)', async () => {
      const cheaper = await publishPlan(harness, { priceMinor: 100_00 });
      const dearer = await publishPlan(harness, { priceMinor: 400_00 });
      const administrator = await owner();
      const record = await subscribe(
        harness,
        administrator,
        world.ownerOrganization,
        cheaper.version.id,
      );
      await paySubscription(harness, administrator, record.openInvoiceId!);
      // The attempt locks the organization and the subscription, then puts
      // the dearer version in force, which names the version the rival holds.
      const refused = await loseEveryAttempt(harness, {
        attempts: SUBSCRIPTION_ATTEMPTS,
        hold: (rival) => holdVersion(rival, dearer.version.id),
        close: lockOrganization(),
        work: () =>
          changeSubscription(harness, administrator, world.ownerOrganization, {
            nextPlanVersionId: dearer.version.id,
          }),
      });

      expectLostRace(refused);
      expect(
        await query<Array<{ plan_version_id: string; scheduled_plan_version_id: string | null }>>(
          `SELECT plan_version_id, scheduled_plan_version_id FROM organization_subscriptions
            WHERE id = $1`,
          [record.subscription.id],
        ),
      ).toEqual([{ plan_version_id: cheaper.version.id, scheduled_plan_version_id: null }]);
      expect(await count(`SELECT count(*)::int AS n FROM subscription_immediate_upgrades`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM subscription_period_upgrades`)).toBe(0);
    });

    it('refuses a billing step that loses every attempt with CONFLICT, and issues nothing (ADS-024)', async () => {
      const plan = await publishPlan(harness);
      const administrator = await owner();
      const record = await subscribe(
        harness,
        administrator,
        world.ownerOrganization,
        plan.version.id,
      );
      await paySubscription(harness, administrator, record.openInvoiceId!);
      const before = await invoicesOf(record.subscription.id);
      // Within seven days of the month's end, the job invoices the next one.
      harness.clock.set(new Date(Date.parse(START) + 26 * DAY_MS).toISOString());
      // The job records a failed run as a message; run its work bare, so the
      // refusal itself reaches the test.
      const runs = use(JobRuns);
      const record$ = vi.spyOn(runs, 'record').mockImplementation(async (_job, work) => {
        await work(randomUUID());
        throw new Error('the billing run completed');
      });
      let refused: unknown;
      try {
        // The attempt locks the subscription, then issues the next month's
        // invoice, which names the version the rival holds.
        refused = await loseEveryAttempt(harness, {
          attempts: SUBSCRIPTION_ATTEMPTS,
          hold: (rival) => holdVersion(rival, plan.version.id),
          close: lockSubscription(record.subscription.id),
          work: () => runSubscriptionBilling(harness),
        });
      } finally {
        record$.mockRestore();
      }

      expectLostRace(refused);
      expect(await invoicesOf(record.subscription.id)).toEqual(before);
    });
  });
});
