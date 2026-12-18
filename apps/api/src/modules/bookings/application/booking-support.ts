import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  PaymentIntentStatus,
  PaymentState,
  ReconciliationReason,
} from '@officialjwise/property-booking-contracts';
import { In, Not, type EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope, type BookingResource } from '@/modules/authorization/public';
import { localDateAt } from '@/modules/rates/public';
import { BookingTables } from '../infrastructure/booking-tables';
import {
  BookingEventEntity,
  InventoryAllocationEntity,
  ReconciliationItemEntity,
  PaymentIntentEntity,
  StayHoldEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';

/** A booking's allocation and the database's refusals of one, by constraint. */
const INVENTORY_REFUSALS = new Set([
  'inventory_allocations_within_availability',
  'inventory_allocations_no_overlap',
  'bookings_no_overlap_excl',
]);

/** The statuses in which a booking still holds its unit. */
export const LIVE_STATUSES: readonly BookingStatus[] = [
  BookingStatus.PendingPayment,
  BookingStatus.Requested,
  BookingStatus.Confirmed,
  BookingStatus.InStay,
];

export function bookingResource(booking: BookingEntity): BookingResource {
  return {
    type: 'booking',
    organizationId: booking.organizationId,
    hostOrganizationId: booking.hostOrganizationId,
    guestUserId: booking.guestUserId,
  };
}

/**
 * Reaching a booking, a quote, a hold or a unit's calendar by id, before
 * the policy decides on the parties the row names. ORG-006.
 */
export function stayInventoryScope(): OrganizationScope {
  return OrganizationScope.forSystem('stay-inventory');
}

export function stayRange(arrival: string, departure: string): string {
  return `[${arrival},${departure})`;
}

/** Whether a database error is the inventory refusing a stay (INV-A), by constraint name. */
export function isInventoryRefusal(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: unknown; constraint?: unknown } } | null)
    ?.driverError;
  return (
    driverError?.code === '23P01' &&
    typeof driverError.constraint === 'string' &&
    INVENTORY_REFUSALS.has(driverError.constraint)
  );
}

export function unitUnavailable(): AppError {
  return new AppError(ErrorCode.UNIT_UNAVAILABLE, 'Those dates are not available.');
}

/**
 * A change to a booking that lost every attempt to concurrent writes on it:
 * the refusal an answer to a booking as it was read already gives.
 */
export function bookingChanged(): AppError {
  return new AppError(ErrorCode.STALE_VERSION, 'The booking has changed since you read it.');
}

/** Runs `work`, turning the inventory's refusal into `UNIT_UNAVAILABLE`. */
export async function claimingInventory<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isInventoryRefusal(error)) {
      throw unitUnavailable();
    }
    throw error;
  }
}

/** What a transition may write besides the status: never the parties, the unit or the version. */
export type BookingFields = Partial<
  Omit<
    BookingEntity,
    | 'id'
    | 'organizationId'
    | 'hostOrganizationId'
    | 'exclusive'
    | 'status'
    | 'version'
    | 'updatedAt'
  >
>;

export interface BookingEventInput {
  /** The event's id, when something else must name it: a refund names the cancellation that made it. */
  readonly id?: string;
  readonly type: BookingEventType;
  readonly actor: BookingActor;
  readonly actorUserId: string | null;
  readonly reason: string;
  readonly details?: Record<string, unknown>;
}

/**
 * Every change to a booking: exactly one version on from the version read,
 * or none (BOOK-025). A stale write changes nothing and is refused; the
 * database refuses a move the state machine does not have (BOOK-024).
 */
@Injectable()
export class BookingTransitions {
  async find(
    manager: EntityManager,
    bookingId: string,
    options: { readonly lock?: boolean } = {},
  ): Promise<BookingEntity | null> {
    return BookingTables.bookings.findOne(
      manager,
      stayInventoryScope(),
      { id: bookingId },
      options.lock ? { lock: 'pessimistic_write' } : {},
    );
  }

  async apply(
    manager: EntityManager,
    booking: BookingEntity,
    change: {
      readonly status?: BookingStatus;
      readonly fields?: BookingFields;
      readonly event?: BookingEventInput;
      readonly at: Date;
    },
  ): Promise<BookingEntity> {
    const patch = {
      ...change.fields,
      status: change.status ?? booking.status,
      version: booking.version + 1,
      updatedAt: change.at,
    };
    const next: BookingEntity = { ...booking, ...patch };
    const changed = await claimingInventory(() =>
      BookingTables.bookings.update(
        manager,
        stayInventoryScope(),
        { id: booking.id, version: booking.version },
        patch as QueryDeepPartialEntity<BookingEntity>,
      ),
    );
    if (changed === 0) {
      throw new AppError(ErrorCode.STALE_VERSION, 'The booking has changed since it was read.');
    }
    if (change.event) {
      await manager.getRepository(BookingEventEntity).insert({
        id: change.event.id ?? randomUUID(),
        bookingId: booking.id,
        bookingVersion: next.version,
        type: change.event.type,
        fromStatus: booking.status,
        toStatus: next.status,
        actor: change.event.actor,
        actorUserId: change.event.actorUserId,
        reason: change.event.reason,
        // A jsonb document: TypeORM's insert type cannot express `unknown` values.
        details: (change.event.details ?? {}) as QueryDeepPartialEntity<Record<string, unknown>>,
        occurredAt: change.at,
      });
    }
    return next;
  }
}

