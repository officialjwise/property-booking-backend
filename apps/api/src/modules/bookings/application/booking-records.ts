import { Injectable } from '@nestjs/common';
import {
  BookingEventType,
  BookingStatus,
  type RefundStatus,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AccountDirectory } from '@/modules/identity/public';
import { bookingFigures, type BookingFigures } from '@/modules/ledger/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import {
  BookingEventEntity,
  PaymentIntentEntity,
  RefundEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';

/** A booking with the people it is between and the payment the guest completes it with. */
export interface BookingRecord {
  readonly booking: BookingEntity;
  /** Null once the guest has closed their account: it has no name then (ACC-036). */
  readonly guestName: string | null;
  /** The organization that listed the stay. */
  readonly organizationName: string;
  readonly intent: PaymentIntentEntity | null;
  /** What its cancellation refunded, when it was cancelled with a refund; otherwise null. */
  readonly cancellationRefundMinor: number | null;
  /** Where that refund stands: requested, settled, or handed to finance. */
  readonly cancellationRefundStatus: RefundStatus | null;
  /** Its money as the ledger records it (PAY-056). */
  readonly figures: BookingFigures;
}

const CANCELLED_STATUSES: readonly BookingStatus[] = [
  BookingStatus.CancelledByGuest,
  BookingStatus.CancelledByHost,
  BookingStatus.CancelledByPlatform,
];

/**
 * Everything a booking is shown with, for a reader already allowed it. Both
 * sides read the same names: a guest is told who answers for the stay, and a
 * front desk who is arriving.
 */
@Injectable()
export class BookingRecords {
  constructor(
    private readonly accounts: AccountDirectory,
    private readonly organizations: OrganizationQueries,
  ) {}

  async of(manager: EntityManager, booking: BookingEntity): Promise<BookingRecord> {
    const [record] = await this.ofEach(manager, [booking]);
    return record!;
  }

  /** In the order given. The names are read once for all of them. */
  async ofEach(
    manager: EntityManager,
    bookings: readonly BookingEntity[],
  ): Promise<BookingRecord[]> {
    if (bookings.length === 0) {
      return [];
    }
    const guests = await this.accounts.displayNamesOf(
      manager,
      bookings.map((booking) => booking.guestUserId),
    );
    const organizations = await this.organizations.displayNamesOf(
      manager,
      bookings.map((booking) => booking.organizationId),
    );
    const records: BookingRecord[] = [];
    for (const booking of bookings) {
      const refund = CANCELLED_STATUSES.includes(booking.status)
        ? await cancellationRefund(manager, booking)
        : null;
      records.push({
        booking,
        guestName: guests.get(booking.guestUserId) ?? null,
        organizationName: organizations.get(booking.organizationId)!,
        intent: await manager
          .getRepository(PaymentIntentEntity)
          .findOne({ where: { bookingId: booking.id } }),
        cancellationRefundMinor: refund ? Number(refund.amountMinor) : null,
        cancellationRefundStatus: refund ? refund.status : null,
        figures: await bookingFigures(manager, booking.id, booking.currency),
      });
    }
    return records;
  }
}

function cancellationRefund(
  manager: EntityManager,
  booking: BookingEntity,
): Promise<RefundEntity | null> {
  return manager
    .getRepository(RefundEntity)
    .createQueryBuilder('refund')
    .innerJoin(BookingEventEntity, 'event', 'event.id = refund.bookingEventId')
    .where('refund.bookingId = :bookingId', { bookingId: booking.id })
    .andWhere('event.type = :cancelled', { cancelled: BookingEventType.Cancelled })
    .getOne();
}
