import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { CursorPageQuery } from './common/pagination';
import type { ListingIntent } from './enums';

/**
 * Listing fees (ADR-0010, FEE-001 to FEE-016). The platform earns a monthly
 * fee for each listing, paid in advance by the organization that lists it.
 * Beside it the platform bills subscriptions (`subscriptions.ts`) and
 * advertising (`advertising.ts`), each for a service it gives. Every sum
 * it bills is its own revenue, and it keeps no money for anyone else
 * (FEE-013).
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
 * One entry of the fee schedule: the monthly fee for one listing intent,
 * from an instant on, in the platform's billing currency (ADR-0010, settled
 * 2026-12-13, FEE-018). A listing's price currency plays no part in it.
 * Never changed once recorded; a new fee is a new entry (FEE-002).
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
 *
 * Refused `LISTING_FEE_COLLECTION_OFF` while fee collection is switched off
 * (FEE-017): the schedule is append-only, so a fee scheduled then could not
 * be taken back, and nobody could pay it.
 */
export interface ScheduleListingFeeRequest {
  readonly intent: ListingIntent;
  /**
   * For one month of one listing. More than zero, and in the platform's
   * billing currency (FEE-018); any other currency is refused with 422.
   */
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
  /**
   * Never paid, and replaced by a fresh invoice: once its period had begun,
   * or when a chargeback uncovered earlier dates (FEE-021). Final.
   */
  Void: 'void',
} as const;
export type ListingFeeInvoiceStatus =
  (typeof ListingFeeInvoiceStatus)[keyof typeof ListingFeeInvoiceStatus];

/**
 * A listing's paid or invoiced dates, as calendar dates in its property's
 * time zone. `end` is exclusive: the period from 2027-03-01 to 2027-04-01 is
 * March. Usually one month. Shorter when it bills dates a chargeback left
 * uncovered before a period already paid, and it then costs the full monthly
 * fee all the same: nothing is pro-rated (FEE-021).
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
 * currency are the server's to decide (FEE-004, INV-B11). The currency is
 * the fee's, the platform's billing currency, whatever the listing is
 * priced in (FEE-018).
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
 * `GET /listing-fee-invoices/{invoiceId}/receipt` (FEE-009, INV-B13): rebuilt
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

/* -------------------------------------------------------- fee standing */

/**
 * Where a listing stands for its listing fee at the moment it is read
 * (FEE-010, INV-D8). The publish gate, the public read and the fee jobs all
 * ask the database's one answer to this question.
 *
 * The clock that lapses a listing stops while fee collection is off, and
 * resumes without resetting (settled 2026-12-15). Switching payments off
 * never takes down the catalogue.
 */
export const ListingFeeStandingState = {
  /** No fee is in force for the listing's intent: nothing is owed, and it may publish. */
  NotOwed: 'not_owed',
  /** A paid period covers today, in the property's calendar. */
  Paid: 'paid',
  /**
   * Already published when the first fee for its intent took effect, and
   * that fee's first month has not run: it stays published while it pays.
   * Time fee collection was off does not count towards the month. It may
   * not publish again from here without paying.
   */
  ResponseWindow: 'response_window',
  /**
   * Published, and its paid period has ended with nothing paid after it, but
   * fee collection was off during the month before that end, so it has not
   * lapsed yet: it stays published for as long as collection was off in
   * that month (`overdue.lapsesAt`), and while collection is still off.
   * Never after a period a chargeback ended. It may not publish again from
   * here without paying.
   */
  Overdue: 'overdue',
  /** A fee is owed and nothing covers today: it may not publish, and lapses if published. */
  Unpaid: 'unpaid',
} as const;
export type ListingFeeStandingState =
  (typeof ListingFeeStandingState)[keyof typeof ListingFeeStandingState];

/** The paid period covering today, with the invoice that bought it. */
export interface ListingFeeCurrentPeriodView extends ListingFeePeriodView {
  readonly invoiceId: Uuid;
}

