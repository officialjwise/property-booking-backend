import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  HoldStatus,
  PaymentIntentStatus,
  PaymentState,
  ReconciliationReason,
  type ReconciliationReason as Reason,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { notFound } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { StayCheck, StayUnits, localDateAt } from '@/modules/rates/public';
import {
  PaymentEventRouter,
  PaymentInbox,
  SANDBOX_PROVIDER,
  SandboxPaymentGateway,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import {
  PaymentEventEntity,
  PaymentIntentEntity,
  StayHoldEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';
import { IdentityEvent } from '@/modules/identity/public';
import { OutboxService } from '@/modules/outbox/public';
import { Allocations, BookingTransitions, HoldEndings, Reconciliation } from './booking-support';
import { STAY_RETRY_ATTEMPTS, ensureGuestPaymentsEnabled } from './quote-hold.use-cases';
import { Refunds } from './refunds';
import { StayPostings } from './stay-postings';

export type PaymentEventOutcome = PaymentEventEntity['outcome'];

export interface PaymentEventReceipt {
  readonly eventId: string | null;
  readonly outcome: PaymentEventOutcome | 'pending';
  /** True when this delivery repeats an event already received: it had no effect. */
  readonly duplicate: boolean;
}

function isDuplicateDelivery(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: unknown; constraint?: unknown } } | null)
    ?.driverError;
  return driverError?.code === '23505' && driverError.constraint === 'payment_events_once';
}

/**
 * A payment provider's event, verified and applied once (BOOK-019 to
 * BOOK-021). Only a `payment.succeeded` for a booking still waiting, for its
 * exact total, while its hold still holds, confirms it: the hold's
 * allocation becomes the booking's in the same transaction. Anything else
 * changes no booking it should not, and money that cannot become a stay goes
 * to reconciliation (BOOK-013, INV-B5).
 */
