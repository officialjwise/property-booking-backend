import { Injectable } from '@nestjs/common';
import { BookingStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { BookingTables } from '../infrastructure/booking-tables';

export interface BookingFacts {
  readonly id: string;
  /** The organization that listed the stay and answers for it (BOOK-044). */
  readonly organizationId: string;
  /** The organization whose unit it is; the same one unless an agency sells under a mandate. */
  readonly hostOrganizationId: string;
  readonly listingId: string;
  readonly guestUserId: string;
  readonly status: BookingStatus;
  /** Accepted, and not cancelled since: the two sides have a stay to arrange (LEAD-026). */
  readonly agreed: boolean;
}

const AGREED: readonly BookingStatus[] = [
  BookingStatus.Confirmed,
  BookingStatus.InStay,
  BookingStatus.Completed,
  BookingStatus.Disputed,
];

/** A booking by id, for a module that authorizes on the facts it returns. */
@Injectable()
export class BookingDirectory {
  async facts(manager: EntityManager, bookingId: string): Promise<BookingFacts | null> {
    const booking = await BookingTables.bookings.findOne(
      manager,
      OrganizationScope.forSystem('participant-access'),
      { id: bookingId },
    );
    return booking
      ? {
          id: booking.id,
          organizationId: booking.organizationId,
          hostOrganizationId: booking.hostOrganizationId,
          listingId: booking.listingId,
          guestUserId: booking.guestUserId,
          status: booking.status,
          agreed: AGREED.includes(booking.status),
        }
      : null;
  }
}
