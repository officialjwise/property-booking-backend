import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AddressReleaseGround, BookingStatus } from '@officialjwise/property-booking-contracts';
import { In } from 'typeorm';
import { AddressReleaseGrounds } from '@/modules/listings/public';
import { BookingTables } from '../infrastructure/booking-tables';
import { stayInventoryScope } from './booking-support';

/** A guest whose stay is confirmed, under way or over may know where it is. */
const ADDRESS_RELEASING_STATUSES = [
  BookingStatus.Confirmed,
  BookingStatus.InStay,
  BookingStatus.Completed,
];

/**
 * PROP-037: a confirmed booking is a ground for releasing a listing's
 * precise address to its guest. A request the listing organization has not
 * accepted is not, nor a booking still waiting for its payment: neither is
 * confirmed.
 */
@Injectable()
export class BookingAddressRelease implements OnModuleInit {
  constructor(private readonly grounds: AddressReleaseGrounds) {}

  onModuleInit(): void {
    this.grounds.provide(async (manager, { listingId, userId }) => {
      const booking = await BookingTables.bookings.findOne(manager, stayInventoryScope(), {
        listingId,
        guestUserId: userId,
        status: In(ADDRESS_RELEASING_STATUSES),
      });
      return booking ? { type: AddressReleaseGround.ConfirmedBooking, id: booking.id } : null;
    });
  }
}
