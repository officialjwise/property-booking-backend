export interface VerifiedPaymentEvent {
  readonly provider: string;
  readonly id: string;
  readonly type:
    | 'payment.processing'
    | 'payment.succeeded'
    | 'payment.failed'
    | 'refund.succeeded'
    | 'refund.failed'
    | 'dispute.opened'
    | 'dispute.won'
    | 'dispute.lost';
  /**
   * For a payment, the intent's reference; for a refund, the refund's; for a
   * dispute, the reference of the payment disputed.
   */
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

/** One line of a provider's settlement report: money it moved on a settlement date (PAY-050). */
export interface SettlementLine {
  /** The provider's id for the movement: for the sandbox, the event that reported it. */
  readonly transactionId: string;
  readonly kind: 'payment' | 'chargeback';
  /** The reference of the payment it concerns. */
  readonly providerReference: string;
  readonly amountMinor: number;
  readonly currency: string;
}

/** PAY-054: what the platform sends a provider to contest a dispute. */
export interface DisputeEvidenceSubmission {
  /** The disputed payment's reference. */
  readonly paymentReference: string;
  /** SHA-256 of the canonical evidence: what the provider is sent, exactly. */
  readonly digest: string;
  readonly evidence: Readonly<Record<string, unknown>>;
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
  /**
   * ADS-022: a payment the platform asks of an organization for a
   * subscription invoice, keyed the same way by the invoice id.
   */
  createSubscriptionIntent(input: { invoiceId: string; amountMinor: number; currency: string }): {
    providerReference: string;
  };
  verify(raw: Buffer, signature: string | undefined): boolean;
  decode(raw: Buffer): VerifiedPaymentEvent | null;
  missedDeliveries(limit: number): Promise<SignedDelivery[]>;
  requestRefund(request: RefundRequest): Promise<RefundSubmission>;
  /**
   * PAY-050: the provider's own record of what it settled on a date, UTC.
   * The same date always yields the same lines.
   */
  settlementReport(settlementDate: string): Promise<SettlementLine[]>;
  /** PAY-054: hands a dispute's evidence to the provider. Its decision arrives later as an event. */
  submitDisputeEvidence(submission: DisputeEvidenceSubmission): Promise<{ accepted: boolean }>;
  /** Returns the provider's reference for the beneficiary; the same one for the same id. */
  registerBeneficiary(
    registration: BeneficiaryRegistration,
  ): Promise<{ providerReference: string }>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
