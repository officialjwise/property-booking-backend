import { Injectable } from '@nestjs/common';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  OrganizationRole,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import { IdentityEvent } from '@/modules/identity/public';
import { activeMembersOf } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { BookingTables } from '../infrastructure/booking-tables';
import type { BookingEntity } from '../infrastructure/booking.entities';
import {
  Allocations,
  BookingTransitions,
  HoldEndings,
  stayInventoryScope,
} from './booking-support';

/** Members who answer a request: the same front desk that records a stay (BOOK-027). */
const FRONT_DESK: readonly OrganizationRole[] = [
  OrganizationRole.Administrator,
  OrganizationRole.Agent,
];

/**
 * BOOK-046: the guest is told of each outcome, and the listing
 * organization of each request it must answer and of each change of dates,
 * through the outbox, in the transaction that made the change. Payloads
 * carry what the email says and nothing more.
 */
@Injectable()
export class ReservationNotices {
  constructor(private readonly outbox: OutboxService) {}

  async requested(manager: EntityManager, booking: BookingEntity): Promise<void> {
    await this.toFrontDesk(manager, booking, IdentityEvent.ReservationRequested, {
      bookingId: booking.id,
      reference: booking.reference,
      respondBy: booking.respondBy!.toISOString(),
    });
    await this.fact(manager, booking, BookingFactEvent.Requested, booking.createdAt);
  }

  /**
   * The guest moved the stay. The front desk answers a request on its new
   * dates, by the deadline it always had, and expects a confirmed guest on
   * them.
   */
  async amended(manager: EntityManager, booking: BookingEntity): Promise<void> {
    await this.toFrontDesk(manager, booking, IdentityEvent.ReservationAmended, {
      bookingId: booking.id,
      reference: booking.reference,
      arrival: booking.arrivalDate,
      departure: booking.departureDate,
      ...(booking.status === BookingStatus.Requested
        ? { respondBy: booking.respondBy!.toISOString() }
        : {}),
    });
  }

  async decided(manager: EntityManager, booking: BookingEntity): Promise<void> {
    const outcome = OUTCOME_EVENTS[booking.status];
    if (!outcome) {
      return;
    }
    await this.fact(manager, booking, OUTCOME_FACTS[booking.status]!, booking.decidedAt!);
    await this.outbox.publish(
      {
        aggregateType: 'user',
        aggregateId: booking.guestUserId,
        eventType: outcome,
        payload: {
          bookingId: booking.id,
          reference: booking.reference,
          ...(booking.status === BookingStatus.Declined ? { reason: booking.decisionReason } : {}),
        },
      },
      manager,
    );
  }

  /**
   * Whoever did not cancel is told, in the app: the front desk when the
   * guest did, the guest when the organization did, and both when the
   * platform did. A stay still being paid for was never put to the front desk.
   */
  async cancelled(
    manager: EntityManager,
    booking: BookingEntity,
    by: 'guest' | 'organization' | 'platform',
  ): Promise<void> {
    const payload = { bookingId: booking.id, reference: booking.reference, cancelledBy: by };
    if (by !== 'organization') {
      await this.toFrontDesk(manager, booking, RESERVATION_CANCELLED, payload);
    }
    if (by !== 'guest') {
      await this.outbox.publish(
        {
          aggregateType: 'user',
          aggregateId: booking.guestUserId,
          eventType: RESERVATION_CANCELLED,
          payload,
        },
        manager,
      );
    }
  }

  /**
   * The change itself, once per booking, whoever is told: what analytics
   * counts and referral attribution credits (ANL-002, PRT-019). A notice
   * goes to each recipient; this goes once.
   */
  private async fact(
    manager: EntityManager,
    booking: BookingEntity,
    eventType: BookingFactEvent,
    at: Date,
  ): Promise<void> {
    await this.outbox.publish(
      {
        aggregateType: 'booking',
        aggregateId: booking.id,
        eventType,
        payload: {
          bookingId: booking.id,
          listingId: booking.listingId,
          organizationId: booking.organizationId,
          guestUserId: booking.guestUserId,
          arrival: booking.arrivalDate,
          departure: booking.departureDate,
          at: at.toISOString(),
        },
      },
      manager,
    );
  }

  private async toFrontDesk(
    manager: EntityManager,
    booking: BookingEntity,
    eventType: IdentityEvent | typeof RESERVATION_CANCELLED,
    payload: Record<string, string>,
  ): Promise<void> {
    const members = (await activeMembersOf(manager, booking.organizationId)).filter((member) =>
      FRONT_DESK.includes(member.role),
    );
    for (const member of members) {
      await this.outbox.publish(
        { aggregateType: 'user', aggregateId: member.userId, eventType, payload },
        manager,
      );
    }
  }
}

/** `{ bookingId, reference, cancelledBy }` on the user aggregate, one per person told. In-app only. */
export const RESERVATION_CANCELLED = 'booking.reservation_cancelled';

/** A reservation's changes as facts, one event each, for analytics and attribution. */
export const BookingFactEvent = {
  Requested: 'booking.requested',
  /** The listing organization accepted: the reservation is confirmed. */
  Accepted: 'booking.accepted',
  Declined: 'booking.declined',
  Expired: 'booking.expired',
} as const;
export type BookingFactEvent = (typeof BookingFactEvent)[keyof typeof BookingFactEvent];