/** The allocation rows: the only way inventory is consumed (RATE-020). */
@Injectable()
export class Allocations {
  /** Takes every night of the stay for the hold, or refuses with `UNIT_UNAVAILABLE`. */
  async hold(
    manager: EntityManager,
    input: {
      readonly unitId: string;
      readonly holdId: string;
      readonly arrival: string;
      readonly departure: string;
      readonly at: Date;
    },
  ): Promise<void> {
    await claimingInventory(() =>
      manager.getRepository(InventoryAllocationEntity).insert({
        id: randomUUID(),
        unitId: input.unitId,
        stay: stayRange(input.arrival, input.departure),
        // Replaced by the database from the unit's capacity: never the caller's to say.
        exclusive: false,
        status: 'held',
        holdId: input.holdId,
        bookingId: null,
        channelReference: null,
        createdAt: input.at,
        releasedAt: null,
      }),
    );
  }

  /** BOOK-021: the hold's allocation becomes the booking's, in place: never unclaimed. */
  async book(manager: EntityManager, holdId: string, bookingId: string): Promise<void> {
    const result = await manager
      .getRepository(InventoryAllocationEntity)
      .update({ holdId, status: 'held' }, { status: 'booked', bookingId });
    if ((result.affected ?? 0) !== 1) {
      throw new AppError(ErrorCode.HOLD_EXPIRED, 'The hold no longer holds those dates.');
    }
  }

  /** Gives back every night a hold or booking still holds. Returns how many rows moved. */
  async release(
    manager: EntityManager,
    owner: { readonly holdId: string } | { readonly bookingId: string },
    at: Date,
  ): Promise<number> {
    const result = await manager
      .getRepository(InventoryAllocationEntity)
      .update({ ...owner, status: Not('released') }, { status: 'released', releasedAt: at });
    return result.affected ?? 0;
  }

  /**
   * BOOK-030, INV-A6: moves a booking's stay. The database takes the new
   * nights before it gives back the old, in one statement; if any new night
   * cannot be had, nothing moves.
   */
  async move(
    manager: EntityManager,
    bookingId: string,
    stay: { readonly arrival: string; readonly departure: string },
  ): Promise<void> {
    const result = await claimingInventory(() =>
      manager
        .getRepository(InventoryAllocationEntity)
        .update({ bookingId, status: 'booked' }, { stay: stayRange(stay.arrival, stay.departure) }),
    );
    if ((result.affected ?? 0) !== 1) {
      throw new AppError(ErrorCode.BOOKING_STATE_INVALID, 'The booking holds no dates to move.');
    }
  }
}

/** Money and bookings that disagree, recorded for finance (BOOK-013, BOOK-041). */
@Injectable()
export class Reconciliation {
  constructor(private readonly audit: AuditService) {}

  async record(
    manager: EntityManager,
    item: {
      readonly reason: ReconciliationReason;
      readonly bookingId?: string | null;
      readonly holdId?: string | null;
      readonly paymentEventId?: string | null;
      readonly amountMinor?: number | null;
      readonly currency?: string | null;
      readonly note: string;
      readonly at: Date;
    },
  ): Promise<void> {
    const id = randomUUID();
    await manager.getRepository(ReconciliationItemEntity).insert({
      id,
      reason: item.reason,
      bookingId: item.bookingId ?? null,
      holdId: item.holdId ?? null,
      paymentEventId: item.paymentEventId ?? null,
      amountMinor:
        item.amountMinor === undefined || item.amountMinor === null
          ? null
          : String(item.amountMinor),
      currency: item.currency ?? null,
      note: item.note,
      createdAt: item.at,
    });
    await this.audit.record(
      {
        action: AuditAction.ReconciliationRecorded,
        actorType: 'system',
        targetType: 'reconciliation_item',
        targetId: id,
        metadata: { reason: item.reason, bookingId: item.bookingId ?? null },
      },
      manager,
    );
  }
}

/**
 * Ending holds. BOOK-012: a lapsed hold stops holding at whichever comes
 * first, the reaper or the next request that wants its nights, so a stalled
 * worker never blocks inventory. BOOK-013: an ended hold is never active
 * again; the database refuses it.
 */
