import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  OrganizationRole,
  PaymentCollection,
  PaymentState,
  ReconciliationReason,
  StayProgress,
  type CreateAmendmentRequest,
  type CreateCancellationRequest,
  type RecordStayProgressRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry, runWithConflictRetry } from '@/common/database/transaction';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { bookingFigures } from '@/modules/ledger/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import {
  StayCheck,
  StayPricer,
  StayUnits,
  checkStayDates,
  localDateAt,
  refundOutcome,
} from '@/modules/rates/public';
import { isAmendable } from '../domain/amendment';
import {
  cancellationTerms,
  type CancellationTerms,
  type CancellingSide,
} from '../domain/cancellation-terms';
import { StayHoldEntity, type BookingEntity } from '../infrastructure/booking.entities';
import {
  Allocations,
  BookingTransitions,
  HoldEndings,
  Reconciliation,
  bookingResource,
  unitUnavailable,
  bookingChanged,
} from './booking-support';
import { BookingRecords, type BookingRecord } from './booking-records';
import { STAY_RETRY_ATTEMPTS, bookableListing } from './quote-hold.use-cases';
import { Refunds } from './refunds';
import { LapsedClaims, ReservationEndings, ReservationNotices } from './reservation-support';

const CANCELLED_STATUS: Record<CancellingSide, BookingStatus> = {
  guest: BookingStatus.CancelledByGuest,
  organization: BookingStatus.CancelledByHost,
  platform: BookingStatus.CancelledByPlatform,
};

const CANCELLING_ACTOR: Record<CancellingSide, BookingActor> = {
  guest: BookingActor.Guest,
  organization: BookingActor.Organization,
  platform: BookingActor.Platform,
};

/** Whether the subject acts as the guest, for an organization, or for the platform. */
function sideOf(subject: UserSubject, booking: BookingEntity): CancellingSide {
  if (subject.userId === booking.guestUserId) {
    return 'guest';
  }
  const front = [OrganizationRole.Administrator, OrganizationRole.Agent] as readonly string[];
  const member = subject.memberships.some(
    (membership) =>
      (membership.organizationId === booking.organizationId ||
        membership.organizationId === booking.hostOrganizationId) &&
      front.includes(membership.role),
  );
  return member ? 'organization' : 'platform';
}

/**
 * PAY-056: what was paid and what is already owed back come from the
 * ledger, not the booking row; every refund owed counts, settled or not, so
 * a second refund can never draw on money a first one already took.
 */
async function termsFor(
  manager: EntityManager,
  booking: BookingEntity,
  side: CancellingSide,
  at: Date,
): Promise<CancellationTerms> {
  const figures = await bookingFigures(manager, booking.id, booking.currency);
  return cancellationTerms({
    side,
    tiers: booking.priceSnapshot.cancellationPolicy.tiers,
    arrival: booking.arrivalDate,
    timeZone: booking.timeZone,
    at,
    paidMinor: figures.paidMinor,
    refundedMinor: figures.refundOwedMinor,
    paymentVerified: booking.paymentState === PaymentState.Paid,
    collection: booking.collection,
  });
}

function staleUnless(booking: BookingEntity, expectedVersion: number): void {
  if (booking.version !== expectedVersion) {
    throw new AppError(ErrorCode.STALE_VERSION, 'The booking has changed since you read it.');
  }
}

async function lockedBooking(
  manager: EntityManager,
  transitions: BookingTransitions,
  bookingId: string,
): Promise<BookingEntity> {
  const booking = await transitions.find(manager, bookingId, { lock: true });
  if (!booking) {
    throw notFound('Booking');
  }
  return booking;
}

/**
 * `GET /bookings/{bookingId}/cancellation-terms`: what cancelling now would
 * refund, itemised, before anyone confirms (BOOK-035).
 */
@Injectable()
export class GetCancellationTermsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly transitions: BookingTransitions,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
  ): Promise<{ booking: BookingEntity; terms: CancellationTerms }> {
    return this.dataSource.transaction(async (manager) => {
      const booking = await this.transitions.find(manager, bookingId);
      if (!booking) {
        throw notFound('Booking');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.BookingCancel, bookingResource(booking));
      return {
        booking,
        terms: await termsFor(manager, booking, sideOf(actor, booking), this.clock.now()),
      };
    });
  }
}

/**
 * `POST /bookings/{bookingId}/cancellations`. The captured policy decides a
 * guest's refund (BOOK-034); the nights go back at once, whatever becomes of
 * the refund (BOOK-036); a payment still uncertain goes to reconciliation
 * and is never refunded on trust (BOOK-041).
 */
