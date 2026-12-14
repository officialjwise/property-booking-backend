import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { OrganizationType } from './enums';
import type { ImageContentType } from './media';
import type { TrustSignal } from './moderation';
import type { ProfileImageStatus } from './profile-images';

/**
 * Storefronts (ADS-001 to ADS-006): an organization's public page.
 *
 * A storefront is public only while every one of its conditions holds:
 * the organization is active, its legal verification is in date, a
 * moderator has approved its content, nothing has taken its profile down,
 * and, in a market that licenses agency practice, at least one of its
 * active members holds a valid licence to show. The first two are the
 * publish gate's own organization conditions, evaluated by the same code
 * at the instant of the request, so a storefront is gone the moment either
 * lapses, before any job runs. Anyone else is told `404`.
 *
 * Every path is relative to `/api/v1`.
 */

/**
 * The branding asset types a storefront may carry (ADS-003). Nothing else
 * is accepted, by the API or by the database. Each is a JPEG or PNG,
 * checked by its content, stripped of metadata and malware-scanned before
 * it is stored.
 */
export const StorefrontAssetKind = {
  Logo: 'logo',
  Banner: 'banner',
} as const;
export type StorefrontAssetKind = (typeof StorefrontAssetKind)[keyof typeof StorefrontAssetKind];

/**
 * A revision of a storefront's content. Nothing is public until a moderator
 * approves it (ADS-003). The public page shows the latest approved revision;
 * a newer one waiting for review changes nothing until it is approved.
 */
export const StorefrontRevisionStatus = {
  /** Waiting for a moderator. At most one per storefront. */
  Submitted: 'submitted',
  /** Approved by a moderator. The latest approved revision is the one shown. */
  Approved: 'approved',
  /** Refused by a moderator, with a reason. Never shown. */
  Rejected: 'rejected',
  /** Replaced by a newer submission before any moderator decided it. Never shown. */
  Superseded: 'superseded',
} as const;
export type StorefrontRevisionStatus =
  (typeof StorefrontRevisionStatus)[keyof typeof StorefrontRevisionStatus];

/** A moderator's decision on a submitted revision. */
export const StorefrontReviewOutcome = {
  Approved: 'approved',
  Rejected: 'rejected',
} as const;
export type StorefrontReviewOutcome =
  (typeof StorefrontReviewOutcome)[keyof typeof StorefrontReviewOutcome];

/**
 * Why a storefront is not public right now. Every unmet condition is
 * listed, never only the first.
 */
export const StorefrontCondition = {
  /** ADS-001, ADS-002: the organization is `active`. The publish gate's condition. */
  OrganizationActive: 'organization_active',
  /** ADS-001, ADS-002: its legal verification is in date. The publish gate's condition. */
  OrganizationVerified: 'organization_verified',
  /**
   * ADS-004: in a market that licenses agency practice, an active member
   * holds a valid licence, so there is one to show.
   */
  LicenceValid: 'licence_valid',
  /** ADS-003: a moderator has approved a revision of its content. */
  ContentApproved: 'content_approved',
  /** TRU-029: the organization's profile is not taken down. */
  NotTakenDown: 'not_taken_down',
} as const;
export type StorefrontCondition = (typeof StorefrontCondition)[keyof typeof StorefrontCondition];

/**
 * Why submitted content was refused before it reached a moderator: the
 * `rule` of each `STOREFRONT_CLAIM_REFUSED` detail.
 */
export const StorefrontClaimRule = {
  /**
   * ADS-003: wording that implies the platform endorses the organization,
   * or that claims an affiliation. The only affiliations a storefront shows
   * are the platform's own trust signals, computed from verifications.
   */
  Endorsement: 'endorsement',
  /**
   * ADS-006 `[GATE-LEGAL]`: a claim about price, yield, guaranteed return
   * or legal status, from the content standard in force.
   */
  UnsubstantiatedClaim: 'unsubstantiated_claim',
} as const;
export type StorefrontClaimRule = (typeof StorefrontClaimRule)[keyof typeof StorefrontClaimRule];

/** The storefront's text and branding, as submitted for review. */
export interface StorefrontContent {
  /** At most 120 characters. */
  readonly tagline: string | null;
  /** At most 2000 characters. */
  readonly about: string | null;
  /** A colour as `#rrggbb`, lower case. */
  readonly accentColour: string | null;
  /** A scanned asset of kind `logo` that belongs to this storefront. */
  readonly logoAssetId: Uuid | null;
  /** A scanned asset of kind `banner` that belongs to this storefront. */
  readonly bannerAssetId: Uuid | null;
}

/**
 * `POST /organizations/{organizationId}/storefront`. Administrators only.
 * Claims the slug and creates the storefront, with no content: it is not
 * public until a revision is approved.
 */
export interface CreateStorefrontRequest {
  /**
   * 3 to 60 characters of `a-z`, `0-9` and single hyphens, not starting or
   * ending with one. Some words are reserved: none that could pass for the
   * platform's own page or imply its endorsement.
   */
  readonly slug: string;
}

/**
 * `PATCH /organizations/{organizationId}/storefront`. Administrators only.
 * Changing the slug releases the old one. A released slug cannot be taken
 * by another organization for 90 days (ADS-005); the organization that
 * released it may take it back.
 */
