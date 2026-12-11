import { randomUUID } from 'node:crypto';
import {
  FinanceAlertKind,
  PayoutSchedule,
  RefundStatus,
} from '@officialjwise/property-booking-contracts';
import { CancelBookingUseCase } from '../../src/modules/bookings/application/booking-changes.use-cases';
import { ReceivePaymentEventUseCase } from '../../src/modules/bookings/application/payment.use-cases';
import {
  REFUND_ALERT_AFTER_ATTEMPTS,
  REFUND_MAX_ATTEMPTS,
  Refunds,
  refundBackoffMs,
} from '../../src/modules/bookings/application/refunds';
import { StayPostings } from '../../src/modules/bookings/application/stay-postings';
import {
  BookingEntity,
  RefundEntity,
} from '../../src/modules/bookings/infrastructure/booking.entities';
import { SetCommercialTermsUseCase } from '../../src/modules/organizations/application/commercial-terms/commercial-terms.use-cases';
import { PaymentPollJob } from '../../src/modules/payments/application/payment-poll.job';
import { PaymentInbox, SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  confirmedStay,
  financeOf,
  localDay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

interface RefundRow {
  id: string;
  status: string;
  attempts: number;
  next_attempt_at: Date | null;
  provider_reference: string | null;
  failure_code: string | null;
}

/**
 * Phase 7 slice 4a: refunds owed, submitted and settled on the ledger
 * (PAY-032 to PAY-035, PAY-039, INV-B7). Real PostgreSQL; the provider is
 * the deterministic sandbox, whose refund outcomes arrive as signed events
 * through the inbox like any provider's.
 */
describe('refunds (PAY-032 to PAY-035, PAY-039, INV-B7)', () => {
  let h: ApplicationHarness;
  let world: StayWorld;
  let refunds: Refunds;
  let sandbox: SandboxPaymentGateway;
  let finance: Person | null;
  const total = 3 * NIGHTLY + CLEANING; // 145,000

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    h = await bootApplication(STAY_START, { guestPayments: true });
    refunds = h.moduleRef.get(Refunds);
    sandbox = h.moduleRef.get(SandboxPaymentGateway);
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await truncateAll(h.dataSource);
    h.clock.set(STAY_START);
    sandbox.declineNextRefunds(0);
    world = await stayWorld(h);
    finance = null;
  });

  const query = <T>(sql: string, args: unknown[] = []) => h.dataSource.query<T[]>(sql, args);

  async function platformRate(rateBasisPoints: number) {
    finance ??= await financeOf(h);
    await h.moduleRef
      .get(SetCommercialTermsUseCase)
      .execute(await finance.subject(), world.agency, {
        commissionRateBasisPoints: rateBasisPoints,
        payoutSchedule: PayoutSchedule.Monthly,
      });
  }

  /** A confirmed three-night stay, cancelled by the guest `arrivalDay` days out. */
  async function cancelledStay(arrivalDay: number) {
    const guest = await world.guest.subject();
    const record = await confirmedStay(
      h,
      guest,
      world.listingId,
      localDay(h, arrivalDay),
      localDay(h, arrivalDay + 3),
    );
    await h.moduleRef.get(CancelBookingUseCase).execute(guest, record.booking.id, {
      expectedVersion: 2,
      reason: 'Plans changed.',
    });
    const [refund] = await query<RefundRow & { amount_minor: string }>(
      'SELECT * FROM refunds WHERE booking_id = $1',
      [record.booking.id],
    );
    return { booking: record.booking, refund: refund! };
  }

  /** The provider's settlement report, delivered as the poll and the outbox would. */
  async function deliverProviderReports() {
    await h.moduleRef.get(PaymentPollJob).run();
    await h.deliverOutbox();
  }

  const refundRow = async (id: string) =>
    (await query<RefundRow>('SELECT * FROM refunds WHERE id = $1', [id]))[0]!;

  async function linesOf(kind: string) {
    return query<{ account: string; organization_id: string | null; amount: number }>(
      `SELECT a.type AS account, a.organization_id, l.amount_minor::int AS amount
         FROM ledger_lines l JOIN ledger_postings p ON p.id = l.posting_id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE p.kind = $1 ORDER BY l.amount_minor`,
      [kind],
    );
  }

  const ledgerTotal = async () =>
    query<{ currency: string; total: string }>(
      'SELECT currency, sum(amount_minor)::text AS total FROM ledger_lines GROUP BY currency',
    );

  const sandboxRefundReports = async () =>
    (
      await query<{ count: number }>(
        "SELECT count(*)::int AS count FROM sandbox_payment_reports WHERE event_id LIKE 'sbx_evt_sbx_rf_%'",
      )
    )[0]!.count;

  it('owes a half refund by drawing back the commission in proportion, then settles it on the provider’s word', async () => {
    await platformRate(1000);
    const { booking, refund } = await cancelledStay(5);
    const owed = total / 2;
    expect(refund).toMatchObject({
      status: RefundStatus.Requested,
      amount_minor: String(owed),
      attempts: 0,
    });

    // PAY-039: a compensating posting; the commission posting is untouched.
    const drawn = await linesOf('refund_owed');
    expect(drawn.find((line) => line.account === 'refunds_payable')).toMatchObject({
      amount: -owed,
    });
    const debits = drawn.filter((line) => line.amount > 0);
    expect(debits.reduce((sum, line) => sum + line.amount, 0)).toBe(owed);
    expect(debits.find((line) => line.account === 'platform_revenue')!.amount).toBe(7_250);
    const agency = debits.find((line) => line.organization_id === world.agency)!.amount;
    const host = debits.find((line) => line.organization_id === world.ownerOrganization)!.amount;
    // Half of 3,625 and of 126,875: the odd unit goes to one of them, never lost.
    expect([1_812, 1_813]).toContain(agency);
    expect(agency + host).toBe(owed - 7_250);
    expect(await linesOf('commission_accrued')).toHaveLength(4);

    // Submitted once, under the refund's id.
    expect(await refunds.submitDue()).toEqual({ examined: 1, affected: 1 });
    const submitted = await refundRow(refund.id);
    expect(submitted).toMatchObject({ status: RefundStatus.Processing, attempts: 1 });
    expect(submitted.provider_reference).toMatch(/^sbx_rf_/);
    // Not settled until the provider says so (PAY-034).
    expect(await linesOf('refund_settled')).toEqual([]);

    await deliverProviderReports();
    expect(await refundRow(refund.id)).toMatchObject({
      status: RefundStatus.Settled,
      next_attempt_at: null,
    });
    expect(await linesOf('refund_settled')).toEqual([
      { account: 'provider_clearing', organization_id: null, amount: -owed },
      { account: 'refunds_payable', organization_id: null, amount: owed },
    ]);
    const [clearing] = await query<{ balance: string }>(
      `SELECT sum(l.amount_minor)::text AS balance FROM ledger_lines l
         JOIN ledger_accounts a ON a.id = l.account_id
         JOIN ledger_postings p ON p.id = l.posting_id
        WHERE a.type = 'provider_clearing' AND p.booking_id = $1`,
      [booking.id],
    );
    expect(clearing!.balance).toBe(String(total - owed));
    expect(await ledgerTotal()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('owes one refund when the same cancellation is retried four times at once (INV-B7)', async () => {
    const guest = await world.guest.subject();
    const record = await confirmedStay(h, guest, world.listingId, localDay(h, 20), localDay(h, 23));
    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        h.moduleRef.get(CancelBookingUseCase).execute(guest, record.booking.id, {
          expectedVersion: 2,
          reason: 'Plans changed.',
        }),
      ),
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(await query('SELECT amount_minor::int AS amount FROM refunds')).toEqual([
      { amount: total },
    ]);
    expect(
      await query("SELECT count(*)::int AS count FROM ledger_postings WHERE kind = 'refund_owed'"),
    ).toEqual([{ count: 1 }]);
  });

  it('draws a refund back once, however often its posting is asked for (INV-B8, PAY-039)', async () => {
    await platformRate(1000);
    const { booking, refund } = await cancelledStay(5);
    const postings = h.moduleRef.get(StayPostings);
    const entity = await h.dataSource
      .getRepository(RefundEntity)
      .findOneByOrFail({ id: refund.id });
    const bookingEntity = await h.dataSource
      .getRepository(BookingEntity)
      .findOneByOrFail({ id: booking.id });
    const again = await Promise.all(
      Array.from({ length: 3 }, () =>
        h.dataSource.transaction((manager) => postings.refundOwed(manager, bookingEntity, entity)),
      ),
    );
    expect(again.every((result) => result?.duplicate === true)).toBe(true);
    expect(
      await query("SELECT count(*)::int AS count FROM ledger_postings WHERE kind = 'refund_owed'"),
    ).toEqual([{ count: 1 }]);
    expect(await ledgerTotal()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('refunds exactly once when five workers submit at once and the settlement is delivered twice (INV-B7)', async () => {
    const { refund } = await cancelledStay(20); // a full refund
    const results = await Promise.all(Array.from({ length: 5 }, () => refunds.submit(refund.id)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await refundRow(refund.id)).toMatchObject({ status: 'processing', attempts: 1 });
    expect(await sandboxRefundReports()).toBe(1);

    // A sixth asks again after the first let go: nothing is due, nothing is sent.
    expect(await refunds.submit(refund.id)).toBe(false);
    expect(await sandboxRefundReports()).toBe(1);

    await deliverProviderReports();
    const [delivery] = await query<{ id: string }>(
      "SELECT id FROM payment_inbox WHERE event_id LIKE 'sbx_evt_sbx_rf_%'",
    );
    const processor = h.moduleRef.get(ReceivePaymentEventUseCase);
    const replays = await Promise.all(
      Array.from({ length: 4 }, () => processor.processInbox(delivery!.id)),
    );
    expect(replays.every((receipt) => receipt.duplicate)).toBe(true);
    expect(
      await query("SELECT kind FROM ledger_postings WHERE kind LIKE 'refund_%' ORDER BY kind"),
    ).toEqual([{ kind: 'refund_owed' }, { kind: 'refund_settled' }]);
    expect(await ledgerTotal()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('retries a failing refund with backoff, alerts finance past the threshold, and settles when the provider recovers (PAY-035)', async () => {
    const { refund } = await cancelledStay(20);
    sandbox.declineNextRefunds(REFUND_ALERT_AFTER_ATTEMPTS);
    for (let attempt = 1; attempt <= REFUND_ALERT_AFTER_ATTEMPTS; attempt += 1) {
      expect(await refunds.submitDue()).toEqual({ examined: 1, affected: 1 });
      const row = await refundRow(refund.id);
      expect(row).toMatchObject({
        status: RefundStatus.Failed,
        attempts: attempt,
        failure_code: 'sandbox_temporarily_unavailable',
      });
      expect(row.next_attempt_at!.getTime() - h.clock.nowMs()).toBe(refundBackoffMs(attempt));
      // Not before its time.
      expect(await refunds.submitDue()).toEqual({ examined: 0, affected: 0 });
      h.clock.advanceSeconds(refundBackoffMs(attempt) / 1000);
    }
    expect(
      await query('SELECT kind, subject_id FROM finance_alerts WHERE kind = $1', [
        FinanceAlertKind.RefundRetrying,
      ]),
    ).toEqual([{ kind: 'refund_retrying', subject_id: refund.id }]);

    expect(await refunds.submitDue()).toEqual({ examined: 1, affected: 1 });
    await deliverProviderReports();
    expect(await refundRow(refund.id)).toMatchObject({ status: 'settled', attempts: 4 });
    expect(await sandboxRefundReports()).toBe(1);
  });

  it('hands a refund to finance after the last attempt, and it stays visible and owed (PAY-035)', async () => {
    const { refund } = await cancelledStay(20);
    sandbox.declineNextRefunds(1000);
    for (let attempt = 1; attempt <= REFUND_MAX_ATTEMPTS; attempt += 1) {
      expect(await refunds.submitDue()).toMatchObject({ affected: 1 });
      h.clock.advanceSeconds(3600);
    }
    expect(await refunds.submitDue()).toEqual({ examined: 0, affected: 0 });
    expect(await refundRow(refund.id)).toMatchObject({
      status: RefundStatus.ManualSettlementRequired,
      attempts: REFUND_MAX_ATTEMPTS,
      next_attempt_at: null,
      failure_code: 'sandbox_temporarily_unavailable',
    });
    expect(
      (await query<{ kind: string }>('SELECT kind FROM finance_alerts ORDER BY kind')).map(
        (row) => row.kind,
      ),
    ).toEqual(['refund_manual_settlement', 'refund_retrying']);
    // Still owed to the guest in the ledger: nothing was written off or dropped.
    expect(
      await query(
        `SELECT sum(l.amount_minor)::text AS balance FROM ledger_lines l
           JOIN ledger_accounts a ON a.id = l.account_id WHERE a.type = 'refunds_payable'`,
      ),
    ).toEqual([{ balance: String(-total) }]);
  });

  it('puts a refund the provider failed back in line, and settles it on a later success', async () => {
    const { refund } = await cancelledStay(20);
    await refunds.submitDue();
    const { provider_reference: reference } = await refundRow(refund.id);
    const inbox = h.moduleRef.get(PaymentInbox);
    const deliver = async (type: string, amountMinor = total) => {
      const raw = Buffer.from(
        JSON.stringify({
          id: `evt_${randomUUID()}`,
          type,
          providerReference: reference,
          amount: { amountMinor, currency: 'GHS' },
          occurredAt: h.clock.now().toISOString(),
        }),
      );
      const { inboxId } = await inbox.accept(raw, sandbox.sign(raw));
      return h.moduleRef.get(ReceivePaymentEventUseCase).processInbox(inboxId);
    };
    expect(await deliver('refund.failed')).toMatchObject({ outcome: 'recorded' });
    expect(await refundRow(refund.id)).toMatchObject({
      status: 'failed',
      failure_code: 'provider_reported_failure',
    });
    // A refund of the wrong amount settles nothing and goes to finance.
    expect(await deliver('refund.succeeded', total - 1)).toMatchObject({
      outcome: 'reconciliation',
    });
    expect(await linesOf('refund_settled')).toEqual([]);
    expect(await deliver('refund.succeeded')).toMatchObject({ outcome: 'recorded' });
    expect(await refundRow(refund.id)).toMatchObject({ status: 'settled' });
    // A failure reported after the settlement changes nothing.
    expect(await deliver('refund.failed')).toMatchObject({ outcome: 'ignored' });
    expect(await refundRow(refund.id)).toMatchObject({ status: 'settled' });
    expect(await query('SELECT reason FROM reconciliation_items')).toEqual([
      { reason: 'amount_mismatch' },
    ]);
  });

  it('sends a refund outcome nobody asked for to reconciliation, posting nothing', async () => {
    const raw = Buffer.from(
      JSON.stringify({
        id: 'evt_stray_refund',
        type: 'refund.succeeded',
        providerReference: 'sbx_rf_nobody',
        amount: { amountMinor: 5000, currency: 'GHS' },
        occurredAt: h.clock.now().toISOString(),
      }),
    );
    const { inboxId } = await h.moduleRef.get(PaymentInbox).accept(raw, sandbox.sign(raw));
    expect(await h.moduleRef.get(ReceivePaymentEventUseCase).processInbox(inboxId)).toMatchObject({
      outcome: 'reconciliation',
    });
    expect(await query('SELECT reason FROM reconciliation_items')).toEqual([
      { reason: 'unmatched_refund' },
    ]);
    expect(await query('SELECT id FROM ledger_postings')).toEqual([]);
  });

  it('PAY-033: of two refunds racing past the captured amount, PostgreSQL commits one', async () => {
    const guest = await world.guest.subject();
    const { booking } = await confirmedStay(
      h,
      guest,
      world.listingId,
      localDay(h, 30),
      localDay(h, 33),
    );
    const events = await query<{ id: string }>(
      'SELECT id FROM booking_events WHERE booking_id = $1 ORDER BY id',
      [booking.id],
    );
    expect(events.length).toBeGreaterThanOrEqual(2);
    const amount = Math.ceil(total * 0.6);
    const insert = `INSERT INTO refunds (id, booking_id, booking_event_id, amount_minor, currency,
                      status, created_at, attempts, next_attempt_at, updated_at)
                    VALUES (gen_random_uuid(), $1, $2, $3, 'GHS', 'requested', now(), 0, now(), now())`;
    // Deterministic: both check at once rather than at commit, and the first
    // stays open while the second checks. Each alone is within the capture.
    const [first, second] = [h.dataSource.createQueryRunner(), h.dataSource.createQueryRunner()];
    const outcomes: string[] = [];
    try {
      for (const runner of [first, second]) {
        await runner.connect();
        await runner.startTransaction('READ COMMITTED');
        await runner.query('SET CONSTRAINTS ALL IMMEDIATE');
      }
      await first.query(insert, [booking.id, events[0]!.id, amount]);
      const racing = second.query(insert, [booking.id, events[1]!.id, amount]).then(
        () => 'inserted',
        () => 'refused',
      );
      // Give the second time to reach the check before the first commits.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await first.commitTransaction();
      outcomes.push('committed');
      const result = await racing;
      outcomes.push(result);
      if (result === 'inserted') {
        await second.commitTransaction();
      } else {
        await second.rollbackTransaction();
      }
    } finally {
      for (const runner of [first, second]) {
        if (runner.isTransactionActive) {
          await runner.rollbackTransaction();
        }
        await runner.release();
      }
    }
    expect(outcomes).toEqual(['committed', 'refused']);
    expect(
      await query('SELECT sum(amount_minor)::int AS owed FROM refunds WHERE booking_id = $1', [
        booking.id,
      ]),
    ).toEqual([{ owed: amount }]);
  });

  it('PAY-033: PostgreSQL refuses refunds beyond what was captured for the booking, whoever writes them', async () => {
    const { booking, refund } = await cancelledStay(5); // half refunded already
    const insert = (amount: number) =>
      h.dataSource.query(
        `INSERT INTO refunds (id, booking_id, booking_event_id, amount_minor, currency, status,
                              created_at, attempts, next_attempt_at, updated_at)
         SELECT gen_random_uuid(), $1, e.id, $2, 'GHS', 'requested', now(), 0, now(), now()
           FROM booking_events e
          WHERE e.booking_id = $1 AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.booking_event_id = e.id)
          LIMIT 1`,
        [booking.id, amount],
      );
    await expect(insert(total / 2 + 1)).rejects.toThrow(/refunds_within_capture|exceed/);
    await expect(
      h.dataSource.query('UPDATE refunds SET amount_minor = $2 WHERE id = $1', [
        refund.id,
        total + 1,
      ]),
    ).rejects.toThrow(/exceed/);
    // Up to the captured amount exactly is allowed.
    await insert(total / 2);
    expect(
      await query('SELECT sum(amount_minor)::int AS owed FROM refunds WHERE booking_id = $1', [
        booking.id,
      ]),
    ).toEqual([{ owed: total }]);
  });
});
