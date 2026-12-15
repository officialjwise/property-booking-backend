import type { IsoDateTime, Uuid } from './common/branded';

/**
 * Referrals (PRT-015 to PRT-022, INV-E6, DEC-21). `[GATE-DPIA]`: behind
 * `FEATURE_REFERRAL_TRACKING`, which production refuses until the impact
 * assessment is signed off.
 *
 * A platform administrator issues a partner a signed link to a listing, a
 * search or a storefront. The frontend sends the link's parameters to
 * `POST /referral-arrivals` when a visitor lands on it; the signature is
 * checked, so a forged or altered link records nothing. A counted arrival
 * returns an attribution token, which the frontend keeps in first-party
 * storage and claims for the visitor once they are signed in. No cookie is
 * set by this API, and nothing follows a person across other sites
 * (PRT-020).
 *
 * The model is last touch within `REFERRAL_ATTRIBUTION_DAYS` (30): an
 * enquiry, a confirmed viewing or an accepted booking is credited to the
 * partner whose counted arrival the person claimed last before it, if that
 * partner's agreement counts that kind of conversion. Otherwise nobody is
 * credited: an earlier partner never inherits a conversion. One conversion
 * is credited to one partner at most, which the database holds (INV-E6).
 */

/** What a referral link points at (PRT-015). */
export const ReferralTargetKind = {
  Listing: 'listing',
  /** A search: the target is the query string the link reproduces. */
  Search: 'search',
  /** An organization's storefront: the target is the organization's id. */
  Storefront: 'storefront',
} as const;
export type ReferralTargetKind = (typeof ReferralTargetKind)[keyof typeof ReferralTargetKind];

/** What a partner's agreement counts as a conversion (PRT-019). */
export const ReferralConversionKind = {
  Enquiry: 'enquiry',
  /** A viewing both sides confirmed. */
  Viewing: 'viewing',
  /** A reservation the listing organization accepted. */
  Booking: 'booking',
} as const;
export type ReferralConversionKind =
  (typeof ReferralConversionKind)[keyof typeof ReferralConversionKind];

/**
 * Why an arrival was recorded but not counted (PRT-022). The rules:
 *
 * - `bot`: the user agent is missing, or names a crawler, a monitor or a
 *   scripted client, by a published list of patterns;
 * - `internal`: the caller's account holds a platform role, or a support
 *   agent is acting as them;
 * - `self_referral`: the caller belongs to the organization that owns the
 *   link's listing or storefront.
 *
 * A conversion made by a member of the converting listing's organization is
 * never credited either, for the same reason.
 */
export const ReferralExclusion = {
  Bot: 'bot',
  Internal: 'internal',
  SelfReferral: 'self_referral',
} as const;
export type ReferralExclusion = (typeof ReferralExclusion)[keyof typeof ReferralExclusion];

/** `POST /admin/partners/{partnerId}/referral-terms`: a new version of what counts. */
export interface ApproveReferralTermsRequest {
  readonly conversionKind: ReferralConversionKind;
}

/** A version of a partner's referral terms. Versions are never changed. */
export interface ReferralTermsView {
  readonly partnerId: Uuid;
  readonly version: number;
  readonly conversionKind: ReferralConversionKind;
  readonly approvedAt: IsoDateTime;
}

/** `POST /admin/partners/{partnerId}/referral-links`. */
export interface IssueReferralLinkRequest {
  readonly targetKind: ReferralTargetKind;
  /** A listing's or an organization's id; for a search, its query string without `?`. */
  readonly target: string;
  /** Optional: lower-case letters, digits, `-` and `_`, at most 40. */
  readonly campaign?: string;
}

/**
 * A signed link's parameters. The frontend builds the URL for the target
 * and appends `query`; on arrival it sends the same parameters back.
 */
export interface ReferralLinkView {
  readonly partnerId: Uuid;
  readonly targetKind: ReferralTargetKind;
  readonly target: string;
  readonly campaign: string | null;
  /** HMAC-SHA256, hex, over the four values above. */
  readonly signature: string;
  /** `ref`, `rt`, `rtk`, `cmp` (when set) and `sig`, URL-encoded. */
  readonly query: string;
}

/** `POST /referral-arrivals`: the parameters of the link the visitor arrived by. */
export interface RecordReferralArrivalRequest {
  readonly partnerId: Uuid;
  readonly targetKind: ReferralTargetKind;
  readonly target: string;
  readonly campaign?: string;
  readonly signature: string;
}

export interface ReferralArrivalView {
  /** False when an exclusion applied: the arrival was recorded, and nothing will be credited from it. */
  readonly counted: boolean;
  readonly exclusion: ReferralExclusion | null;
  /**
   * Kept in first-party storage and sent to `POST /referral-arrivals/claims`
   * once the visitor is signed in. Null when not counted, or when the
   * visitor was signed in already: the arrival is theirs.
   */
  readonly attributionToken: string | null;
  /** When the arrival stops counting: the arrival plus the attribution window. */
  readonly expiresAt: IsoDateTime;
}

/** `POST /referral-arrivals/claims`. */
export interface ClaimReferralArrivalRequest {
  readonly attributionToken: string;
}

export interface ReferralClaimView {
  readonly claimed: true;
  readonly expiresAt: IsoDateTime;
}

/** `GET /partner/referral-report`: the calling partner's own figures, nobody else's (PRT-021, ANL-016). */
export interface PartnerReferralReport {
  readonly partnerId: Uuid;
  /** The period, `[from, until)`, in UTC. */
  readonly from: IsoDateTime;
  readonly until: IsoDateTime;
  /** Arrivals counted for attribution: the referred sessions. */
  readonly arrivalsCounted: number;
  /** Arrivals recorded and excluded, by rule. */
  readonly arrivalsExcluded: Readonly<Record<ReferralExclusion, number>>;
  /** Conversions credited to this partner, by kind. */
  readonly conversions: Readonly<Record<ReferralConversionKind, number>>;
  /**
   * Always null. No commission agreement is modelled, and no money for a
   * referral passes through the ledger, so there is no earned commission to
   * report rather than an invented one.
   */
  readonly earnedCommission: null;
  readonly attributionModel: 'last_touch';
  readonly attributionWindowDays: number;
}
