import type { IsoDateTime, Uuid } from './common/branded';
import type { PageInfo } from './common/pagination';
import type { ListingIntent, PropertyType } from './enums';
import type { ListingPrice, PublicLand, PublicLocation, PublicUnit } from './listings';
import type { PublicMediaItem } from './media';

/**
 * Partners and the partner feed (PRT-001 to PRT-014; INV-E1 to INV-E3).
 *
 * A partner is a contracted outside party that reads a feed of published
 * listings, read-only, with credentials of its own that belong to no user
 * account. It reads nothing until a platform administrator records its
 * contract and approves a scope, and its access ends by itself when the
 * contract does. What it reads is built field by field from a closed
 * catalogue (`PartnerFeedField`): a field the catalogue does not name, or
 * the partner's scope does not include, has no way to reach it.
 *
 * Every partner path is under `/api/v1/partner/`, authenticated by the
 * `X-Partner-Key` header. A request carrying that header anywhere else is
 * refused `403 PARTNER_SURFACE_ONLY`.
 */

export const PartnerType = {
  /** A first-party site of the platform's own. */
  SisterSite: 'sister_site',
  /** An outside party that republishes listings under a contract. */
  Distribution: 'distribution',
  /** An outside party that sends visitors, and is credited for them (phase 8 slice 5). */
  Affiliate: 'affiliate',
} as const;
export type PartnerType = (typeof PartnerType)[keyof typeof PartnerType];

/** What an administrator has set. Access also needs a contract in force and an approved scope. */
export const PartnerState = {
  Active: 'active',
  Suspended: 'suspended',
} as const;
export type PartnerState = (typeof PartnerState)[keyof typeof PartnerState];

/** Credentials are issued per environment and per integration (PRT-002). */
export const PartnerEnvironment = {
  Sandbox: 'sandbox',
  Production: 'production',
} as const;
export type PartnerEnvironment = (typeof PartnerEnvironment)[keyof typeof PartnerEnvironment];

/**
 * Every listing field a partner can ever be given (PRT-008, PRT-010). A
 * scope names some of them; the feed builds each item from these alone, so
 * a field added to a listing reaches no partner until it is added here, in
 * a reviewed change, and then to a partner's approved scope.
 *
 * None carries personal data, evidence, notes or lead data (PRT-009). Each
 * is what the public listing page already shows, at the precision the
 * listing's address policy allows.
 */
export const PartnerFeedField = {
  Intent: 'intent',
  Title: 'title',
  Description: 'description',
  Price: 'price',
  PropertyType: 'propertyType',
  Unit: 'unit',
  Land: 'land',
  Location: 'location',
  Media: 'media',
  PublishedAt: 'publishedAt',
  ExpiresAt: 'expiresAt',
} as const;
export type PartnerFeedField = (typeof PartnerFeedField)[keyof typeof PartnerFeedField];

/**
 * One listing in a partner's feed: its id, and each field its scope names,
 * no other. A field outside the scope is absent, not null.
 */
export interface PartnerFeedListing {
  readonly listingId: Uuid;
  readonly intent?: ListingIntent;
  readonly title?: string;
  readonly description?: string | null;
  readonly price?: ListingPrice;
  readonly propertyType?: PropertyType | null;
  readonly unit?: PublicUnit | null;
  readonly land?: PublicLand | null;
  readonly location?: PublicLocation;
  readonly media?: readonly PublicMediaItem[];
  readonly publishedAt?: IsoDateTime;
  readonly expiresAt?: IsoDateTime;
}

export const PartnerFeedChangeKind = {
  Upsert: 'upsert',
  Delete: 'delete',
} as const;
export type PartnerFeedChangeKind =
  (typeof PartnerFeedChangeKind)[keyof typeof PartnerFeedChangeKind];

/**
 * One change in a partner's feed (PRT-012), in the order they were
 * recorded. A listing that stops being offered is a `delete`, never an
 * omission: withdrawn, expired, taken down, lapsed for its listing fee, its
 * organization suspended, its organization's feed access ended, or now
 * outside the partner's scope.
 */
