import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  FinanceAlertKind,
  ReconciliationReason,
  RefundStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { FinanceAlerts } from '@/modules/ledger/public';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
  type RefundSubmission,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import {
  PaymentEventEntity,
  PaymentIntentEntity,
  RefundEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';
import { StayPostings } from './stay-postings';

/** After this many failed submissions finance is told, and retrying goes on (PAY-035). */
export const REFUND_ALERT_AFTER_ATTEMPTS = 3;
/** After this many the platform stops on its own and finance settles it by hand. */
export const REFUND_MAX_ATTEMPTS = 8;

/** One minute after the first failure, doubling, never more than an hour. */
export function refundBackoffMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 3_600_000);
}

export interface RefundEventResult {
  readonly outcome: PaymentEventEntity['outcome'];
  readonly bookingId: string | null;
  readonly reconcile?: { readonly reason: ReconciliationReason; readonly note: string };
}

/**
 * A refund from being owed to being settled (PAY-032 to PAY-035, INV-B7).
 * Owed when a cancellation or an amendment decides it, and posted then.
 * Submitted to the provider by a job, under the refund's id as the
 * provider's idempotency key, so a retry or a second worker never refunds
 * twice. Settled only by the provider's verified event. A failure is
 * retried with backoff, raised to finance after a threshold, and handed to
 * finance when the platform stops: never dropped.
 */
@Injectable()
export class Refunds {
  private readonly logger = new Logger(Refunds.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly postings: StayPostings,
    private readonly alerts: FinanceAlerts,
  ) {}

  /**
   * BOOK-034, PAY-032: owed, in the transaction that decided it. One per
   * booking event by unique constraint; never beyond what was captured, by
   * the database's `refunds_within_capture` (PAY-033).
   */
  async request(
    manager: EntityManager,
    booking: BookingEntity,
    bookingEventId: string,
    amountMinor: number,
    at: Date,
  ): Promise<RefundEntity | null> {
    if (amountMinor <= 0) {
      return null;
    }
    const refunds = manager.getRepository(RefundEntity);
    const refund = refunds.create({
      id: randomUUID(),
      bookingId: booking.id,
      bookingEventId,
      amountMinor: String(amountMinor),
      currency: booking.currency,
      status: RefundStatus.Requested,
      createdAt: at,
      attempts: 0,
      nextAttemptAt: at,
      providerReference: null,
      failureCode: null,
      settledAt: null,
      updatedAt: at,
    });
    await refunds.insert(refund);
    const posted = await this.postings.refundOwed(manager, booking, refund);
    if (!posted) {
      await this.handToFinance(manager, refund, 'not_held', at, booking.reference);
      return { ...refund, status: RefundStatus.ManualSettlementRequired, nextAttemptAt: null };
    }
    return refund;
  }