/** How long a listing published before the first fee has to pay it. */
export interface ListingFeeResponseWindowView {
  /**
   * The date its window ends, in the property's calendar: one calendar month
   * after the first fee's day, at its start, unless fee collection was off
   * during the window. Time collection was off moves it later.
   */
  readonly endsOn: IsoDate;
  /**
   * The instant the window ends: the start of `endsOn` where the property
   * stands, later by the time collection was off. While collection is off,
   * as if it resumed now.
   */
  readonly endsAt: IsoDateTime;
  /** Whole seconds left, never negative. */
  readonly secondsLeft: number;
  /** True while fee collection is off: the window's clock is stopped, and nothing can be paid. */
  readonly paused: boolean;
  readonly timeZone: string;
}

/**
 * A listing whose paid period ended while fee collection was off, or soon
 * after it was: how long it stays published (settled 2026-12-15).
 */
export interface ListingFeeOverdueView {
  /** The first date no paid period covered, in the property's calendar. */
  readonly coverEndedOn: IsoDate;
  /**
   * The instant it lapses unless the next period is paid: the start of
   * `coverEndedOn`, later by the time fee collection was off during the
   * month before it. While collection is off, as if it resumed now.
   */
  readonly lapsesAt: IsoDateTime;
  /** Whole seconds left, never negative. */
  readonly secondsLeft: number;
  /** True while fee collection is off: the clock is stopped, and nothing can be paid. */
  readonly paused: boolean;
  readonly timeZone: string;
}

/**
 * `GET /listings/{listingId}/fee-standing` (FEE-020): what the listing's
 * organization needs for its billing screen. Read by any member of the
 * listing organization and by invoice staff; anyone else is told it does
 * not exist.
 */
export interface ListingFeeStandingView {
  readonly listingId: Uuid;
  /** When this was read. Every figure below is as of this instant. */
  readonly asOf: IsoDateTime;
  readonly standing: ListingFeeStandingState;
  /** Whether a fee is owed for the listing at all: false exactly when `standing` is `not_owed`. */
  readonly owed: boolean;
  /** The fee in force for the listing's intent, which its next invoice would carry; null when none is. */
  readonly fee: Money | null;
  /** The paid period covering today; null when none does. */
  readonly currentPeriod: ListingFeeCurrentPeriodView | null;
  /**
   * The first date no paid period covers, counting from today; null when
   * no paid period covers today. A renewal already paid extends it.
   */
  readonly paidUntil: IsoDate | null;
  /** Set only while `standing` is `response_window`. */
  readonly responseWindow: ListingFeeResponseWindowView | null;
  /** Set only while `standing` is `overdue`. */
  readonly overdue: ListingFeeOverdueView | null;
  /** The unpaid invoice awaiting payment, if there is one. */
  readonly openInvoice: {
    readonly id: Uuid;
    readonly total: Money;
    readonly period: ListingFeePeriodView;
  } | null;
}

/* ------------------------------------------------------------- disputes */

/**
 * A dispute the payer's bank raised against a fee payment (PAY-053). The
 * money is taken back only when the dispute is lost: that is the chargeback
 * (FEE-019).
 */
export const ListingFeeDisputeStatus = {
  /** Raised; evidence not yet submitted. */
  Open: 'open',
  /** Evidence from the stored snapshots and the ledger went to the provider (PAY-054). */
  EvidenceSubmitted: 'evidence_submitted',
  /** Decided for the platform: the payment stands. Final. */
  Won: 'won',
  /**
   * Decided against the platform: the payment is charged back. A reversal is
   * posted, the period it bought is ended, and the listing lapses. Final.
   */
  Lost: 'lost',
} as const;
export type ListingFeeDisputeStatus =
  (typeof ListingFeeDisputeStatus)[keyof typeof ListingFeeDisputeStatus];