const OUTCOME_FACTS: Partial<Record<BookingStatus, BookingFactEvent>> = {
  [BookingStatus.Confirmed]: BookingFactEvent.Accepted,
  [BookingStatus.Declined]: BookingFactEvent.Declined,
  [BookingStatus.Expired]: BookingFactEvent.Expired,
};

const OUTCOME_EVENTS: Partial<Record<BookingStatus, IdentityEvent>> = {
  [BookingStatus.Confirmed]: IdentityEvent.ReservationAccepted,
  [BookingStatus.Declined]: IdentityEvent.ReservationDeclined,
  [BookingStatus.Expired]: IdentityEvent.ReservationExpired,
};

/**
 * Ending requests nobody answered (BOOK-045). The same belt and braces as a
 * hold's expiry (BOOK-012, INV-A5): a lapsed request stops holding at
 * whichever comes first, the sweeper or the next request that wants its
 * nights. A sweeper that is late, stalled or never runs therefore blocks no
 * inventory, and an acceptance after the deadline confirms nothing: it ends
 * the request itself.
 */
@Injectable()
export class ReservationEndings {
  constructor(
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly audit: AuditService,
    private readonly notices: ReservationNotices,
  ) {}

  /**
   * Ends every lapsed request on the unit whose stay overlaps `stay`, or
   * every lapsed request anywhere, up to `limit`. Each is locked before it
   * is read again, so two callers racing for the same request end it once.
   * Returns how many ended.
   */
  async releaseLapsed(
    manager: EntityManager,
    input: {
      readonly now: Date;
      readonly unitId?: string;
      readonly stay?: { readonly arrival: string; readonly departure: string };
      readonly limit?: number;
    },
  ): Promise<number> {
    const builder = BookingTables.bookings
      .createQueryBuilder(manager, stayInventoryScope(), 'booking')
      .select('booking.id', 'id')
      .andWhere('booking.status = :requested', { requested: BookingStatus.Requested })
      .andWhere('booking.respondBy <= :now', { now: input.now })
      .orderBy('booking.respondBy', 'ASC')
      .addOrderBy('booking.id', 'ASC');
    if (input.unitId !== undefined) {
      builder.andWhere('booking.unitId = :unitId', { unitId: input.unitId });
    }
    if (input.stay !== undefined) {
      builder
        .andWhere('booking.arrivalDate < :departure', { departure: input.stay.departure })
        .andWhere('booking.departureDate > :arrival', { arrival: input.stay.arrival });
    }
    if (input.limit !== undefined) {
      builder.limit(input.limit);
    }
    const lapsed = await builder.getRawMany<{ id: string }>();
    let ended = 0;
    for (const { id } of lapsed) {
      const booking = await this.transitions.find(manager, id, { lock: true });
      if (booking && (await this.expire(manager, booking, input.now))) {
        ended += 1;
      }
    }
    return ended;
  }

  /**
   * Ends one request whose deadline has passed: its nights go back, the
   * guest is told. The booking must have been read under its lock. Returns
   * false, and changes nothing, if it is no longer requested or not yet due.
   */
  async expire(manager: EntityManager, booking: BookingEntity, now: Date): Promise<boolean> {
    if (
      booking.status !== BookingStatus.Requested ||
      booking.respondBy === null ||
      booking.respondBy > now
    ) {
      return false;
    }
    const reason = 'Nobody answered the request before its deadline.';
    const expired = await this.transitions.apply(manager, booking, {
      status: BookingStatus.Expired,
      fields: { decidedAt: now },
      event: {
        type: BookingEventType.Expired,
        actor: BookingActor.System,
        actorUserId: null,
        reason,
        details: { respondBy: booking.respondBy.toISOString() },
      },
      at: now,
    });
    await this.allocations.release(manager, { bookingId: booking.id }, now);
    await this.audit.record(
      {
        action: AuditAction.BookingStateChanged,
        actorType: 'system',
        organizationId: booking.organizationId,
        targetType: 'booking',
        targetId: booking.id,
        metadata: { from: booking.status, to: expired.status },
      },
      manager,
    );
    await this.notices.decided(manager, expired);
    return true;
  }
}

/**
 * Every claim on a unit's nights that has lapsed: holds past their expiry
 * and requests past their deadline. Each request that wants nights ends
 * them first, in its own transaction, so neither kind blocks inventory when
 * its sweeper is late (BOOK-012, BOOK-045, INV-A5).
 */
@Injectable()
export class LapsedClaims {
  constructor(
    private readonly holds: HoldEndings,
    private readonly reservations: ReservationEndings,
  ) {}

  async releaseLapsed(
    manager: EntityManager,
    input: {
      readonly now: Date;
      readonly unitId: string;
      readonly stay: { readonly arrival: string; readonly departure: string };
    },
  ): Promise<number> {
    return (
      (await this.holds.releaseLapsed(manager, input)) +
      (await this.reservations.releaseLapsed(manager, input))
    );
  }
}
