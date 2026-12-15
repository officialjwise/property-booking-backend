/**
 * The fee events this module publishes through the outbox, in the
 * transaction that caused them. Each becomes a notice to the listing
 * organization (MSG-012 to MSG-020, reread for fees). Payloads carry
 * identifiers, dates and amounts only.
 */
export const FeeEvent = {
  InvoiceIssued: 'listing_fee.invoice_issued',
  InvoicePaid: 'listing_fee.invoice_paid',
  PeriodEnding: 'listing_fee.period_ending',
  ChargedBack: 'listing_fee.charged_back',
} as const;
export type FeeEvent = (typeof FeeEvent)[keyof typeof FeeEvent];

export interface FeeEventPayload {
  readonly organizationId: string;
  readonly listingId: string;
  readonly invoiceId: string;
  /** The invoice's total; absent on a reminder, which is about a period, not an amount. */
  readonly totalAmountMinor?: number;
  readonly currency?: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  /** For a chargeback, the date the period stopped covering; for a reminder, the date it ends. */
  readonly endsOn?: string;
  /**
   * For a reminder whose listing lapses later than its period ends, because
   * fee collection was off: the instant it lapses unless the next period is
   * paid (settled later on 2026-12-15).
   */
  readonly lapsesAt?: string;
  /** For a reminder: true when the period has already ended and the listing is overdue. */
  readonly periodEnded?: boolean;
}
