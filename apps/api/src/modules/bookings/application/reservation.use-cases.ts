import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  ReservationDecision,
  type CreateReservationDecisionRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { StayCheck, StayUnits } from '@/modules/rates/public';
import type { BookingEntity } from '../infrastructure/booking.entities';
import {
  Allocations,
  BookingTransitions,
  bookingChanged,
  bookingResource,
} from './booking-support';
import { BookingRecords, type BookingRecord } from './booking-records';
import { STAY_RETRY_ATTEMPTS } from './quote-hold.use-cases';
import { ReservationEndings, ReservationNotices } from './reservation-support';

/**
 * `POST /bookings/{bookingId}/decisions`: the organization that listed the
 * stay accepts or declines a requested reservation, through a member of its
 * front desk (BOOK-044). The decision is one version of the booking, with
 * its event, its audit record and the guest's notice, in one transaction.
 *
 * An answer after the deadline decides nothing. The request has expired,
 * whether or not the sweeper has seen it yet, so this ends it, commits that,
 * and refuses with `RESERVATION_EXPIRED` (BOOK-045). Its nights are already
 * someone else's to take.
 *
 * Accepting confirms the stay. RATE-030 re-checks the restrictions at
 * confirmation, so a stay the unit's calendar no longer allows is refused
 * and stays requested, for the organization to decline. The nights need no
 * check: the request has held them since it was made.
 */
@Injectable()
export class DecideReservationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly units: StayUnits,
    private readonly check: StayCheck,
    private readonly endings: ReservationEndings,
    private readonly notices: ReservationNotices,
    private readonly records: BookingRecords,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
    input: CreateReservationDecisionRequest,
  ): Promise<BookingRecord> {
    const reason = input.reason?.trim();
    if (input.decision === ReservationDecision.Decline && !reason) {
      throw validationFailed([
        { field: 'reason', rule: 'required', message: 'Say why the request is declined.' },
      ]);
    }
    if (input.decision === ReservationDecision.Accept && input.reason !== undefined) {
      throw validationFailed([
        { field: 'reason', rule: 'absent', message: 'A reason is given only to decline.' },
      ]);
    }
    const outcome = await runSerializableWithRetry(
      this.dataSource,
      async (manager) =>
        this.decide(
          manager,
          subject,
          bookingId,
          input.expectedVersion,
          input.decision,
          reason ?? null,
        ),
      { maxAttempts: STAY_RETRY_ATTEMPTS, refusal: bookingChanged },
    );
    if (outcome.kind === 'expired') {
      throw new AppError(
        ErrorCode.RESERVATION_EXPIRED,
        'The request was not answered before its deadline: it has expired and its nights were released.',
      );
    }
    return outcome.record;
  }

  private async decide(
    manager: EntityManager,
    subject: UserSubject,
    bookingId: string,
    expectedVersion: number,
    decision: ReservationDecision,
    reason: string | null,
  ): Promise<{ kind: 'decided'; record: BookingRecord } | { kind: 'expired' }> {
    const booking = await this.transitions.find(manager, bookingId, { lock: true });
    if (!booking) {
      throw notFound('Booking');
    }
    const actor = await withCurrentMemberships(manager, subject);
    this.authorization.ensure(actor, Action.BookingRespond, bookingResource(booking));
    // BOOK-025: an answer to the booking as it was read, or none.
    if (booking.version !== expectedVersion) {
      throw new AppError(ErrorCode.STALE_VERSION, 'The booking has changed since you read it.');
    }
    if (booking.status !== BookingStatus.Requested) {
      throw new AppError(
        ErrorCode.BOOKING_STATE_INVALID,
        `A booking that is ${booking.status} has no request to answer.`,
      );
    }
    const now = this.clock.now();
    if (await this.endings.expire(manager, booking, now)) {
      return { kind: 'expired' };
    }
    const decided =
      decision === ReservationDecision.Accept
        ? await this.accept(manager, actor.userId, booking, now)
        : await this.decline(manager, actor.userId, booking, reason!, now);
    await this.audit.record(
      {
        action: AuditAction.BookingStateChanged,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: booking.organizationId,
        targetType: 'booking',
        targetId: booking.id,
        metadata: { from: booking.status, to: decided.status, decision },
      },
      manager,
    );
    await this.notices.decided(manager, decided);
    return { kind: 'decided', record: await this.records.of(manager, decided) };
  }

  private async accept(
    manager: EntityManager,
    userId: string,
    booking: BookingEntity,
    now: Date,
  ): Promise<BookingEntity> {
    // RATE-030: the restrictions once more, at confirmation.
    const unit = this.units.sellable(await this.units.get(manager, booking.unitId));
    await this.check.ensure(
      manager,
      unit,
      { arrival: booking.arrivalDate, departure: booking.departureDate },
      now,
      false,
    );
    return this.transitions.apply(manager, booking, {
      status: BookingStatus.Confirmed,
      fields: { confirmedAt: now, decidedAt: now, decidedByUserId: userId },
      event: {
        type: BookingEventType.Accepted,
        actor: BookingActor.Organization,
        actorUserId: userId,
        reason: 'Accepted by the listing organization.',
      },
      at: now,
    });
  }

  private async decline(
    manager: EntityManager,
    userId: string,
    booking: BookingEntity,
    reason: string,
    now: Date,
  ): Promise<BookingEntity> {
    const declined = await this.transitions.apply(manager, booking, {
      status: BookingStatus.Declined,
      fields: { decidedAt: now, decidedByUserId: userId, decisionReason: reason },
      event: {
        type: BookingEventType.Declined,
        actor: BookingActor.Organization,
        actorUserId: userId,
        reason,
      },
      at: now,
    });
    // The nights go back now, in this transaction.
    await this.allocations.release(manager, { bookingId: booking.id }, now);
    return declined;
  }
}