@Injectable()
export class ReceivePaymentEventUseCase implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly inbox: PaymentInbox,
    private readonly router: PaymentEventRouter,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly holds: HoldEndings,
    private readonly reconciliation: Reconciliation,
    private readonly units: StayUnits,
    private readonly check: StayCheck,
    private readonly postings: StayPostings,
    private readonly refunds: Refunds,
  ) {}

  /**
   * Every event no other module claims comes here, as every event did
   * before listing fees: a booking's, or one to reconcile.
   */
  onModuleInit(): void {
    this.router.otherwise((inboxId) => this.processInbox(inboxId));
  }

  async processInbox(inboxId: string): Promise<PaymentEventReceipt> {
    return this.process(await this.inbox.event(inboxId));
  }

  async process(event: VerifiedPaymentEvent): Promise<PaymentEventReceipt> {
    try {
      return await runSerializableWithRetry(
        this.dataSource,
        (manager) => this.apply(manager, event),
        { maxAttempts: STAY_RETRY_ATTEMPTS },
      );
    } catch (error) {
      if (!isDuplicateDelivery(error)) {
        throw error;
      }
      // The same event, delivered twice at once: the first landed.
      const first = await this.dataSource
        .getRepository(PaymentEventEntity)
        .findOneOrFail({ where: { provider: event.provider, providerEventId: event.id } });
      return { eventId: first.id, outcome: first.outcome, duplicate: true };
    }
  }

  private async apply(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
  ): Promise<PaymentEventReceipt> {
    const events = manager.getRepository(PaymentEventEntity);
    const seen = await events.findOne({
      where: { provider: event.provider, providerEventId: event.id },
    });
    if (seen) {
      return { eventId: seen.id, outcome: seen.outcome, duplicate: true };
    }
    const now = this.clock.now();
    const eventId = randomUUID();
    if (event.type === 'refund.succeeded' || event.type === 'refund.failed') {
      return this.applyRefund(manager, event, eventId, now);
    }
    const intents = manager.getRepository(PaymentIntentEntity);
    const intent = await intents.findOne({
      where: { provider: event.provider, providerReference: event.providerReference },
    });
    let outcome: PaymentEventOutcome = 'ignored';
    let reconcile: { reason: Reason; note: string; booking?: BookingEntity } | null = null;
    const booking = intent
      ? await this.transitions.find(manager, intent.bookingId, { lock: true })
      : null;
    if (!intent || !booking) {
      outcome = 'reconciliation';
      reconcile = {
        reason: ReconciliationReason.UnmatchedPayment,
        note: 'The provider reference has no matching booking.',
      };
    } else if (
      booking.status === BookingStatus.PendingPayment &&
      (await this.isOlder(manager, event))
    ) {
      if (event.type === 'payment.succeeded') {
        outcome = 'reconciliation';
        reconcile = {
          reason: ReconciliationReason.OlderCapture,
          note: 'A capture predates the latest known payment state.',
          booking,
        };
      }
    } else {
      if (event.type === 'payment.succeeded') {
        const result = await this.succeeded(manager, booking, event, now);
        outcome = result.outcome;
        reconcile = result.reconcile ? { ...result.reconcile, booking } : null;
        if (
          outcome === 'confirmed' ||
          result.reconcile?.reason === ReconciliationReason.RestrictionFailedAtConfirmation
        ) {
          await intents.update(
            { id: intent.id },
            { status: PaymentIntentStatus.Succeeded, updatedAt: now },
          );
        }
      } else if (booking.status === BookingStatus.PendingPayment) {
        // Recorded only while nothing newer is known: a late `processing`
        // never overwrites a success (INV-B4).
        const state =
          event.type === 'payment.processing' ? PaymentState.Processing : PaymentState.Failed;
        await this.transitions.apply(manager, booking, {
          fields: { paymentState: state },
          at: now,
        });
        await intents.update(
          { id: intent.id },
          {
            status:
              event.type === 'payment.processing'
                ? PaymentIntentStatus.Processing
                : PaymentIntentStatus.Failed,
            updatedAt: now,
          },
        );
        outcome = 'recorded';
      }
    }
    await events.insert({
      id: eventId,
      provider: event.provider,
      providerEventId: event.id,
      type: event.type,
      providerReference: event.providerReference,
      amountMinor: String(event.amountMinor),
      currency: event.currency,
      occurredAt: event.occurredAt,
      receivedAt: now,
      bookingId: booking?.id ?? null,
      outcome,
    });
    // INV-B, PAY-028: a verified capture is money the provider holds for the
    // guest, posted once per provider event in this transaction, whatever
    // became of the booking. Confirmation earns it out (PAY-038).
    if (event.type === 'payment.succeeded') {
      await this.postings.capture(manager, event, booking?.id ?? null);
      if (outcome === 'confirmed' && booking) {
        await this.postings.accrueCommission(manager, booking, event);
      }
    }
    if (reconcile) {
      await this.reconciliation.record(manager, {
        reason: reconcile.reason,
        bookingId: reconcile.booking?.id,
        holdId: reconcile.booking?.holdId,
        paymentEventId: eventId,
        amountMinor: event.amountMinor,
        currency: event.currency,
        note: reconcile.note,
        at: now,
      });
    }
    if (reconcile?.reason === ReconciliationReason.PaymentAfterHoldEnded && booking) {
      await this.outbox.publish(
        {
          aggregateType: 'user',
          aggregateId: booking.guestUserId,
          eventType: IdentityEvent.LatePaymentNotice,
          payload: { bookingId: booking.id, reference: booking.reference },
        },
        manager,
      );
    }
    return { eventId, outcome, duplicate: false };
  }

  /** INV-B7: a provider's refund outcome, recorded once like any other event. */
  private async applyRefund(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
    eventId: string,
    now: Date,
  ): Promise<PaymentEventReceipt> {
    const result = await this.refunds.applyEvent(manager, event, now);
    await manager.getRepository(PaymentEventEntity).insert({
      id: eventId,
      provider: event.provider,
      providerEventId: event.id,
      type: event.type,
      providerReference: event.providerReference,
      amountMinor: String(event.amountMinor),
      currency: event.currency,
      occurredAt: event.occurredAt,
      receivedAt: now,
      bookingId: result.bookingId,
      outcome: result.outcome,
    });
    if (result.reconcile) {
      await this.reconciliation.record(manager, {
        reason: result.reconcile.reason,
        bookingId: result.bookingId ?? undefined,
        paymentEventId: eventId,
        amountMinor: event.amountMinor,
        currency: event.currency,
        note: result.reconcile.note,
        at: now,
      });
    }
    return { eventId, outcome: result.outcome, duplicate: false };
  }

  /** Reuse the Phase 6 event history, including events recorded before the inbox existed.
   * On equal provider timestamps, success supersedes failure, which supersedes processing. */
  private async isOlder(manager: EntityManager, event: VerifiedPaymentEvent): Promise<boolean> {
    const prior = await manager.query<unknown[]>(
      `SELECT 1 FROM payment_events
      WHERE provider=$1 AND provider_reference=$2 AND outcome IN ('recorded','confirmed')
        AND (occurred_at, CASE type WHEN 'payment.succeeded' THEN 3 WHEN 'payment.failed' THEN 2 ELSE 1 END)
            > ($3::timestamptz, $4::integer) LIMIT 1`,
      [
        event.provider,
        event.providerReference,
        event.occurredAt,
        event.type === 'payment.succeeded' ? 3 : event.type === 'payment.failed' ? 2 : 1,
      ],
    );
    return prior.length > 0;
  }

  private async succeeded(
    manager: EntityManager,
    booking: BookingEntity,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<{
    outcome: PaymentEventOutcome;
    reconcile?: { reason: Reason; note: string };
  }> {
    if (booking.status !== BookingStatus.PendingPayment) {
      const lapsed =
        booking.cancelledBy === BookingActor.System && booking.paymentState !== PaymentState.Paid;
      return {
        outcome: 'reconciliation',
        reconcile: lapsed
          ? {
              reason: ReconciliationReason.PaymentAfterHoldEnded,
              note: 'A payment arrived after the booking’s hold had lapsed. No booking was made of it.',
            }
          : {
              reason: ReconciliationReason.PaymentForEndedBooking,
              note: `A payment arrived for a booking that was ${booking.status}.`,
            },
      };
    }
    if (event.amountMinor !== Number(booking.totalMinor) || event.currency !== booking.currency) {
      return {
        outcome: 'reconciliation',
        reconcile: {
          reason: ReconciliationReason.AmountMismatch,
          note: 'The verified amount is not the booking’s total. The booking was not confirmed.',
        },
      };
    }
    const holds = manager.getRepository(StayHoldEntity);
    const hold = await holds.findOneOrFail({
      where: { id: booking.holdId },
      lock: { mode: 'pessimistic_write' },
    });
    if (hold.status !== HoldStatus.Active || hold.expiresAt <= now) {
      // BOOK-013, INV-B5: an ended hold is never revived by money. Ending it
      // now also cancels the booking that waited on it.
      if (hold.status === HoldStatus.Active) {
        await this.holds.end(manager, hold, HoldStatus.Expired, now);
      }
      return {
        outcome: 'reconciliation',
        reconcile: {
          reason: ReconciliationReason.PaymentAfterHoldEnded,
          note: 'A payment arrived after the booking’s hold had lapsed. No booking was made of it.',
        },
      };
    }
    // RATE-030: the restrictions once more, at confirmation.
    const unit = this.units.sellable(await this.units.get(manager, booking.unitId));
    const stay = { arrival: booking.arrivalDate, departure: booking.departureDate };
    const problems = await this.check.problems(manager, unit, stay, now, false);
    if (problems.length > 0) {
      await holds.update(
        { id: hold.id, status: HoldStatus.Active },
        { status: HoldStatus.Released, endedAt: now },
      );
      await this.allocations.release(manager, { holdId: hold.id }, now);
      await this.transitions.apply(manager, booking, {
        status: BookingStatus.CancelledByPlatform,
        fields: {
          paymentState: PaymentState.Paid,
          paidMinor: String(event.amountMinor),
          cancelledAt: now,
          cancelledBy: BookingActor.System,
          cancelledByUserId: null,
          cancellationReason: 'The stay broke a restriction by the time its payment arrived.',
          cancelledOn: localDateAt(now, booking.timeZone),
        },
        event: {
          type: BookingEventType.Cancelled,
          actor: BookingActor.System,
          actorUserId: null,
          reason: 'The stay broke a restriction by the time its payment arrived.',
          details: { restrictions: problems.map((problem) => problem.code) },
        },
        at: now,
      });
      return {
        outcome: 'reconciliation',
        reconcile: {
          reason: ReconciliationReason.RestrictionFailedAtConfirmation,
          note: `Paid, but the stay now breaks ${problems.map((problem) => problem.code).join(', ')}.`,
        },
      };
    }
    // BOOK-021: the hold's allocation becomes the booking's in this
    // transaction; at no moment are the nights unclaimed.
    await holds.update(
      { id: hold.id, status: HoldStatus.Active },
      { status: HoldStatus.Converted, endedAt: now },
    );
    await this.allocations.book(manager, hold.id, booking.id);
    await this.transitions.apply(manager, booking, {
      status: BookingStatus.Confirmed,
      fields: {
        paymentState: PaymentState.Paid,
        paidMinor: String(event.amountMinor),
        confirmedAt: now,
      },
      event: {
        type: BookingEventType.Confirmed,
        actor: BookingActor.PaymentProvider,
        actorUserId: null,
        reason: 'The payment was verified by the provider.',
        details: { provider: event.provider, providerEventId: event.id },
      },
      at: now,
    });
    await this.audit.record(
      {
        action: AuditAction.BookingStateChanged,
        actorType: 'system',
        organizationId: booking.organizationId,
        targetType: 'booking',
        targetId: booking.id,
        metadata: { from: booking.status, to: BookingStatus.Confirmed },
      },
      manager,
    );
    return { outcome: 'confirmed' };
  }
}

