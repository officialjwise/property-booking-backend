import type { IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type {
  AddressDisplayPolicy,
  ListingIntent,
  ListingStatus,
  PriceBasis,
  PropertyType,
} from './enums';
import type { AddressDisplayPolicy as AddressDisplayPolicyValues } from './enums';
import { AuthorityCondition } from './mandates';
import type { PublicMediaItem } from './media';
import type { Coordinates, FloorArea, LandTenure, StructuredAddress, UnitType } from './properties';

/**
 * Listings and the publish gate. PROP-010 to PROP-024.
 *
 * A listing is a commercial advertisement with its own lifecycle, for exactly
 * one intent. One property can carry several over time, or at once with
 * different intents. A listing reaches `published` only through
 * `POST /listings/{listingId}/publications`, the publish gate, and through no
 * other route: no request body anywhere accepts a status. Every path is
 * relative to `/api/v1`.
 */

/**
 * A price is a figure and its basis, always together (PROP-012). A total sale
 * price and a nightly rate are different kinds of number: nothing here, and
 * nothing a client should do, adds one to the other.
 */
export interface ListingPrice {
  readonly amount: Money;
  readonly basis: PriceBasis;
}

/** Why a listing left publication. PROP-022. */
export const ListingWithdrawalCause = {
  /** Its organization withdrew it. */
  Owner: 'owner',
  /** A publish-gate condition was lost after publication: authority, licence, verification, standing. */
  GateFailure: 'gate_failure',
  /** A moderator took it down (TRU-029). */
  Moderation: 'moderation',
  /** Its property or unit was archived. */
  PropertyArchived: 'property_archived',
  /**
   * A listing fee is owed and its paid period ended unpaid (FEE-011). Unlike
   * the other causes, it can be invoiced while withdrawn, so it can return.
   */
  FeeLapsed: 'fee_lapsed',
} as const;
export type ListingWithdrawalCause =
  (typeof ListingWithdrawalCause)[keyof typeof ListingWithdrawalCause];

/**
 * Every condition of the publish gate (PROP-020, PROP-021). A refused
 * publication returns each unmet one in the error's `unmetConditions`, never
 * only the first.
 */
export const PublishCondition = {
  ...AuthorityCondition,
  /** The listing passes the completeness rules for its intent and property type. */
  ListingComplete: 'listing_complete',
  /** At least one approved media item. */
  MediaApproved: 'media_approved',
  /** A moderator approved this version, where its supply class requires review. */
  ReviewPassed: 'review_passed',
  /** No moderator has taken it down. */
  NotTakenDown: 'not_taken_down',
  /**
   * Short stay only: an active rate plan and bookable availability. Phase 6
   * provides those; until then this condition fails closed (PROP-018).
   */
  ShortStayBookable: 'short_stay_bookable',
  /**
   * Its listing fee (FEE-010, ADR-0010): either no fee is in force for its
   * intent and the currency it is priced in, so nothing is owed, or a paid
   * period covers the present.
   */
  FeePaid: 'fee_paid',
} as const;
export type PublishCondition = (typeof PublishCondition)[keyof typeof PublishCondition];

/** What a listing still lacks to be complete. Reported with `listing_complete`. */
export const CompletenessGap = {
  Title: 'title',
  Description: 'description',
  Price: 'price',
  /** The price's basis does not fit the intent: a nightly rate on a sale. */
  PriceBasis: 'price_basis',
  /** The property was recorded with its identity only. */
  PropertyModel: 'property_model',
  PropertyArchived: 'property_archived',
  /** The intent does not fit the property type: a short stay on land. */
  IntentForPropertyType: 'intent_for_property_type',
  /** Long-term rent and short stay are of a unit. */
  Unit: 'unit',
  UnitArchived: 'unit_archived',
  /** Short stay needs the unit's maximum occupancy. */
  UnitMaxOccupancy: 'unit_max_occupancy',
} as const;
export type CompletenessGap = (typeof CompletenessGap)[keyof typeof CompletenessGap];

export const ListingReviewStatus = {
  Pending: 'pending',
  Approved: 'approved',
  Rejected: 'rejected',
  /** The listing changed before the review was decided; a newer review replaces it. */
  Superseded: 'superseded',
} as const;
export type ListingReviewStatus = (typeof ListingReviewStatus)[keyof typeof ListingReviewStatus];

/**
 * `POST /organizations/{organizationId}/listings`. A draft, by an
 * administrator or agent of an organization that owns the property or holds
 * an accepted mandate over it for this intent. A single dwelling's listing is
 * of its one unit unless another is named. The address display policy
 * defaults to `approximate_area` for residential supply and `street_only`
 * otherwise; residential supply never defaults to the full address.
 */
export interface CreateListingRequest {
  readonly propertyId: Uuid;
  readonly unitId?: Uuid | null;
  readonly intent: ListingIntent;
  readonly title: string;
  readonly description?: string | null;
  readonly price?: ListingPrice | null;
  readonly addressDisplayPolicy?: AddressDisplayPolicy;
}

/**
 * `PATCH /listings/{listingId}`. Anything left out is unchanged; there is no
 * status here. A change to a published listing's price or description writes
 * a revision (PROP-014); a material one returns the listing to review before
 * it becomes public (PROP-015).
 */
export interface UpdateListingRequest {
  readonly title?: string;
  readonly description?: string | null;
  readonly price?: ListingPrice | null;
  readonly addressDisplayPolicy?: AddressDisplayPolicy;
  readonly unitId?: Uuid | null;
}

/** `POST /listings/{listingId}/withdrawals`. */
export interface WithdrawListingRequest {
  readonly reason: string;
}

/** How a listing's business ended. */
export const ListingOutcome = {
  Let: 'let',
  Sold: 'sold',
} as const;
export type ListingOutcome = (typeof ListingOutcome)[keyof typeof ListingOutcome];

/** `POST /listings/{listingId}/completions`: it was let or sold. */
export interface CompleteListingRequest {
  readonly outcome: ListingOutcome;
}

export interface ListingWithdrawal {
  readonly cause: ListingWithdrawalCause;
  readonly reason: string;
  readonly at: IsoDateTime;
}

export interface ListingReviewSummary {
  readonly status: ListingReviewStatus;
  /** The moderator's reason, shown to the owner on a rejection. */
  readonly reason: string | null;
  readonly requestedAt: IsoDateTime;
  readonly decidedAt: IsoDateTime | null;
}

/** The publishing organization's view of its listing. */
export interface ListingView {
  readonly id: Uuid;
  /** The publishing organization: the owner, or the holder of a mandate. */
  readonly organizationId: Uuid;
  readonly propertyId: Uuid;
  readonly propertyType: PropertyType | null;
  readonly unitId: Uuid | null;
  readonly intent: ListingIntent;
  readonly status: ListingStatus;
  readonly title: string;
  readonly description: string | null;
  readonly price: ListingPrice | null;
  readonly addressDisplayPolicy: AddressDisplayPolicy;
  /** Rises with every change to the content. */
  readonly contentVersion: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly submittedAt: IsoDateTime | null;
  readonly publishedAt: IsoDateTime | null;
  /** When a published listing expires unless renewed (PROP-016). */
  readonly expiresAt: IsoDateTime | null;
  readonly pausedAt: IsoDateTime | null;
  readonly expiredAt: IsoDateTime | null;
  /** Why it left publication, with the reason recorded (PROP-022). */
  readonly withdrawal: ListingWithdrawal | null;
  readonly completedAt: IsoDateTime | null;
  readonly archivedAt: IsoDateTime | null;
  /** The latest review, where its supply class is reviewed. */
  readonly review: ListingReviewSummary | null;
}

/** A change to a published listing, and what was there before (PROP-014). */
export interface ListingRevisionView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly actorId: Uuid | null;
  readonly changedAt: IsoDateTime;
  /** Which parts: `title`, `description`, `price`, `media`, `address`. */
  readonly changed: readonly string[];
  /** Whether it returned the listing to review (PROP-015). */
  readonly material: boolean;
  /** The previous values of what changed. */
  readonly previous: Readonly<Record<string, unknown>>;
}

