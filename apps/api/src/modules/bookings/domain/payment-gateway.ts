/**
 * The port a payment provider sits behind. No provider's types cross it,
 * and nothing confirms a booking but an event it has verified (BOOK-019,
 * BOOK-020). The sandbox adapter is the only one there is: no real provider
 * is contracted, and none is claimed.
 */
export interface PaymentGateway {
  /** The provider's name, as payment rows record it. */
  readonly provider: string;

  /** Opens a payment for the guest to complete with the provider; returns its reference. */
  createIntent(input: {
    readonly bookingId: string;
    readonly amountMinor: number;
    readonly currency: string;
  }): { readonly providerReference: string };

  /** Whether `signature` is the provider's over exactly these bytes. Constant time. */
  verify(rawBody: Buffer, signature: string | undefined): boolean;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

/** A provider event, once its signature has been verified and its shape checked. */
export interface VerifiedPaymentEvent {
  readonly provider: string;
  readonly id: string;
  readonly type: 'payment.processing' | 'payment.succeeded' | 'payment.failed';
  readonly providerReference: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly occurredAt: Date;
}