  /** Every refund due now, submitted once each. What the job runs. */
  async submitDue(limit = 20): Promise<{ examined: number; affected: number }> {
    const due = await this.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM refunds
        WHERE status IN ('requested', 'failed') AND next_attempt_at <= $1
        ORDER BY next_attempt_at, id LIMIT $2`,
      [this.clock.now(), limit],
    );
    let affected = 0;
    for (const { id } of due) {
      if (await this.submit(id)) {
        affected += 1;
      }
    }
    return { examined: due.length, affected };
  }

  /**
   * One submission. The row is claimed with SKIP LOCKED, so a refund another
   * worker holds is left to it; whichever submits moves it out of the due
   * set before letting go. True when this call submitted it.
   */
  submit(refundId: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const claimed = await manager.query<unknown[]>(
        `SELECT id FROM refunds
          WHERE id = $1 AND status IN ('requested', 'failed') AND next_attempt_at <= $2
          FOR UPDATE SKIP LOCKED`,
        [refundId, now],
      );
      if (claimed.length === 0) {
        return false;
      }
      const refund = await manager.getRepository(RefundEntity).findOneByOrFail({ id: refundId });
      const intent = await manager
        .getRepository(PaymentIntentEntity)
        .findOneBy({ bookingId: refund.bookingId });
      // PAY-032: only against a capture the ledger holds as verified.
      if (!intent || !(await this.capturedEnough(manager, refund))) {
        await this.handToFinance(manager, refund, 'no_verified_capture', now);
        return true;
      }
      let submission: RefundSubmission;
      try {
        submission = await this.gateway.requestRefund({
          refundId: refund.id,
          paymentReference: intent.providerReference,
          amountMinor: Number(refund.amountMinor),
          currency: refund.currency,
        });
      } catch (error) {
        this.logger.warn(
          `Refund ${refund.id} submission failed: ${error instanceof Error ? error.name : 'unknown'}`,
        );
        submission = { accepted: false, code: 'provider_unreachable', retryable: true };
      }
      const attempts = refund.attempts + 1;
      if (submission.accepted) {
        await manager.getRepository(RefundEntity).update(
          { id: refund.id },
          {
            status: RefundStatus.Processing,
            attempts,
            providerReference: submission.providerReference,
            nextAttemptAt: null,
            failureCode: null,
            updatedAt: now,
          },
        );
        return true;
      }
      await this.failed(
        manager,
        { ...refund, attempts },
        submission.code,
        now,
        submission.retryable,
      );
      return true;
    });
  }

  /**
   * A provider's verified refund outcome (INV-B7). Success settles the
   * refund once and posts it; a failure puts it back in line for another
   * attempt. Neither overrides a settlement already recorded.
   */
  async applyEvent(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<RefundEventResult> {
    const refunds = manager.getRepository(RefundEntity);
    const refund = await refunds.findOne({
      where: { providerReference: event.providerReference },
      lock: { mode: 'pessimistic_write' },
    });
    if (!refund) {
      return {
        outcome: 'reconciliation',
        bookingId: null,
        reconcile: {
          reason: ReconciliationReason.UnmatchedRefund,
          note: 'The provider reported a refund the platform did not ask for.',
        },
      };
    }
    if (refund.status === RefundStatus.Settled) {
      return { outcome: 'ignored', bookingId: refund.bookingId };
    }
    if (event.type === 'refund.succeeded') {
      if (event.amountMinor !== Number(refund.amountMinor) || event.currency !== refund.currency) {
        return {
          outcome: 'reconciliation',
          bookingId: refund.bookingId,
          reconcile: {
            reason: ReconciliationReason.AmountMismatch,
            note: 'The provider refunded an amount other than the one asked for. Nothing was settled.',
          },
        };
      }
      await refunds.update(
        { id: refund.id },
        {
          status: RefundStatus.Settled,
          settledAt: event.occurredAt,
          nextAttemptAt: null,
          failureCode: null,
          updatedAt: now,
        },
      );
      await this.postings.refundSettled(manager, refund, event);
      return { outcome: 'recorded', bookingId: refund.bookingId };
    }
    if (refund.status !== RefundStatus.Processing) {
      return { outcome: 'ignored', bookingId: refund.bookingId };
    }
    await this.failed(manager, refund, 'provider_reported_failure', now, true);
    return { outcome: 'recorded', bookingId: refund.bookingId };
  }

  /** Whether the ledger holds verified captures for the booking covering every refund submitted with this one. */
  private async capturedEnough(manager: EntityManager, refund: RefundEntity): Promise<boolean> {
    const [row] = await manager.query<Array<{ captured: string; submitted: string }>>(
      `SELECT
         (SELECT coalesce(sum(l.amount_minor), 0) FROM ledger_postings p
            JOIN ledger_lines l ON l.posting_id = p.id
           WHERE p.booking_id = $1 AND p.currency = $2 AND p.kind = 'payment_captured'
             AND l.amount_minor > 0)::text AS captured,
         (SELECT coalesce(sum(amount_minor), 0) FROM refunds
           WHERE booking_id = $1 AND currency = $2 AND status IN ('processing', 'settled')
             AND id <> $3)::text AS submitted`,
      [refund.bookingId, refund.currency, refund.id],
    );
    return BigInt(row!.captured) >= BigInt(row!.submitted) + BigInt(refund.amountMinor);
  }

  /** `attempts` counts the one that just failed. */
  private async failed(
    manager: EntityManager,
    refund: RefundEntity,
    code: string,
    now: Date,
    retryable: boolean,
  ): Promise<void> {
    if (!retryable || refund.attempts >= REFUND_MAX_ATTEMPTS) {
      await manager
        .getRepository(RefundEntity)
        .update({ id: refund.id }, { attempts: refund.attempts });
      await this.handToFinance(manager, refund, code, now);
      return;
    }
    await manager.getRepository(RefundEntity).update(
      { id: refund.id },
      {
        status: RefundStatus.Failed,
        attempts: refund.attempts,
        failureCode: code,
        nextAttemptAt: new Date(now.getTime() + refundBackoffMs(refund.attempts)),
        updatedAt: now,
      },
    );
    if (refund.attempts >= REFUND_ALERT_AFTER_ATTEMPTS) {
      await this.alerts.raise(manager, {
        kind: FinanceAlertKind.RefundRetrying,
        subjectType: 'refund',
        subjectId: refund.id,
        dedupeKey: `refund_retrying:${refund.id}`,
        summary: `A refund has failed ${refund.attempts} times and is still being retried.`,
        details: { bookingId: refund.bookingId, failureCode: code, attempts: refund.attempts },
      });
    }
  }

  private async handToFinance(
    manager: EntityManager,
    refund: RefundEntity,
    code: string,
    now: Date,
    reference?: string,
  ): Promise<void> {
    await manager.getRepository(RefundEntity).update(
      { id: refund.id },
      {
        status: RefundStatus.ManualSettlementRequired,
        failureCode: code,
        nextAttemptAt: null,
        updatedAt: now,
      },
    );
    await this.alerts.raise(manager, {
      kind: FinanceAlertKind.RefundManualSettlement,
      subjectType: 'refund',
      subjectId: refund.id,
      dedupeKey: `refund_manual_settlement:${refund.id}`,
      summary: `A refund${reference ? ` for booking ${reference}` : ''} needs settling by hand: ${code}.`,
      details: {
        bookingId: refund.bookingId,
        amountMinor: Number(refund.amountMinor),
        currency: refund.currency,
        failureCode: code,
        attempts: refund.attempts,
      },
    });
  }
}
