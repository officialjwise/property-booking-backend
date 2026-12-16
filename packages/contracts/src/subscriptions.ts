import type { AdPlacement } from './advertising';
import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { CursorPageQuery } from './common/pagination';
import type { Money } from './common/money';
import type { FeeTaxTreatment } from './fees';

/**
 * Subscriptions (ADS-020 to ADS-026, ORG-027 as CR-001 amends it).
 *
 * A subscription buys an organization capability, never listings. No plan
 * states a number of listings, an allowance, a quota or an overage, and
 * nothing about a subscription changes whether a listing is visible: that
 * is the publish gate's and the listing fee's alone. An organization pays
 * its subscription for capability and its listing fees per listing, and
 * neither reduces the other.
 *
 * What a plan grants is a closed set of named entitlements, read on every
 * request that depends on one, never cached. Without a subscription in
 * force, an organization holds the baseline: today's storefront, no
 * promoted placement, basic analytics, no partner feed, and the staff seats
 * the operator sets (none set: unlimited).
 *
 * Every path is relative to `/api/v1`.
 */

/** What a subscription grants, by name (ADS-020). There is nothing else. */
export interface Entitlements {
  /**
   * The promoted slots the organization's campaigns may deliver in
   * (`POST /organizations/{id}/ad-campaigns`). Empty: none.
   */
  readonly promotedPlacements: readonly AdPlacement[];
  /** How deep the organization's own analytics go (phase 8 slice 5). */
  readonly analyticsDepth: AnalyticsDepth;
  /** Whether its listings may be offered in partner feeds (phase 8 slice 4). */
  readonly feedAccess: boolean;
  /**
   * Members plus open invitations the organization may hold. Null:
   * unlimited. Lowering it never removes anyone: it stops new invitations
   * until the organization is back within it.
   */
  readonly staffSeats: number | null;
}

export const AnalyticsDepth = {
  Basic: 'basic',
  Advanced: 'advanced',
} as const;
export type AnalyticsDepth = (typeof AnalyticsDepth)[keyof typeof AnalyticsDepth];

/** The names an `ENTITLEMENT_REQUIRED` refusal gives in each detail's `field`. */
export const EntitlementName = {
  PromotedPlacements: 'promoted_placements',
  AnalyticsDepth: 'analytics_depth',
  FeedAccess: 'feed_access',
  StaffSeats: 'staff_seats',
} as const;
export type EntitlementName = (typeof EntitlementName)[keyof typeof EntitlementName];

/**
 * The days of the dunning sequence (ADS-024), counted from the first day a
 * subscription's cover does not reach: the invoice for it is unpaid.
 *
 * - day 0: `overdue`, a notice that it is due;
 * - day 3: `reminder`;
 * - day 7: `final_notice`, naming the day the entitlements end;
 * - day 14: the sequence completes. The entitlements end that day, on the
 *   next request, and the subscription lapses. The unpaid invoice is void.
 *
 * Until day 14 the entitlements stay in force. A cancelled subscription has
 * no sequence: it ends with its cover (ADS-025). Nor has a cover a
 * chargeback cut short: the entitlements end with the month it paid for
 * (FEE-019, settled for subscriptions on 2026-12-15).
 *
 * **The days are counted only while fee collection is on** (settled
 * 2026-12-15). While the platform cannot collect, the clock stops: no step
 * is written and nothing lapses. It resumes where it stopped, without
 * resetting, so each step and the end come later by the time collection was
 * off. A sequence that completed before collection stopped stays completed.
 */
export const SUBSCRIPTION_DUNNING_DAYS = 14;
export const DunningStep = {
  Overdue: 'overdue',
  Reminder: 'reminder',
  FinalNotice: 'final_notice',
} as const;
export type DunningStep = (typeof DunningStep)[keyof typeof DunningStep];
export const DUNNING_SCHEDULE: Readonly<Record<DunningStep, number>> = {
  overdue: 0,
  reminder: 3,
  final_notice: 7,
};

/**
 * - `pending`: subscribed, its first invoice not yet paid. Grants nothing.
 *   Unpaid when the dunning sequence would complete, it ends `never_paid`.
 * - `live`: covered by a paid month or a trial, or within the dunning
 *   sequence after its cover.
 * - `lapsed`: the dunning sequence completed unpaid.
 * - `ended`: cancelled, at the end of its cover, or never paid.
 */