@Injectable()
export class CancelBookingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly holds: HoldEndings,
    private readonly reconciliation: Reconciliation,
    private readonly refunds: Refunds,
    private readonly notices: ReservationNotices,
    private readonly records: BookingRecords,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
    input: CreateCancellationRequest,
  ): Promise<BookingRecord> {
    return runSerializableWithRetry(
      this.dataSource,
      async (manager) => {
        const booking = await lockedBooking(manager, this.transitions, bookingId);
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.BookingCancel, bookingResource(booking));
        staleUnless(booking, input.expectedVersion);
        if (
          booking.status !== BookingStatus.PendingPayment &&
          booking.status !== BookingStatus.Requested &&
          booking.status !== BookingStatus.Confirmed
        ) {
          throw new AppError(
            ErrorCode.BOOKING_STATE_INVALID,
            `A booking that is ${booking.status} cannot be cancelled.`,
          );
        }
        const now = this.clock.now();
        const localDate = localDateAt(now, booking.timeZone);
        const side = sideOf(actor, booking);
        // BOOK-044: the listing organization answers a request; it does not
        // cancel one. The guest may withdraw it, and the platform may end it.
        if (booking.status === BookingStatus.Requested && side === 'organization') {
          throw new AppError(
            ErrorCode.BOOKING_STATE_INVALID,
            'This stay is still requested: decline the request instead of cancelling it.',
          );
        }
        if (side === 'guest' && localDate >= booking.departureDate) {
          throw new AppError(
            ErrorCode.CANCELLATION_NOT_PERMITTED,
            'The stay has ended: there is nothing left to cancel.',
          );
        }
        const terms = await termsFor(manager, booking, side, now);
        const uncertain = booking.paymentState === PaymentState.Processing;
        const refund = terms.refundableMinor;
        const eventId = randomUUID();
        const cancelled = await this.transitions.apply(manager, booking, {
          status: CANCELLED_STATUS[side],
          fields: {
            cancelledAt: now,
            cancelledBy: CANCELLING_ACTOR[side],
            cancelledByUserId: actor.userId,
            cancellationReason: input.reason,
            cancelledOn: localDate,
            refundedMinor: String(Number(booking.refundedMinor) + refund),
            paymentState:
              booking.paymentState === PaymentState.AwaitingPayment ||
              booking.paymentState === PaymentState.Failed
                ? PaymentState.NotTaken
                : booking.paymentState,
          },
          event: {
            id: eventId,
            type: BookingEventType.Cancelled,
            actor: CANCELLING_ACTOR[side],
            actorUserId: actor.userId,
            reason: input.reason,
            details: {
              localDate,
              refundableMinor: refund,
              tier: terms.tier,
              override: terms.override,
            },
          },
          at: now,
        });
        // BOOK-036: the nights go back now, in this transaction.
        await this.allocations.release(manager, { bookingId: booking.id }, now);
        const hold = await manager
          .getRepository(StayHoldEntity)
          .findOneOrFail({ where: { id: booking.holdId } });
        if (hold.status === HoldStatus.Active) {
          await this.holds.end(manager, hold, HoldStatus.Released, now);
        }
        await this.refunds.request(manager, booking, eventId, refund, now);
        if (uncertain) {
          await this.reconciliation.record(manager, {
            reason: ReconciliationReason.CancelledWithUncertainPayment,
            bookingId: booking.id,
            holdId: booking.holdId,
            note: 'Cancelled while the provider reported its payment as processing. Nothing was refunded.',
            at: now,
          });
        }
        await this.audit.record(
          {
            action: AuditAction.BookingStateChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: booking.organizationId,
            targetType: 'booking',
            targetId: booking.id,
            metadata: { from: booking.status, to: cancelled.status, refundableMinor: refund },
          },
          manager,
        );
        if (booking.status !== BookingStatus.PendingPayment) {
          await this.notices.cancelled(manager, cancelled, side);
        }
        return this.records.of(manager, cancelled);
      },
      { maxAttempts: STAY_RETRY_ATTEMPTS, refusal: bookingChanged },
    );
  }
}

/**
 * `POST /bookings/{bookingId}/amendments`: new dates for a stay that has
 * not begun (BOOK-029 to BOOK-031), by the guest.
 *
 * One transaction under the serialisation a new hold takes (BOOK-030): a
 * hold or request that has lapsed on the new nights stops holding them
 * first (INV-A5), the restrictions and the horizon are checked as they
 * stand, and then the booking's allocation is moved in one write. The
 * database takes the new nights before it gives back the old, and if any
 * cannot be had nothing changes (INV-A6). The old nights are never free
 * while the amendment is undecided: they go back when it commits, and not
 * at all if it fails. This is not a cancellation followed by a request.
 *
 * The new dates are priced as a new stay, under the cancellation policy the
 * booking captured. The new snapshot replaces the booking's, and the event
 * keeps both, so every snapshot the booking has had survives in its
 * append-only history with the difference between them (BOOK-031).
 *
 * A free reservation (ADR-0010, CR-001) may be amended while requested or
 * confirmed. It owes nothing either way, so a dearer stay is not refused:
 * the difference is recorded, not collected. A request keeps its deadline,
 * and the listing organization is told its dates changed. A request whose
 * deadline has passed has expired, as an answer would find it (BOOK-045).
 *
 * The dormant guest-payment path is unchanged, and exists only for a
 * booking made while `FEATURE_GUEST_PAYMENTS` was on: a confirmed stay
 * that now costs more than was paid is refused, and one that costs less
 * refunds the difference as the captured policy would refund those nights
 * today.
 */