export type PartnerFeedChange =
  | {
      /** The position after which to resume; opaque, increasing. */
      readonly sequence: string;
      readonly listingId: Uuid;
      readonly change: typeof PartnerFeedChangeKind.Upsert;
      /** As it is at the moment of the read, not as it was when the change was recorded. */
      readonly listing: PartnerFeedListing;
    }
  | {
      readonly sequence: string;
      readonly listingId: Uuid;
      readonly change: typeof PartnerFeedChangeKind.Delete;
    };

/**
 * `GET /partner/listing-changes?cursor=&limit=`. The partner's own changes
 * after the cursor, oldest first, at most 100 a page. With no cursor, from
 * the start. Every `upsert` is read again at the moment of the request, and
 * one no longer offered to this partner is served as a `delete`, so a page
 * never carries a listing that is not offered now.
 *
 * Unlike other collections, `nextCursor` is always set: a partner that has
 * read everything polls again from it. `hasNextPage` says whether more
 * changes were waiting when the page was read.
 *
 * Rate limited per partner, and capped per day at its agreed volume
 * (PRT-013).
 */
export interface PartnerFeedPage {
  readonly items: readonly PartnerFeedChange[];
  readonly pageInfo: PageInfo & { readonly nextCursor: string };
}

/** `GET /partner/profile`: what the calling partner holds now. */
export interface PartnerProfileView {
  readonly partnerId: Uuid;
  readonly legalName: string;
  readonly fields: readonly PartnerFeedField[];
  readonly intents: readonly ListingIntent[];
  readonly rateLimitPerMinute: number;
  readonly dailyItemVolume: number;
  readonly contractEndsAt: IsoDateTime;
  /** The environment of the credential that made this request. */
  readonly environment: PartnerEnvironment;
}

/* ------------------------------------------------------------ administration */

/**
 * Why a partner is refused now, or null when it may read (PRT-005, PRT-007).
 * Read at every request from the clock and the records: nothing has to run
 * for a contract's end to end access, and no person has to act.
 */
export const PartnerAccessRefusal = {
  /** The feed is switched off for every partner (`FEATURE_PARTNER_FEED`). */
  FeedOff: 'feed_off',
  Suspended: 'suspended',
  /** No contract reference recorded. */
  NoContract: 'no_contract',
  /** Before the contract starts. */
  ContractNotStarted: 'contract_not_started',
  /** At or after the contract ends: every credential is refused from that instant. */
  ContractEnded: 'contract_ended',
  /** No scope approved, or one naming no field or no intent: the default scope is empty. */
  NoScope: 'no_scope',
} as const;
export type PartnerAccessRefusal = (typeof PartnerAccessRefusal)[keyof typeof PartnerAccessRefusal];

/** PRT-001. Platform administrators only. */
export interface PartnerView {
  readonly id: Uuid;
  readonly legalName: string;
  readonly type: PartnerType;
  readonly contactName: string;
  readonly contactEmail: string;
  readonly contractReference: string | null;
  readonly contractStartsAt: IsoDateTime | null;
  readonly contractEndsAt: IsoDateTime | null;
  /** The scope in force; null until one is approved, so the default is empty. */
  readonly scope: PartnerScopeView | null;
  readonly rateLimitPerMinute: number;
  readonly dailyItemVolume: number;
  readonly state: PartnerState;
  /** Null when it may read now. */
  readonly accessRefusal: PartnerAccessRefusal | null;
  readonly createdAt: IsoDateTime;
  readonly version: number;
}

export interface PartnerScopeView {
  readonly version: number;
  readonly fields: readonly PartnerFeedField[];
  readonly intents: readonly ListingIntent[];
  readonly approvedAt: IsoDateTime;
  readonly reason: string;
}

/** `POST /admin/partners`. Born with no contract and an empty scope: it can read nothing. */
export interface CreatePartnerRequest {
  readonly legalName: string;
  readonly type: PartnerType;
  readonly contactName: string;
  readonly contactEmail: string;
  /** Requests a minute, 1 to 6,000. */
  readonly rateLimitPerMinute: number;
  /** Listings a day, 1 to 10,000,000: the agreed volume (PRT-013). */
  readonly dailyItemVolume: number;
}

/** A contract: a reference and two instants, recorded together. */
export interface PartnerContract {
  readonly reference: string;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
}