export const SubscriptionState = {
  Pending: 'pending',
  Live: 'live',
  Lapsed: 'lapsed',
  Ended: 'ended',
} as const;
export type SubscriptionState = (typeof SubscriptionState)[keyof typeof SubscriptionState];

/** Where a subscription stands now, read at the request's instant. */
export const SubscriptionStanding = {
  /** Its first invoice is unpaid: nothing is granted yet. */
  Pending: 'pending',
  /** In a trial: granted, nothing paid yet. */
  Trial: 'trial',
  /** In a paid month. */
  Paid: 'paid',
  /**
   * Its cover has ended and the next month is unpaid: still granted, until
   * the sequence completes. An upgrade never causes it: the month in force
   * runs on, on the new version.
   */
  Dunning: 'dunning',
  /**
   * Nothing is granted: lapsed, ended, or cancelled and past its cover. Also
   * a live subscription between a month a chargeback ended and a later month
   * already paid for.
   */
  None: 'none',
} as const;
export type SubscriptionStanding = (typeof SubscriptionStanding)[keyof typeof SubscriptionStanding];

export const SubscriptionEndReason = {
  Cancelled: 'cancelled',
  Lapsed: 'lapsed',
  NeverPaid: 'never_paid',
} as const;
export type SubscriptionEndReason =
  (typeof SubscriptionEndReason)[keyof typeof SubscriptionEndReason];

export const SubscriptionInvoiceStatus = {
  Issued: 'issued',
  Paid: 'paid',
  Void: 'void',
} as const;
export type SubscriptionInvoiceStatus =
  (typeof SubscriptionInvoiceStatus)[keyof typeof SubscriptionInvoiceStatus];

/** Why an invoice was voided. Each voided invoice says. */
export const SubscriptionInvoiceVoidReason = {
  /** The dunning sequence completed with it unpaid. */
  Lapsed: 'lapsed',
  /** The subscription was cancelled before the month it is for. */
  Cancelled: 'cancelled',
  /** The first invoice was still unpaid when the sequence would complete. */
  NeverPaid: 'never_paid',
  /**
   * A plan change replaced it, unpaid, with an invoice for the same month at
   * the new version. An upgrade does too: its price applies from the next
   * invoice, and that is the one still unpaid.
   */
  Replaced: 'replaced',
} as const;
export type SubscriptionInvoiceVoidReason =
  (typeof SubscriptionInvoiceVoidReason)[keyof typeof SubscriptionInvoiceVoidReason];

/**
 * A version of a plan: its price, what it grants, its terms. Versions are
 * never changed; a new price or a new set of entitlements is a new version.
 */
export interface SubscriptionPlanVersionView {
  readonly id: Uuid;
  readonly planId: Uuid;
  readonly planCode: string;
  readonly planName: string;
  /** 1, 2, 3, ... per plan. */
  readonly version: number;
  /** Per calendar month, in the platform's billing currency. */
  readonly price: Money;
  readonly taxTreatment: FeeTaxTreatment;
  readonly entitlements: Entitlements;
  /** Days granted before the first invoice, once per organization per plan. Zero: none. */
  readonly trialDays: number;
  /** ADS-025: the terms, shown before purchase. */
  readonly terms: string;
  /** ADS-025: no plan refunds part of a month. Always false. */
  readonly partialPeriodRefund: false;
  readonly availableFrom: IsoDateTime;
  /**
   * ADS-026: a promotion's end. A subscriber's first month starting at or
   * after it is billed at the plan's standard version, with nobody acting.
   * Null for a standard version.
   */
  readonly endsAt: IsoDateTime | null;
}

/**
 * `GET /subscription-plans`. Public. Each plan, with the versions on offer
 * now: published, available, and not ended.
 */
export interface SubscriptionPlanView {
  readonly id: Uuid;
  readonly code: string;
  readonly name: string;
  readonly offers: readonly SubscriptionPlanVersionView[];
  readonly createdAt: IsoDateTime;
}

/** `POST /admin/subscription-plans`. Platform administrators, in person. */
export interface CreateSubscriptionPlanRequest {
  /** 2 to 40 characters of `a-z`, `0-9` and single hyphens. Never reused. */
  readonly code: string;
  readonly name: string;
}

/**
 * `POST /admin/subscription-plans/{planId}/versions`. Platform
 * administrators, in person. Priced in the platform's billing currency.
 * Never a number of listings: there is no field for one.
 */