@Injectable()
export class HoldEndings {
  constructor(
    private readonly transitions: BookingTransitions,
    private readonly allocations: Allocations,
    private readonly reconciliation: Reconciliation,
  ) {}

  /**
   * Ends every lapsed hold on the unit whose stay overlaps `stay`, or every
   * lapsed hold anywhere, up to `limit`. Returns how many ended.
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
    const builder = manager
      .getRepository(StayHoldEntity)
      .createQueryBuilder('hold')
      .where('hold.status = :active', { active: HoldStatus.Active })
      .andWhere('hold.expiresAt <= :now', { now: input.now })
      .orderBy('hold.expiresAt', 'ASC')
      .addOrderBy('hold.id', 'ASC');
    if (input.unitId !== undefined) {
      builder.andWhere('hold.unitId = :unitId', { unitId: input.unitId });
    }
    if (input.stay !== undefined) {
      builder
        .andWhere('hold.arrivalDate < :departure', { departure: input.stay.departure })
        .andWhere('hold.departureDate > :arrival', { arrival: input.stay.arrival });
    }
    if (input.limit !== undefined) {
      builder.limit(input.limit);
    }
    const lapsed = await builder.getMany();
    let ended = 0;
    for (const hold of lapsed) {
      if (await this.end(manager, hold, HoldStatus.Expired, input.now)) {
        ended += 1;
      }
    }
    return ended;
  }

  /**
   * Ends one active hold: its nights go back, and a booking still waiting
   * on it for payment is cancelled by the system. Returns false if the hold
   * had already ended.
   */
  async end(
    manager: EntityManager,
    hold: StayHoldEntity,
    status: typeof HoldStatus.Expired | typeof HoldStatus.Released,
    now: Date,
  ): Promise<boolean> {
    const result = await manager
      .getRepository(StayHoldEntity)
      .update({ id: hold.id, status: HoldStatus.Active }, { status, endedAt: now });
    if ((result.affected ?? 0) === 0) {
      return false;
    }
    await this.allocations.release(manager, { holdId: hold.id }, now);
    const waiting = await this.waitingBooking(manager, hold.id);
    if (waiting) {
      await this.cancelForLapse(manager, waiting, now);
    }
    return true;
  }

  /**
   * The booking still waiting on the hold for its payment, if there is one,
   * locked: a payment event arriving at the same moment waits for this
   * transaction, or this one for it, and neither writes a stale version.
   */
  async waitingBooking(manager: EntityManager, holdId: string): Promise<BookingEntity | null> {
    return BookingTables.bookings.findOne(
      manager,
      stayInventoryScope(),
      { holdId, status: BookingStatus.PendingPayment },
      { lock: 'pessimistic_write' },
    );
  }

  private async cancelForLapse(
    manager: EntityManager,
    booking: BookingEntity,
    now: Date,
  ): Promise<void> {
    await manager.getRepository(PaymentIntentEntity).update(
      {
        bookingId: booking.id,
        status: In([
          PaymentIntentStatus.Created,
          PaymentIntentStatus.Processing,
          PaymentIntentStatus.RequiresAction,
        ]),
      },
      { status: PaymentIntentStatus.Expired, updatedAt: now },
    );
    const uncertain = booking.paymentState === PaymentState.Processing;
    await this.transitions.apply(manager, booking, {
      status: BookingStatus.CancelledByPlatform,
      fields: {
        cancelledAt: now,
        cancelledBy: BookingActor.System,
        cancelledByUserId: null,
        cancellationReason: 'The hold lapsed before a payment was verified.',
        cancelledOn: localDateAt(now, booking.timeZone),
        paymentState: uncertain ? PaymentState.Processing : PaymentState.NotTaken,
      },
      event: {
        type: BookingEventType.Cancelled,
        actor: BookingActor.System,
        actorUserId: null,
        reason: 'The hold lapsed before a payment was verified.',
        details: { refundableMinor: 0 },
      },
      at: now,
    });
    if (uncertain) {
      // BOOK-041: the provider said a payment was under way. Nothing is
      // refunded against money nobody has verified; finance settles it.
      await this.reconciliation.record(manager, {
        reason: ReconciliationReason.CancelledWithUncertainPayment,
        bookingId: booking.id,
        holdId: booking.holdId,
        note: 'Cancelled when its hold lapsed, with a payment reported as processing.',
        at: now,
      });
    }
  }
}

/** Holds of a guest that still hold: active, and not yet lapsed. BOOK-014. */
export async function liveHoldCount(
  manager: EntityManager,
  guestUserId: string,
  now: Date,
): Promise<number> {
  return manager
    .getRepository(StayHoldEntity)
    .createQueryBuilder('hold')
    .where('hold.guestUserId = :guestUserId', { guestUserId })
    .andWhere('hold.status = :active', { active: HoldStatus.Active })
    .andWhere('hold.expiresAt > :now', { now })
    .getCount();
}