/** A moderator's decision on a listing's review. */
export const ListingReviewOutcome = {
  Approved: 'approved',
  Rejected: 'rejected',
} as const;
export type ListingReviewOutcome = (typeof ListingReviewOutcome)[keyof typeof ListingReviewOutcome];

/**
 * `POST /listing-reviews/{reviewId}/decisions`. By the moderator holding its
 * claim. A rejection needs a reason, which the organization is shown.
 */
export interface DecideListingReviewRequest {
  readonly outcome: ListingReviewOutcome;
  readonly reason?: string;
}

/**
 * A review waiting in the moderators' queue, with what is to be reviewed.
 * The listing's content and the area it is in; never its street, its
 * coordinates or a title reference (SRS 3.1: moderators do not read location).
 */
export interface ListingReviewQueueItem {
  readonly reviewId: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly contentVersion: number;
  readonly status: ListingReviewStatus;
  readonly requestedAt: IsoDateTime;
  readonly claimedBy: Uuid | null;
  readonly claimedUntil: IsoDateTime | null;
  readonly listing: {
    readonly intent: ListingIntent;
    readonly title: string;
    readonly description: string | null;
    readonly price: ListingPrice | null;
    readonly propertyType: PropertyType | null;
    readonly locality: string | null;
    readonly administrativeArea: string | null;
    readonly country: string | null;
  };
}