export interface UpdateStorefrontRequest {
  readonly slug: string;
}

/**
 * `POST /organizations/{organizationId}/storefront/revisions`.
 * Administrators only. Screened for endorsement and for the claims the
 * content standard in force names, then queued for a moderator. A revision
 * already waiting is superseded.
 */
export type SubmitStorefrontRevisionRequest = Partial<StorefrontContent>;

/** `POST /storefront-revisions/{revisionId}/decisions`. Moderators only. */
export interface DecideStorefrontRevisionRequest {
  readonly outcome: StorefrontReviewOutcome;
  /** Why, in a sentence: shown to the organization. 3 to 1000 characters. */
  readonly reason: string;
}

/** A branding asset, as its organization and moderators see it. */
export interface StorefrontAssetView {
  readonly id: Uuid;
  readonly kind: StorefrontAssetKind;
  readonly status: ProfileImageStatus;
  readonly contentType: ImageContentType;
  readonly byteSize: number;
  readonly uploadedAt: IsoDateTime;
  /**
   * Where members and moderators fetch it, relative to `/api/v1`; null
   * while quarantined. The public reaches an asset only through the
   * storefront that shows it.
   */
  readonly url: string | null;
}

/** A revision, as its organization and moderators see it. */
export interface StorefrontRevisionView extends StorefrontContent {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  /** 1, 2, 3, ... per storefront. */
  readonly version: number;
  readonly status: StorefrontRevisionStatus;
  /** The content standard it was screened and reviewed under (ADS-006). */
  readonly contentStandardVersion: string;
  readonly submittedAt: IsoDateTime;
  readonly decidedAt: IsoDateTime | null;
  /** The moderator's reason, once decided. */
  readonly decisionReason: string | null;
}

/**
 * `GET /organizations/{organizationId}/storefront`. Members and platform
 * staff. Whether it is public now, and if not, every reason.
 */
export interface StorefrontView {
  readonly organizationId: Uuid;
  readonly slug: string;
  /** Public at this instant. */
  readonly live: boolean;
  /** Empty exactly when `live`. */
  readonly unmetConditions: readonly StorefrontCondition[];
  /** The latest approved revision: what the public sees while `live`. */
  readonly approvedRevision: StorefrontRevisionView | null;
  /** The revision waiting for a moderator, if any. */
  readonly pendingRevision: StorefrontRevisionView | null;
  readonly createdAt: IsoDateTime;
}

/**
 * A licence shown on a storefront (ADS-004): only where the market requires
 * one, only while valid, and only the licence's own particulars, never the
 * holder's name or account.
 */
export interface StorefrontLicence {
  readonly number: string;
  readonly class: string;
  readonly issuingAuthority: string;
  /** The last day it is valid, as printed on it. */
  readonly expiresOn: IsoDate;
}

/**
 * `GET /storefronts/{slug}`. Public. `404` unless public at this instant.
 *
 * Built from an allowlist: the organization's public name, type and
 * country; its approved content; trust signals computed from verifications
 * in force; and licences where the market requires them. No evidence, no
 * address, no coordinate, no person's name or contact detail.
 */
export interface PublicStorefront {
  readonly slug: string;
  readonly organization: {
    readonly id: Uuid;
    readonly displayName: string;
    readonly type: OrganizationType;
    readonly countryCode: string;
  };
  readonly tagline: string | null;
  readonly about: string | null;
  readonly accentColour: string | null;
  /** Relative to `/api/v1`. */
  readonly logoUrl: string | null;
  /** Relative to `/api/v1`. */
  readonly bannerUrl: string | null;
  /**
   * The platform's only statement about the organization: verifications in
   * force, each gone the moment it lapses. Nothing the organization writes
   * can add one.
   */
  readonly trustSignals: readonly TrustSignal[];
  /** True where the market licenses agency practice (ADS-004). */
  readonly licenceRequired: boolean;
  /** Valid licences of active members; empty when `licenceRequired` is false. */
  readonly licences: readonly StorefrontLicence[];
  /** When the content shown was approved. */
  readonly updatedAt: IsoDateTime;
}

/**
 * `GET /storefront-content-standard`. Public. The rules on claims a
 * storefront's content is screened and reviewed against (ADS-006,
 * `[GATE-LEGAL]`). A version's words never change: new words are a new
 * version, added by a platform administrator with no code change.
 */
export interface StorefrontContentStandardView {
  readonly version: string;
  readonly text: string;
  /** Phrases refused in a storefront's text, matched case-insensitively as whole words. */
  readonly screenedPhrases: readonly string[];
  /** Marked placeholder wording, never reviewed by counsel. Production refuses it. */
  readonly isPlaceholder: boolean;
  readonly createdAt: IsoDateTime;
}

/** `POST /admin/storefront-content-standards`. Platform administrators, in person. */
export interface CreateStorefrontContentStandardRequest {
  /** 1 to 64 characters of letters, digits, `.` and `-`, not starting with `placeholder`. */
  readonly version: string;
  /** 20 to 8000 characters. */
  readonly text: string;
  /** 1 to 200 phrases, each 2 to 80 characters. */
  readonly screenedPhrases: readonly string[];
}
