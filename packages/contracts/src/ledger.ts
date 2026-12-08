import type { CurrencyCode, IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { FinanceAlertKind, LedgerAccountType, LedgerPostingKind } from './enums';

/**
 * The ledger, as finance staff read it (ADR-0004, PAY-024 to PAY-031).
 *
 * Every figure the platform shows is derived from these postings (PAY-056).
 * A posting is never changed: a correction is a reversal that names it.
 * The platform is a merchant of record for its own bookings and a
 * commission earner, and nothing here describes it as anything else
 * (PAY-001).
 */

/** An account the ledger keeps: one per type and currency, and per organization for a supplier. */
export interface LedgerAccountView {
  readonly type: LedgerAccountType;
  readonly currency: CurrencyCode;
  /** Set only on `supplier_liability`: the organization the platform owes. */
  readonly organizationId: Uuid | null;
}

export type LedgerSide = 'debit' | 'credit';

/** One line of a posting. `amount` is never negative; `side` says which way it moves. */
export interface LedgerLineView {
  readonly account: LedgerAccountView;
  readonly side: LedgerSide;
  readonly amount: Money;
}

/** What caused a posting: a verified provider event, or an audited internal decision. */
export interface LedgerPostingSourceView {
  readonly type: string;
  readonly id: string;
}

/** A detail a posting records to explain its amounts, such as the commission rate it used. */
export type LedgerDetailValue = string | number | boolean | null;

export interface LedgerPostingView {
  readonly id: Uuid;
  readonly kind: LedgerPostingKind;
  readonly currency: CurrencyCode;
  readonly source: LedgerPostingSourceView;
  readonly bookingId: Uuid | null;
  /** The provider's own reference for the money it moved; what reconciliation matches. */
  readonly externalReference: string | null;
  /** Set on a reversal: the posting it compensates. */
  readonly reversesPostingId: Uuid | null;
  /** Set when a later reversal compensates this posting. */
  readonly reversedByPostingId: Uuid | null;
  readonly reason: string;
  readonly details: Readonly<Record<string, LedgerDetailValue>>;
  /** When the money moved. The trial balance's date. */
  readonly effectiveAt: IsoDateTime;
  /** When the platform wrote it down. */
  readonly recordedAt: IsoDateTime;
  /** The person whose audited decision it is; null for a provider event or the platform itself. */
  readonly recordedBy: Uuid | null;
  readonly lines: readonly LedgerLineView[];
}

/** `POST /admin/ledger-postings/{postingId}/reversals` (PAY-026). */
export interface LedgerReversalRequest {
  /** Why the original was wrong. Recorded on the reversal and in the audit trail. */
  readonly reason: string;
}

/**
 * `POST /admin/currency-conversions` (PAY-029): moves an amount held in one
 * account from one currency into another, as two postings through the
 * conversion account, at a rate stated exactly and when it was quoted.
 */
export interface CurrencyConversionRequest {
  readonly accountType: LedgerAccountType;
  /** Required for `supplier_liability`, refused for any other account. */
  readonly organizationId?: Uuid;
  /** The amount converted, in the currency it is held in now. */
  readonly from: Money;
  readonly toCurrency: string;
  /**
   * Units of `toCurrency` per unit of `from.currency`, as a decimal string
   * with up to twelve places, so the rate is the one stated and never the
   * float nearest it: `"0.083512"`.
   */
  readonly rate: string;
  readonly rateQuotedAt: IsoDateTime;
  /** Where the rate came from, in words a reader can check. */
  readonly rateSource: string;
  readonly reason: string;
}

export interface CurrencyConversionView {
  readonly id: Uuid;
  readonly from: Money;
  readonly to: Money;
  readonly rate: string;
  readonly rateQuotedAt: IsoDateTime;
  readonly rateSource: string;
  readonly fromPostingId: Uuid;
  readonly toPostingId: Uuid;
  readonly recordedAt: IsoDateTime;
}

/**
 * One account type's position in one currency. Supplier liability is one
 * line, the control account over every organization: what the platform owes
 * each one is its statement.
 */
export interface TrialBalanceLineView {
  readonly accountType: LedgerAccountType;
  readonly debits: Money;
  readonly credits: Money;
  /** Debits less credits: positive for a debit balance, negative for a credit one. */
  readonly balance: Money;
}

export interface TrialBalanceCurrencyView {
  readonly currency: CurrencyCode;
  readonly totalDebits: Money;
  readonly totalCredits: Money;
  /** Debits equal credits. Anything else is an alert, not a figure (PAY-031). */
  readonly balanced: boolean;
  readonly lines: readonly TrialBalanceLineView[];
}

/** `GET /admin/trial-balance?asOf=` (PAY-031): every posting effective at or before `asOf`. */
export interface TrialBalanceView {
  readonly asOf: IsoDateTime;
  readonly postingCount: number;
  readonly balanced: boolean;
  readonly currencies: readonly TrialBalanceCurrencyView[];
}

/** Something finance must look at: raised once per condition, acknowledged once. */
export interface FinanceAlertView {
  readonly id: Uuid;
  readonly kind: FinanceAlertKind;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly summary: string;
  readonly details: Readonly<Record<string, LedgerDetailValue>>;
  readonly raisedAt: IsoDateTime;
  readonly acknowledgedAt: IsoDateTime | null;
  readonly acknowledgedBy: Uuid | null;
}
