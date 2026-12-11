import { PaymentCollection } from '@officialjwise/property-booking-contracts';
import { describe, expect, it } from 'vitest';
import { cancellationTerms } from './cancellation-terms';

const TIERS = [
  { daysBeforeArrival: 14, refundPercent: 100 },
  { daysBeforeArrival: 3, refundPercent: 50 },
];

/** 2027-03-10 09:00 in Accra, which is UTC. */
const AT = new Date('2027-03-10T09:00:00Z');

describe('cancellation terms (BOOK-034, BOOK-035, BOOK-041)', () => {
  it('holds the guest to the captured tiers, on what is paid and not yet refunded', () => {
    const terms = cancellationTerms({
      side: 'guest',
      tiers: TIERS,
      arrival: '2027-03-15',
      timeZone: 'Africa/Accra',
      at: AT,
      paidMinor: 100_000,
      refundedMinor: 20_000,
      paymentVerified: true,
    });
    expect(terms).toMatchObject({
      daysBeforeArrival: 5,
      tier: TIERS[1],
      refundBaseMinor: 80_000,
      refundableMinor: 40_000,
      retainedMinor: 40_000,
      override: null,
    });
  });

  it('refunds everything paid when the host or the platform cancels', () => {
    for (const side of ['organization', 'platform'] as const) {
      const terms = cancellationTerms({
        side,
        tiers: TIERS,
        arrival: '2027-03-11',
        timeZone: 'Africa/Accra',
        at: AT,
        paidMinor: 100_000,
        refundedMinor: 0,
        paymentVerified: true,
      });
      expect(terms.refundableMinor).toBe(100_000);
      expect(terms.retainedMinor).toBe(0);
      expect(terms.override).toMatch(side === 'organization' ? /host/ : /platform/);
    }
  });

  it('refunds nothing against a payment nobody has verified', () => {
    const terms = cancellationTerms({
      side: 'organization',
      tiers: TIERS,
      arrival: '2027-04-30',
      timeZone: 'Africa/Accra',
      at: AT,
      paidMinor: 0,
      refundedMinor: 0,
      paymentVerified: false,
    });
    expect(terms.refundableMinor).toBe(0);
    expect(terms.override).toMatch(/No payment has been verified/);
  });

  it('computes no refund on a free reservation, whoever cancels and whatever the tier (ADR-0010)', () => {
    for (const side of ['guest', 'organization', 'platform'] as const) {
      const terms = cancellationTerms({
        side,
        tiers: TIERS,
        // Inside the full-refund tier: a paid booking would refund everything.
        arrival: '2027-04-30',
        timeZone: 'Africa/Accra',
        at: AT,
        paidMinor: 0,
        refundedMinor: 0,
        paymentVerified: false,
        collection: PaymentCollection.OffPlatform,
      });
      expect(terms).toMatchObject({ refundBaseMinor: 0, refundableMinor: 0, retainedMinor: 0 });
      // The policy is still the one shown; the platform only does not apply it to money.
      expect(terms.override).toMatch(/Nothing was paid through the platform/);
      expect(terms.override).toMatch(/under the policy shown/);
    }
  });
});