/** What the platform holds on the disputed payment, assembled from stored records only (PAY-054). */
export interface ListingFeeDisputeEvidenceView {
  /** The invoice as it was issued: its figures were fixed then and never changed. */
  readonly invoice: ListingFeeInvoiceView;
  /** The schedule entry the fee came from. */
  readonly scheduledFee: {
    readonly id: Uuid;
    readonly fee: Money;
    readonly effectiveFrom: IsoDateTime;
  };
  /** Every provider event recorded for the invoice's payment, oldest first. */
  readonly providerEvents: ReadonlyArray<{
    readonly providerEventId: string;
    readonly type: string;
    readonly amount: Money;
    readonly occurredAt: IsoDateTime;
    readonly outcome: string;
  }>;
  /** The ledger postings sourced to the invoice, and any reversal of them. */
  readonly ledgerPostings: ReadonlyArray<{
    readonly id: Uuid;
    readonly kind: string;
    readonly amount: Money;
    readonly effectiveAt: IsoDateTime;
    readonly reversesPostingId: Uuid | null;
  }>;
  /** The period the payment bought, if it bought one. */
  readonly period: ListingFeePeriodView | null;
  /** A SHA-256 over the canonical form of everything above: what was submitted, exactly. */
  readonly digest: string;
}

export interface ListingFeeDisputeView {
  readonly id: Uuid;
  readonly invoiceId: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly status: ListingFeeDisputeStatus;
  readonly amount: Money;
  readonly payment: { readonly provider: string; readonly providerReference: string };
  readonly openedAt: IsoDateTime;
  readonly evidenceSubmittedAt: IsoDateTime | null;
  readonly decidedAt: IsoDateTime | null;
  /** Set once the dispute is lost: the reversal and the date the period stopped covering. */
  readonly chargeback: {
    readonly reversalPostingId: Uuid | null;
    readonly periodEndedOn: IsoDate;
    readonly chargedBackAt: IsoDateTime;
  } | null;
}

/**
 * `GET /admin/listing-fee-disputes/{disputeId}`, and the answer to submitting
 * its evidence: the dispute with what was submitted, exactly, once it was.
 */
export interface ListingFeeDisputeDetailView extends ListingFeeDisputeView {
  readonly evidence: ListingFeeDisputeEvidenceView | null;
}

/** `GET /admin/listing-fee-disputes`, newest first. */
export interface ListingFeeDisputeListQuery extends CursorPageQuery {
  readonly status?: ListingFeeDisputeStatus;
}

/**
 * `POST /admin/listing-fee-disputes/{disputeId}/evidence` (PAY-054). The
 * evidence is assembled by the server from what it stored; the body only
 * says why it is being sent. Finance staff, in person.
 */
export interface SubmitListingFeeDisputeEvidenceRequest {
  readonly note: string;
}

/**
 * `POST /listing-fee-invoices/{invoiceId}/sandbox-disputes`: what the
 * sandbox's provider would report about a dispute on the invoice's payment.
 * It reaches the platform only as a signed provider event. Sandbox only.
 */
export interface SandboxListingFeeDisputeRequest {
  readonly outcome: 'opened' | 'won' | 'lost';
}

/* -------------------------------------------------------- reconciliation */

