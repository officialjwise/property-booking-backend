import { PaymentCollection } from '@officialjwise/property-booking-contracts';
import { refundOutcome, type RefundOutcome, type RefundTier } from '@/modules/rates/public';

/** Who is cancelling, which decides whether the policy applies. */
export type CancellingSide = 'guest' | 'organization' | 'platform';

export interface CancellationTerms extends RefundOutcome {
  /** What has been paid and not yet refunded: the most any cancellation can give back. */
  readonly refundBaseMinor: number;
  /** Why the policy does not decide, or null when it does. */
  readonly override: string | null;
}

/**
 * BOOK-034, BOOK-035, BOOK-038: what cancelling now would give back. The
 * guest is held to the policy version captured on the booking, never the
 * organization's current one. A host or the platform cancelling refunds in
 * full: the guest did not choose to go. Money not yet verified is never
 * refunded (BOOK-041); the caller sends that to reconciliation.
 */
export function cancellationTerms(input: {
  readonly side: CancellingSide;
  readonly tiers: readonly RefundTier[];
  readonly arrival: string;
  readonly timeZone: string;
  readonly at: Date;
  readonly paidMinor: number;
  readonly refundedMinor: number;
  readonly paymentVerified: boolean;
  /** Who collected the price. The platform refunds nothing it did not take (ADR-0010). */
  readonly collection?: PaymentCollection;
}): CancellationTerms {
  if (input.collection === PaymentCollection.OffPlatform) {
    const none = refundOutcome({
      tiers: input.tiers,
      arrival: input.arrival,
      timeZone: input.timeZone,
      at: input.at,
      paidMinor: 0,
    });
    return {
      ...none,
      refundBaseMinor: 0,
      override:
        'Nothing was paid through the platform for this reservation, so it refunds nothing. Any ' +
        'refund is settled between the guest and the listing organization, under the policy shown.',
    };
  }
  const refundBaseMinor = input.paymentVerified ? input.paidMinor - input.refundedMinor : 0;
  const policy = refundOutcome({
    tiers: input.tiers,
    arrival: input.arrival,
    timeZone: input.timeZone,
    at: input.at,
    paidMinor: refundBaseMinor,
  });
  if (!input.paymentVerified) {
    return {
      ...policy,
      refundBaseMinor,
      override: 'No payment has been verified: nothing to refund.',
    };
  }
  if (input.side === 'guest') {
    return { ...policy, refundBaseMinor, override: null };
  }
  return {
    ...policy,
    refundableMinor: refundBaseMinor,
    retainedMinor: 0,
    refundBaseMinor,
    override:
      input.side === 'organization'
        ? 'Cancelled by the host: everything paid is refunded.'
        : 'Cancelled by the platform: everything paid is refunded.',
  };
}