export interface PublishSubscriptionPlanVersionRequest {
  /**
   * Per calendar month. More than zero, and in the platform's billing
   * currency; any other currency is refused with 422.
   */
  readonly price: Money;
  readonly entitlements: Entitlements;
  /** 0 to 90. */
  readonly trialDays: number;
  /** 20 to 20,000 characters. */
  readonly terms: string;
  /** Now if omitted; never in the past. */
  readonly availableFrom?: IsoDateTime;
  /** A promotion's end; the plan must already have a standard version. */
  readonly endsAt?: IsoDateTime;
}

/**
 * `POST /organizations/{organizationId}/subscription`, under an
 * `Idempotency-Key`. An administrator, in person. The version must be on
 * offer now, and its terms accepted: the request names the version whose
 * terms were shown (ADS-025).
 *
 * With a trial the organization has not had on this plan, the subscription
 * is live at once and its first invoice comes at the trial's end. Otherwise
 * it is `pending` with its first invoice issued, and grants nothing until
 * that is paid.
 */
export interface SubscribeRequest {
  readonly planVersionId: Uuid;
  readonly acceptTerms: true;
}

/**
 * `PATCH /organizations/{organizationId}/subscription`. An administrator,
 * in person. One change at a time.
 *
 * - `cancelAtPeriodEnd: true` ends it when its cover ends, with no refund
 *   and no dunning (ADS-025). A pending subscription ends at once. An
 *   unpaid invoice for a month not yet covered is voided.
 * - `cancelAtPeriodEnd: false` undoes that while the cover lasts.
 * - `nextPlanVersionId` changes the plan.
 *   - **An upgrade is in force at once, and priced from the next invoice**
 *     (the product owner's rule of 2026-12-15, as revised that day). A
 *     version dearer per month than the current one grants its entitlements
 *     from this request. The month already paid for runs out on it, as does
 *     a month paid in advance or a trial: no fresh month starts, and nothing
 *     is prorated, refunded or forfeited. `coveredUntil` does not move. The
 *     next invoice is at the new price: an unpaid one is replaced at once
 *     (`openInvoiceId` names the replacement), and otherwise the next is
 *     issued when it falls due. In the dunning sequence of an unpaid month,
 *     an upgrade reprices that month and its clock runs on. The response
 *     shows the new version as `plan`.
 *   - Any other version, the same price or cheaper, applies from the next
 *     month, as before (ADS-022). Null clears a change not yet in force. An
 *     unpaid invoice for that month is replaced by one for the new version.
 *   - **An upgrade is carried by one invoice before a downgrade takes
 *     effect** (the product owner's rule, later still on 2026-12-15). After
 *     an upgrade no invoice has charged yet, a cheaper version applies from
 *     the invoice after the one that first charges the upgraded price, not
 *     from the next one. That invoice, issued or unpaid, is left as it is.
 *     `nextPlanFrom` says when the change applies. An upgrade therefore
 *     always costs at least one month at the dearer rate. Cancelling is
 *     unchanged.
 *   - **The immediate upgrade belongs to the organization, once until it is
 *     paid for** (the product owner's rule of 2026-12-16). After an upgrade
 *     taken at once, until an invoice of the organization at its price is
 *     paid, the next upgrade waits for its invoice, on this subscription or
 *     a later one: cancelling and subscribing again does not reset it.
 *     `immediateUpgradeAvailable` says which applies before asking. A
 *     waiting upgrade is a change from the next month: the response keeps
 *     the current `plan`, shows the new version as `nextPlan` from
 *     `nextPlanFrom`, and leaves the entitlements as they are. The next
 *     invoice is at its price, and the upgrade is in force with the month
 *     that invoice pays for, from that month's first day when paid ahead,
 *     and from the payment when paid late, never before. Null, or the
 *     current version, withdraws it.
 *   - Refused `SUBSCRIPTION_STATE_INVALID` while pending or cancelling, and
 *     for an upgrade while a chargeback has left the subscription without
 *     cover until a later month begins.
 */
export interface ChangeSubscriptionRequest {
  readonly cancelAtPeriodEnd?: boolean;
  readonly nextPlanVersionId?: Uuid | null;
}

/** What an organization holds now, and why (ADS-020, ADS-021). */
export interface OrganizationEntitlementsView {
  readonly organizationId: Uuid;
  /** The instant they were read at: they are read again on every request. */
  readonly asOf: IsoDateTime;
  /** `baseline` when no subscription grants anything now. */
  readonly source: 'subscription' | 'baseline';
  readonly subscriptionId: Uuid | null;
  readonly planVersionId: Uuid | null;
  readonly standing: SubscriptionStanding;
  readonly entitlements: Entitlements;
  /** While a subscription grants them: the instant they end unless the next month is paid. */
  readonly entitledUntil: IsoDateTime | null;
}