/* ---------------------------------------------------------- public listings */

/**
 * The centre of the grid cell a property lies in, and how far the cell
 * reaches from it. The same for every listing at that address and every
 * request: there is nothing to average (PROP-036).
 */
export interface ApproximateArea {
  readonly latitude: number;
  readonly longitude: number;
  readonly radiusMetres: number;
}

/**
 * Where a published listing is, at the precision its display policy allows
 * (PROP-034, PROP-035). Only `full_address` has coordinates: the other two
 * have no field a precise coordinate could be put in.
 */
export type PublicLocation =
  | {
      readonly precision: typeof AddressDisplayPolicyValues.FullAddress;
      readonly address: StructuredAddress;
      readonly coordinates: Coordinates;
    }
  | {
      readonly precision: typeof AddressDisplayPolicyValues.StreetOnly;
      /** The street's name; never the house or plot number. */
      readonly streetLine: string | null;
      readonly locality: string;
      readonly administrativeArea: string;
      readonly country: string;
      readonly area: ApproximateArea;
    }
  | {
      readonly precision: typeof AddressDisplayPolicyValues.ApproximateArea;
      readonly locality: string;
      readonly administrativeArea: string;
      readonly country: string;
      readonly area: ApproximateArea;
    };

export interface PublicUnit {
  readonly type: UnitType;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floorArea: FloorArea | null;
  readonly maxOccupancy: number | null;
}

/** What a land listing shows of the land: never its title reference (INV-D7). */
export interface PublicLand {
  readonly parcelSizeSqm: number | null;
  readonly tenure: LandTenure | null;
}

/**
 * `GET /published-listings/{listingId}`. Public. Only while the listing is
 * published, its organization active, and nothing taken down; otherwise
 * `404`. Never a title reference, never evidence, never a precise
 * coordinate unless the policy is `full_address`.
 */
export interface PublicListing {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly intent: ListingIntent;
  readonly title: string;
  readonly description: string | null;
  readonly price: ListingPrice;
  readonly propertyType: PropertyType | null;
  readonly unit: PublicUnit | null;
  /** Land listings only; null otherwise. */
  readonly land: PublicLand | null;
  readonly location: PublicLocation;
  readonly media: readonly PublicMediaItem[];
  readonly publishedAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
}

/** On what grounds a person may have a listing's precise address. PROP-037. */
export const AddressReleaseGround = {
  AcceptedViewing: 'accepted_viewing',
  ConfirmedBooking: 'confirmed_booking',
} as const;
export type AddressReleaseGround = (typeof AddressReleaseGround)[keyof typeof AddressReleaseGround];

/**
 * `POST /published-listings/{listingId}/address-releases`. The precise
 * address, released to the signed-in person only on an accepted viewing or a
 * confirmed booking, and logged (PROP-037). Refused with `403` otherwise.
 */
export interface PreciseAddressRelease {
  readonly listingId: Uuid;
  readonly address: StructuredAddress;
  readonly coordinates: Coordinates;
  readonly ground: { readonly type: AddressReleaseGround; readonly id: Uuid };
  readonly releasedAt: IsoDateTime;
}