/** `PATCH /admin/partners/{partnerId}`. Each field optional. */
export interface UpdatePartnerRequest {
  readonly contactName?: string;
  readonly contactEmail?: string;
  readonly contract?: PartnerContract;
  readonly rateLimitPerMinute?: number;
  readonly dailyItemVolume?: number;
  readonly state?: PartnerState;
  /** Echo of `version`, so two administrators cannot overwrite each other. */
  readonly version: number;
}

/**
 * `POST /admin/partners/{partnerId}/scopes`. A new version of the scope,
 * replacing the last; empty lists take everything away. In person, freshly
 * re-authenticated, and audited (PRT-006).
 */
export interface ApprovePartnerScopeRequest {
  readonly fields: readonly PartnerFeedField[];
  readonly intents: readonly ListingIntent[];
  /** Why, for the audit record: the agreement clause, say. */
  readonly reason: string;
}

/** Whether a credential authenticates now. */
export const PartnerCredentialStatus = {
  Live: 'live',
  /** Replaced, and still working until `retiresAt`: the rotation's overlap. */
  Retiring: 'retiring',
  Retired: 'retired',
  Revoked: 'revoked',
} as const;
export type PartnerCredentialStatus =
  (typeof PartnerCredentialStatus)[keyof typeof PartnerCredentialStatus];

/** A credential, never its secret (PRT-003). */
export interface PartnerCredentialView {
  readonly id: Uuid;
  readonly partnerId: Uuid;
  readonly environment: PartnerEnvironment;
  readonly integration: string;
  /** The public half of the key, by which it is recognised in the access log. */
  readonly keyId: string;
  /** The credential's own state. The partner's contract and scope decide access as well. */
  readonly status: PartnerCredentialStatus;
  readonly createdAt: IsoDateTime;
  readonly retiresAt: IsoDateTime | null;
  readonly revokedAt: IsoDateTime | null;
  readonly replacesCredentialId: Uuid | null;
}

/** The one response that carries the secret. It is never shown again (PRT-003). */
export interface IssuedPartnerCredential {
  readonly credential: PartnerCredentialView;
  /** Send as `X-Partner-Key`. Store it in a secret manager: it cannot be shown again. */
  readonly key: string;
}

/**
 * `POST /admin/partners/{partnerId}/credentials`. In person, freshly
 * re-authenticated, and audited (PRT-006). One live credential per
 * environment and integration: to rotate, name the one replaced, which keeps
 * working for the overlap (`PARTNER_CREDENTIAL_OVERLAP_HOURS`).
 */
export interface IssuePartnerCredentialRequest {
  readonly environment: PartnerEnvironment;
  /** 2 to 60 lower-case letters, digits and hyphens naming the system that will use it. */
  readonly integration: string;
  readonly replacesCredentialId?: Uuid;
}

/** One partner request, as the access log keeps it (PRT-004). */
export interface PartnerAccessLogEntryView {
  readonly id: Uuid;
  readonly credentialKeyId: string | null;
  readonly method: string;
  readonly route: string;
  readonly statusCode: number;
  /** The error code of a refused request; null when it was served. */
  readonly refusal: string | null;
  readonly itemsServed: number;
  readonly correlationId: string;
  readonly at: IsoDateTime;
}

/* --------------------------------------------------------------- channels */

/**
 * PRT-023, PRT-024, INV-E4: a channel adapter's state. No adapter for any
 * external marketplace is built, and the only state this contract can
 * express is `unconfigured`: there is no `connected`, `pending` or
 * `syncing` to show. An adapter that could report anything else would need
 * a signed agreement, issued credentials, passing end-to-end adapter tests
 * and a live credential check behind the label [GATE-PARTNER].
 */
export const ChannelAdapterStatus = {
  Unconfigured: 'unconfigured',
} as const;
export type ChannelAdapterStatus = (typeof ChannelAdapterStatus)[keyof typeof ChannelAdapterStatus];

/** `GET /admin/channel-adapters`: every adapter slot, and its state. */
export interface ChannelAdapterView {
  /** The slot's code; no marketplace is named. */
  readonly code: string;
  readonly status: ChannelAdapterStatus;
  /** In words, why. */
  readonly reason: string;
  /** Whether `FEATURE_CHANNEL_SYNC` is on. On or off, the status is the same. */
  readonly featureEnabled: boolean;
  readonly checkedAt: IsoDateTime;
}