@Injectable()
export class AmendBookingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly listings: ListingDirectory,
    private readonly units: StayUnits,
    private readonly check: StayCheck,
    private readonly pricer: StayPricer,
    private readonly claims: LapsedClaims,
    private readonly endings: ReservationEndings,
    private readonly notices: ReservationNotices,
    private readonly refunds: Refunds,
    private readonly records: BookingRecords,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
    input: CreateAmendmentRequest,
  ): Promise<BookingRecord> {
    const outcome = await runSerializableWithRetry(
      this.dataSource,
      async (manager) => this.amend(manager, subject, bookingId, input),
      { maxAttempts: STAY_RETRY_ATTEMPTS, refusal: unitUnavailable },
    );
    if (outcome.kind === 'expired') {
      throw new AppError(
        ErrorCode.RESERVATION_EXPIRED,
        'The request was not answered before its deadline: it has expired and its nights were released.',
      );
    }
    return outcome.record;
  }

  private async amend(
    manager: EntityManager,
    subject: UserSubject,
    bookingId: string,
    input: CreateAmendmentRequest,
  ): Promise<{ kind: 'amended'; record: BookingRecord } | { kind: 'expired' }> {
    const booking = await lockedBooking(manager, this.transitions, bookingId);
    const actor = await withCurrentMemberships(manager, subject);
    this.authorization.ensure(actor, Action.BookingAmend, bookingResource(booking));
    staleUnless(booking, input.expectedVersion);
    const now = this.clock.now();
    // BOOK-045: a request past its deadline has expired, whoever finds it.
    if (await this.endings.expire(manager, booking, now)) {
      return { kind: 'expired' };
    }
    const free = booking.collection === PaymentCollection.OffPlatform;
    if (!isAmendable(booking, localDateAt(now, booking.timeZone))) {
      throw new AppError(
        ErrorCode.BOOKING_STATE_INVALID,
        free
          ? 'Only a requested or confirmed stay that has not begun can have its dates changed.'
          : 'Only a confirmed stay that has not begun can have its dates changed.',
      );
    }
    if (input.arrival === booking.arrivalDate && input.departure === booking.departureDate) {
      throw validationFailed([
        { field: 'departure', rule: 'changed', message: 'Those are the dates already booked.' },
      ]);
    }
    // New nights are had only as a new hold would have them: from a short
    // stay still on sale, on a unit still in use.
    if (!(await bookableListing(manager, this.listings, booking.listingId))) {
      throw unitUnavailable();
    }
    const unit = this.units.sellable(await this.units.get(manager, booking.unitId));
    if (unit.archived) {
      throw unitUnavailable();
    }
    checkStayDates(input, this.units.today(unit, now));
    const stay = { arrival: input.arrival, departure: input.departure };
    await this.claims.releaseLapsed(manager, { now, unitId: unit.id, stay });
    await this.check.ensure(manager, unit, stay, now, false);
    const { snapshot } = await this.pricer.price(manager, unit, {
      ...stay,
      guests: booking.guests,
    });
    if (snapshot.currency !== booking.currency) {
      throw new AppError(ErrorCode.CONFLICT, 'Those dates are priced in another currency.');
    }
    const total = snapshot.total.amountMinor;
    const previousTotal = Number(booking.totalMinor);
    const refund = free ? 0 : await this.dormantRefund(manager, booking, total, now);
    // INV-A6: the allocation moves first. A refusal here leaves everything as it was.
    await this.allocations.move(manager, booking.id, stay);
    const priceSnapshot = {
      ...snapshot,
      cancellationPolicy: booking.priceSnapshot.cancellationPolicy,
    };
    const eventId = randomUUID();
    const amended = await this.transitions.apply(manager, booking, {
      fields: {
        arrivalDate: stay.arrival,
        departureDate: stay.departure,
        totalMinor: String(total),
        priceSnapshot,
        refundedMinor: String(Number(booking.refundedMinor) + refund),
      },
      event: {
        id: eventId,
        type: BookingEventType.Amended,
        actor: BookingActor.Guest,
        actorUserId: actor.userId,
        reason: 'The guest changed the dates.',
        // BOOK-029, BOOK-031: the change, the difference, what it led to, and
        // both snapshots, in a record that is never updated or deleted.
        details: {
          from: { arrival: booking.arrivalDate, departure: booking.departureDate },
          to: stay,
          previousTotalMinor: previousTotal,
          totalMinor: total,
          differenceMinor: total - previousTotal,
          resultingAction: refund > 0 ? 'refund' : 'none',
          refundableMinor: refund,
          previousSnapshot: booking.priceSnapshot,
          snapshot: priceSnapshot,
        },
      },
      at: now,
    });
    await this.refunds.request(manager, booking, eventId, refund, now);
    await this.audit.record(
      {
        action: AuditAction.BookingStateChanged,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: booking.organizationId,
        targetType: 'booking',
        targetId: booking.id,
        metadata: { amended: true, refundableMinor: refund },
      },
      manager,
    );
    if (free) {
      await this.notices.amended(manager, amended);
    }
    return { kind: 'amended', record: await this.records.of(manager, amended) };
  }

  /**
   * The dormant path's money (ADR-0010). PAY-056: what the guest has paid
   * and not been owed back, from the ledger. A dearer stay waits for a way
   * to take the difference; a cheaper one refunds it by the captured policy.
   */
  private async dormantRefund(
    manager: EntityManager,
    booking: BookingEntity,
    total: number,
    now: Date,
  ): Promise<number> {
    const figures = await bookingFigures(manager, booking.id, booking.currency);
    const paidNet = figures.paidMinor - figures.refundOwedMinor;
    if (total > paidNet) {
      throw new AppError(
        ErrorCode.AMENDMENT_REQUIRES_PAYMENT,
        'Those dates cost more than was paid. Taking the difference is not available yet.',
      );
    }
    return total < paidNet
      ? refundOutcome({
          tiers: booking.priceSnapshot.cancellationPolicy.tiers,
          arrival: booking.arrivalDate,
          timeZone: booking.timeZone,
          at: now,
          paidMinor: paidNet - total,
        }).refundableMinor
      : 0;
  }
}

