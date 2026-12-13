import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { CursorPageQuery } from './common/pagination';
import type { ListingIntent } from './enums';

/**
 * Listing fees (ADR-0010, FEE-001 to FEE-016). The platform earns a monthly
 * fee for each listing, paid in advance by the organization that lists it.
 * It collects listing fees and nothing else.
 */

/**
 * How a fee is taxed (FEE-014). No tax is charged on listing fees today, and
 * that is a recorded fact of every fee and every invoice rather than an
 * assumption. A tax, if one is ever charged, arrives as a new treatment.
 */
export const FeeTaxTreatment = {
  /** No tax is charged: an invoice records a tax of zero and its receipt shows no tax line. */
  None: 'none',
} as const;
export type FeeTaxTreatment = (typeof FeeTaxTreatment)[keyof typeof FeeTaxTreatment];

/** Where a scheduled fee stands at the moment it is read. */
export const ListingFeeStanding = {
  /** The fee an invoice issued now would carry. */
  InForce: 'in_force',
  /** Takes effect at `effectiveFrom`, which is still to come. */
  Scheduled: 'scheduled',
  /** A later fee has taken effect. Invoices issued while it was in force keep it. */
  Superseded: 'superseded',
} as const;
export type ListingFeeStanding = (typeof ListingFeeStanding)[keyof typeof ListingFeeStanding];

/**
 * One entry of the fee schedule: the monthly fee for one listing intent in
 * one currency, from an instant on. Never changed once recorded; a new fee
 * is a new entry (FEE-002).
 */
export interface ListingFeeView {
  readonly id: Uuid;
  readonly intent: ListingIntent;
  /** For one month of one listing. */
  readonly fee: Money;
  readonly taxTreatment: FeeTaxTreatment;
  /** From this instant, invoices issued carry this fee, until a later entry takes effect. */
  readonly effectiveFrom: IsoDateTime;
  readonly standing: ListingFeeStanding;
  readonly recordedAt: IsoDateTime;
}

/**
 * `POST /admin/listing-fees` (FEE-001, FEE-002). A platform administrator,
 * in person and freshly re-authenticated, under an `Idempotency-Key`.
 */
export interface ScheduleListingFeeRequest {
  readonly intent: ListingIntent;
  /** For one month of one listing. More than zero. */
  readonly fee: Money;
  /** Stated, not assumed: `none` is the only treatment today. */
  readonly taxTreatment: FeeTaxTreatment;
  /**
   * When the fee takes effect. Now if omitted; never in the past. It applies
   * to invoices issued from then on and never to one issued before (FEE-016).
   */
  readonly effectiveFrom?: IsoDateTime;
  /** Why the fee is changing. Recorded and audited. */
  readonly reason: string;
}

/** `GET /listing-fees`: what is in force and what is scheduled, or with `history`, every entry. */
export interface ListingFeeListQuery extends CursorPageQuery {
  /** Include superseded entries. */
  readonly history?: boolean;
}

/* ------------------------------------------------------------- invoices */

export const ListingFeeInvoiceStatus = {
  /** Awaiting payment. Paid only by a verified provider event. */
  Issued: 'issued',
  /** A verified payment arrived; its period is granted. Final. */
  Paid: 'paid',
  /** Never paid, and replaced by a fresh invoice once its period had begun. Final. */
  Void: 'void',
} as const;
export type ListingFeeInvoiceStatus =
  (typeof ListingFeeInvoiceStatus)[keyof typeof ListingFeeInvoiceStatus];

/**
 * One month of a listing, as calendar dates in its property's time zone.
 * `end` is exclusive: the period from 2027-03-01 to 2027-04-01 is March.
 */
export interface ListingFeePeriodView {
  readonly start: IsoDate;
  readonly end: IsoDate;
  readonly timeZone: string;
}

/**
 * A listing's invoice for one period (FEE-004, FEE-014). Every figure was
 * fixed when it was issued, from the fee in force at that instant; a later
 * change of fee, up or down, never touches it (FEE-016, INV-B11).
 */
export interface ListingFeeInvoiceView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly intent: ListingIntent;
  readonly status: ListingFeeInvoiceStatus;
  readonly period: ListingFeePeriodView;
  /** The schedule entry the fee came from. */
  readonly listingFeeId: Uuid;
  readonly fee: Money;
  readonly taxTreatment: FeeTaxTreatment;
  /** Zero, stated, while the treatment is `none`. */
  readonly tax: Money;
  /** Always the fee plus the tax. */
  readonly total: Money;
  /** The payment provider and its reference for this invoice: what a checkout pays. */
  readonly payment: { readonly provider: string; readonly providerReference: string };
  readonly issuedAt: IsoDateTime;
  readonly paidAt: IsoDateTime | null;
  readonly voidedAt: IsoDateTime | null;
}

/**
 * `POST /listings/{listingId}/fee-invoices`, under an `Idempotency-Key`. The
 * body is empty, and a field in it is refused: the period, the fee and the
 * currency are the server's to decide (FEE-004, INV-B11).
 */
export type IssueListingFeeInvoiceRequest = Record<string, never>;

/** `GET /listings/{listingId}/fee-invoices`. */
export type ListingFeeInvoiceListQuery = CursorPageQuery;

/** One line of a receipt. */
export interface ListingFeeReceiptLine {
  readonly description: string;
  readonly amount: Money;
}

/**
 * `GET /listing-fee-invoices/{invoiceId}/receipt` (FEE-009, INV-B10): rebuilt
 * on every read from the invoice's stored figures and the ledger posting its
 * payment made. A tax line appears only when a tax was charged; none is
 * today.
 */
export interface ListingFeeReceiptView {
  readonly invoiceId: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly period: ListingFeePeriodView;
  readonly lines: readonly ListingFeeReceiptLine[];
  readonly total: Money;
  readonly paidAt: IsoDateTime;
  /** The ledger posting that recorded the payment. */
  readonly ledgerPostingId: Uuid;
  readonly providerReference: string;
}

/**
 * `POST /listing-fee-invoices/{invoiceId}/sandbox-payments`: what the
 * sandbox's hosted checkout would report. The outcome reaches the invoice
 * only as a signed provider event, through the same path a real provider's
 * delivery takes.
 */
export interface SandboxListingFeePaymentRequest {
  readonly outcome: 'processing' | 'succeeded' | 'failed';
}
