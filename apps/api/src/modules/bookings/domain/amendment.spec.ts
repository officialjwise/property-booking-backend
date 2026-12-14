import { BookingStatus, PaymentCollection } from '@officialjwise/property-booking-contracts';
import { describe, expect, it } from 'vitest';
import { isAmendable } from './amendment';

const ARRIVAL = '2027-03-15';
const BEFORE = '2027-03-14';

describe('which stays may have their dates changed (BOOK-030, CR-001)', () => {
  it('moves a free reservation while requested or confirmed, and a guest-payment booking once confirmed', () => {
    const amendable = (collection: PaymentCollection) =>
      Object.values(BookingStatus).filter((status) =>
        isAmendable({ status, collection, arrivalDate: ARRIVAL }, BEFORE),
      );

    expect(amendable(PaymentCollection.OffPlatform)).toEqual([
      BookingStatus.Requested,
      BookingStatus.Confirmed,
    ]);
    expect(amendable(PaymentCollection.Platform)).toEqual([BookingStatus.Confirmed]);
  });

  it('moves nothing on or after the arrival date on the property’s calendar', () => {
    for (const collection of Object.values(PaymentCollection)) {
      for (const status of [BookingStatus.Requested, BookingStatus.Confirmed]) {
        for (const today of [ARRIVAL, '2027-03-16', '2027-04-01']) {
          expect(isAmendable({ status, collection, arrivalDate: ARRIVAL }, today)).toBe(false);
        }
      }
    }
    // The day before arrival is still a day before it.
    expect(
      isAmendable(
        {
          status: BookingStatus.Confirmed,
          collection: PaymentCollection.OffPlatform,
          arrivalDate: ARRIVAL,
        },
        BEFORE,
      ),
    ).toBe(true);
  });
});