/** What one line of a reconciliation, or one provider event, came to (PAY-020, PAY-050). */
export const FeeReconciliationOutcome = {
  /** In the platform's records and the provider's settlement report alike. */
  Matched: 'matched',
  /** In both, with a different amount or currency. */
  Mismatched: 'mismatched',
  /** In the platform's records and not in the provider's report. */
  Missing: 'missing',
  /** In the provider's report and not in the platform's records. */
  Unexpected: 'unexpected',
  /** A verified payment for an amount other than the invoice's total: it paid nothing. */
  AmountMismatch: 'amount_mismatch',
  /** A second payment of an invoice already paid. */
  InvoiceAlreadyPaid: 'invoice_already_paid',
  /** A payment of an invoice replaced after its period began unpaid. */
  InvoiceVoid: 'invoice_void',
  /** A verified dispute event for a payment the platform has no invoice for. */
  UnmatchedDispute: 'unmatched_dispute',
  /** A chargeback of a payment that paid no invoice: nothing to reverse, money to account for. */
  DisputeOnUnpaidInvoice: 'dispute_on_unpaid_invoice',
  /**
   * A dispute of a subscription payment. Recorded for finance; nothing is
   * reversed by the platform yet, and the subscription's months stand.
   */
  SubscriptionDispute: 'subscription_dispute',
} as const;
export type FeeReconciliationOutcome =
  (typeof FeeReconciliationOutcome)[keyof typeof FeeReconciliationOutcome];

/** Which way the money went. */
export const FeeReconciliationKind = {
  Payment: 'payment',
  Chargeback: 'chargeback',
} as const;
export type FeeReconciliationKind =
  (typeof FeeReconciliationKind)[keyof typeof FeeReconciliationKind];

/**
 * `POST /admin/fee-reconciliation-runs` (PAY-050, PAY-051). Compares the
 * platform's fee payments and chargebacks on one settlement date with the
 * provider's settlement report for it. Running it again with the same report
 * gives the same result and writes nothing.
 */
export interface StartFeeReconciliationRunRequest {
  /** The provider's settlement date, UTC. Not in the future. */
  readonly settlementDate: IsoDate;
}

export interface FeeReconciliationRunView {
  readonly id: Uuid;
  readonly provider: string;
  readonly settlementDate: IsoDate;
  readonly matched: number;
  readonly mismatched: number;
  readonly missing: number;
  readonly unexpected: number;
  /** A SHA-256 over the run's items: equal digests, equal results. */
  readonly resultDigest: string;
  readonly ranAt: IsoDateTime;
  /** True when an identical run was already recorded: this one wrote nothing. */
  readonly replayed: boolean;
}

export interface FeeReconciliationResolutionView {
  readonly resolvedAt: IsoDateTime;
  readonly resolvedBy: Uuid;
  readonly note: string;
}

/** One item of the finance queue (PAY-052). Never edited: a resolution is recorded beside it. */
export interface FeeReconciliationItemView {
  readonly id: Uuid;
  readonly origin: 'provider_event' | 'settlement';
  readonly outcome: FeeReconciliationOutcome;
  readonly kind: FeeReconciliationKind;
  readonly provider: string;
  /** The provider's event or transaction this is about. */
  readonly providerEventId: string | null;
  readonly providerReference: string | null;
  /** The listing-fee invoice it concerns, if any. */
  readonly invoiceId: Uuid | null;
  /** The subscription invoice it concerns, if any. Never set with `invoiceId`. */
  readonly subscriptionInvoiceId: Uuid | null;
  readonly settlementDate: IsoDate | null;
  /** What the platform recorded; null when it recorded nothing. */
  readonly platformAmount: Money | null;
  /** What the provider reported; null when it reported nothing. */
  readonly providerAmount: Money | null;
  readonly note: string;
  readonly foundAt: IsoDateTime;
  /** Whole days since it was found: how long it has waited. */
  readonly ageDays: number;
  /** Null while it is open. A matched item needs none. */
  readonly resolution: FeeReconciliationResolutionView | null;
}

/** `GET /admin/fee-reconciliation-items`: the open queue by default, oldest first. */
export interface FeeReconciliationItemListQuery extends CursorPageQuery {
  /** `false` lists every item, matched and resolved ones included. Defaults to the open queue. */
  readonly open?: boolean;
}

/** `POST /admin/fee-reconciliation-items/{itemId}/resolutions`. Finance staff, in person. */
export interface ResolveFeeReconciliationItemRequest {
  /** What finance found and did. */
  readonly note: string;
}
