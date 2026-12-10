export interface VerifiedPaymentEvent {
  readonly provider: string;
  readonly id: string;
  readonly type:
    | 'payment.processing'
    | 'payment.succeeded'
    | 'payment.failed'
    | 'refund.succeeded'
    | 'refund.failed';
  /** For a payment, the intent's reference; for a refund, the refund's. */
  readonly providerReference: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly occurredAt: Date;
}

export interface SignedDelivery {
  readonly raw: Buffer;
  readonly signature: string;
}

/** What a provider said to a refund it was asked for. Its outcome arrives later as an event. */
export type RefundSubmission =
  | { readonly accepted: true; readonly providerReference: string }
  | { readonly accepted: false; readonly code: string; readonly retryable: boolean };

export interface RefundRequest {
  /** The platform's refund id: the provider's idempotency key, so a retry never refunds twice. */
  readonly refundId: string;
  /** The captured payment it returns money from. */
  readonly paymentReference: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface PaymentGateway {
  readonly provider: string;
  createIntent(input: { bookingId: string; amountMinor: number; currency: string }): {
    providerReference: string;
  };
  verify(raw: Buffer, signature: string | undefined): boolean;
  decode(raw: Buffer): VerifiedPaymentEvent | null;
  missedDeliveries(limit: number): Promise<SignedDelivery[]>;
  requestRefund(request: RefundRequest): Promise<RefundSubmission>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