/**
 * `POST /sandbox-payments/{providerReference}/outcomes`: what the sandbox's
 * checkout page would do when the guest pays. It signs an event and hands
 * it to the same webhook path a provider's delivery takes, which is the only
 * thing that confirms a booking. There is no such route for a real provider.
 */
@Injectable()
export class CompleteSandboxPaymentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly inbox: PaymentInbox,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly transitions: BookingTransitions,
    private readonly sandbox: SandboxPaymentGateway,
    private readonly receiver: ReceivePaymentEventUseCase,
  ) {}

  async execute(
    subject: UserSubject,
    providerReference: string,
    outcome: 'processing' | 'succeeded' | 'failed' | 'timeout',
  ): Promise<PaymentEventReceipt> {
    ensureGuestPaymentsEnabled(this.config);
    if (
      this.config.payments.provider !== SANDBOX_PROVIDER ||
      !/^[A-Za-z0-9_-]{1,200}$/.test(providerReference)
    ) {
      throw notFound('Sandbox payment');
    }
    const intent = await this.dataSource.getRepository(PaymentIntentEntity).findOne({
      where: { provider: SANDBOX_PROVIDER, providerReference },
    });
    const booking = intent
      ? await this.transitions.find(this.dataSource.manager, intent.bookingId)
      : null;
    if (!intent || !booking) {
      throw notFound('Sandbox payment');
    }
    this.authorization.ensure(subject, Action.BookingCreate, {
      type: 'user',
      id: booking.guestUserId,
    });
    const delivery = await this.sandbox.report(
      providerReference,
      Number(intent.amountMinor),
      intent.currency,
      outcome === 'timeout' ? 'succeeded' : outcome,
    );
    // Simulate a provider capture whose notification never reaches the platform.
    if (outcome === 'timeout') return { eventId: null, outcome: 'pending', duplicate: false };
    const accepted = await this.inbox.accept(delivery.raw, delivery.signature);
    // Interactive sandbox checkout returns the result. The provider webhook itself only acknowledges.
    return this.receiver.processInbox(accepted.inboxId);
  }
}
