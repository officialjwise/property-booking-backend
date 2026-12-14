import { BookingStatus, PaymentCollection } from '@officialjwise/property-booking-contracts';

/**
 * Whether a stay's dates may be changed now (BOOK-030). A free reservation
 * may be moved while it is requested or confirmed (CR-001); a guest-payment
 * booking, the dormant path of ADR-0010, only once confirmed. Never on or
 * after the arrival date on the property's calendar: the stay has begun or
 * been missed, and the front desk records which.
 *
 * Dates are calendar dates, `YYYY-MM-DD`, on the property's clock, so they
 * compare as strings.
 */
export function isAmendable(
  booking: {
    readonly status: BookingStatus;
    readonly collection: PaymentCollection;
    readonly arrivalDate: string;
  },
  today: string,
): boolean {
  if (today >= booking.arrivalDate) {
    return false;
  }
  return (
    booking.status === BookingStatus.Confirmed ||
    (booking.collection === PaymentCollection.OffPlatform &&
      booking.status === BookingStatus.Requested)
  );
}