/** The dunning sequence of an unpaid month (ADS-024). */
export interface SubscriptionDunningView {
  readonly invoiceId: Uuid | null;
  /** Day 0: the first day the cover does not reach. */
  readonly startedOn: IsoDate;
  /** The steps written so far, in order. */
  readonly stepsTaken: readonly DunningStep[];
  /**
   * Day 14: the entitlements end on this day unless it is paid, at its start
   * unless fee collection was off during the sequence. Time collection was
   * off moves it later; while it is off, it assumes collection resumes now.
   * The exact instant is `entitlements.entitledUntil`.
   */
  readonly lapsesOn: IsoDate;
  /** True while fee collection is off: the sequence's clock is stopped, and nothing can be paid. */
  readonly paused: boolean;
}

/**
 * `GET /organizations/{organizationId}/subscription`. Members and platform
 * finance and support staff. The organization's open subscription, or its
 * latest; `404` when it never had one.
 */
export interface SubscriptionView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly state: SubscriptionState;
  readonly standing: SubscriptionStanding;
  readonly plan: SubscriptionPlanVersionView;
  /** The version a plan change moves to, from `nextPlanFrom`. */
  readonly nextPlan: SubscriptionPlanVersionView | null;
  /**
   * The first day of the month `nextPlan` applies from; null with no change.
   * Usually the next month invoiced, `coveredUntil`. After an upgrade no
   * invoice has charged yet, a cheaper version waits one month more: the
   * next invoice is at the upgraded price, and the change applies from the
   * one after (ADR-0010, later still on 2026-12-15). An upgrade waiting for
   * its invoice applies from the next month invoiced, once that invoice is
   * paid (ADR-0010, 2026-12-16).
   */
  readonly nextPlanFrom: IsoDate | null;
  readonly cancelAtPeriodEnd: boolean;
  /**
   * The first day no paid month or trial still covers; null while pending.
   * A chargeback ends a month early, and this moves back to that day. An
   * upgrade does not move it.
   */
  readonly coveredUntil: IsoDate | null;
  readonly dunning: SubscriptionDunningView | null;
  readonly openInvoiceId: Uuid | null;
  readonly entitlements: OrganizationEntitlementsView;
  /**
   * Whether an upgrade asked for now is in force at once. False while the
   * organization has an upgrade it took at once and no invoice at that
   * upgrade's price has been paid since, on this subscription or an earlier
   * one: its next upgrade then waits for its invoice (the product owner's
   * rule of 2026-12-16). True again once such an invoice is paid. A screen
   * offering an upgrade says which before the administrator asks.
   */
  readonly immediateUpgradeAvailable: boolean;
  readonly termsAcceptedAt: IsoDateTime;
  readonly startedAt: IsoDateTime;
  readonly endedAt: IsoDateTime | null;
  readonly endReason: SubscriptionEndReason | null;
  readonly version: number;
}

/** One month of a subscription, invoiced (ADS-023). */
export interface SubscriptionInvoiceView {
  readonly id: Uuid;
  readonly subscriptionId: Uuid;
  readonly organizationId: Uuid;
  readonly planVersionId: Uuid;
  readonly status: SubscriptionInvoiceStatus;
  /** One calendar month, UTC dates, end exclusive. */
  readonly period: { readonly start: IsoDate; readonly end: IsoDate };
  readonly fee: Money;
  readonly taxTreatment: FeeTaxTreatment;
  readonly tax: Money;
  readonly total: Money;
  /** The payment provider and its reference for this invoice: what a checkout pays. */
  readonly payment: { readonly provider: string; readonly providerReference: string };
  readonly issuedAt: IsoDateTime;
  readonly paidAt: IsoDateTime | null;
  readonly voidedAt: IsoDateTime | null;
  readonly voidReason: SubscriptionInvoiceVoidReason | null;
}

/** `GET /organizations/{organizationId}/subscription-invoices`. Newest first. */
export type SubscriptionInvoiceListQuery = CursorPageQuery;

/** `POST /subscription-invoices/{invoiceId}/sandbox-payments`. Sandbox only. */
export interface SandboxSubscriptionPaymentRequest {
  readonly outcome: 'processing' | 'succeeded' | 'failed';
}