const PROGRESS: Record<
  StayProgress,
  { from: BookingStatus; to: BookingStatus; type: BookingEventType; needsArrival: boolean }
> = {
  [StayProgress.InStay]: {
    from: BookingStatus.Confirmed,
    to: BookingStatus.InStay,
    type: BookingEventType.StayStarted,
    needsArrival: true,
  },
  [StayProgress.NoShow]: {
    from: BookingStatus.Confirmed,
    to: BookingStatus.NoShow,
    type: BookingEventType.NoShow,
    needsArrival: true,
  },
  [StayProgress.Completed]: {
    from: BookingStatus.InStay,
    to: BookingStatus.Completed,
    type: BookingEventType.StayCompleted,
    needsArrival: true,
  },
};

/**
 * `POST /bookings/{bookingId}/stay-progress`: the front desk records the
 * guest arriving, not arriving, or leaving (BOOK-024, BOOK-027). Never
 * before the arrival date on the property's clock.
 */
@Injectable()
export class RecordStayProgressUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly transitions: BookingTransitions,
    private readonly records: BookingRecords,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
    input: RecordStayProgressRequest,
  ): Promise<BookingRecord> {
    return runWithConflictRetry(
      this.dataSource,
      async (manager) => {
        const booking = await lockedBooking(manager, this.transitions, bookingId);
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.BookingRecordStay, bookingResource(booking));
        staleUnless(booking, input.expectedVersion);
        const move = PROGRESS[input.status];
        if (booking.status !== move.from) {
          throw new AppError(
            ErrorCode.BOOKING_STATE_INVALID,
            `A booking that is ${booking.status} cannot become ${move.to}.`,
          );
        }
        const now = this.clock.now();
        if (move.needsArrival && localDateAt(now, booking.timeZone) < booking.arrivalDate) {
          throw new AppError(
            ErrorCode.BOOKING_STATE_INVALID,
            'The stay has not begun: it is not yet the arrival date at the property.',
          );
        }
        const next = await this.transitions.apply(manager, booking, {
          status: move.to,
          event: {
            type: move.type,
            // Only a front desk may record a stay, so it is always the organization.
            actor: BookingActor.Organization,
            actorUserId: actor.userId,
            reason: `Recorded by the front desk: ${input.status}.`,
          },
          at: now,
        });
        await this.audit.record(
          {
            action: AuditAction.BookingStateChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: booking.organizationId,
            targetType: 'booking',
            targetId: booking.id,
            metadata: { from: booking.status, to: move.to },
          },
          manager,
        );
        return this.records.of(manager, next);
      },
      { refusal: bookingChanged },
    );
  }
}
