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

/**
 * PAY-049: an organization's payout account, handed to the provider to keep.
 * The account number goes no further than the provider: the platform stores
 * the reference it returns and the last four digits.
 */
export interface BeneficiaryRegistration {
  /** The platform's beneficiary id: the provider's idempotency key. */
  readonly beneficiaryId: string;
  readonly organizationId: string;
  readonly method: 'bank_account' | 'mobile_money';
  readonly accountHolder: string;
  readonly institutionCode: string;
  readonly accountNumber: string;
}

export interface PaymentGateway {
  readonly provider: string;
  createIntent(input: { bookingId: string; amountMinor: number; currency: string }): {
    providerReference: string;
  };
  /**
   * ADR-0010: a payment the platform asks of an organization for a
   * listing-fee invoice. The invoice id is the provider's idempotency key, so
   * the same invoice always has the same reference.
   */
  createListingFeeIntent(input: { invoiceId: string; amountMinor: number; currency: string }): {
    providerReference: string;
  };
  verify(raw: Buffer, signature: string | undefined): boolean;
  decode(raw: Buffer): VerifiedPaymentEvent | null;
  missedDeliveries(limit: number): Promise<SignedDelivery[]>;
  requestRefund(request: RefundRequest): Promise<RefundSubmission>;
  /** Returns the provider's reference for the beneficiary; the same one for the same id. */
  registerBeneficiary(
    registration: BeneficiaryRegistration,
  ): Promise<{ providerReference: string }>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
