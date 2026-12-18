import type { IsoDateTime, Uuid } from './common/branded';
import type { CursorPageQuery, PageInfo } from './common/pagination';
import type {
  AddressDisplayPolicy as AddressDisplayPolicyValues,
  ListingIntent,
  PropertyType,
} from './enums';
import type { ApproximateArea, ListingPrice, PublicLand } from './listings';
import type { Money } from './common/money';
import type { Coordinates, FloorArea } from './properties';

/**
 * Public search and the map. SEA-001 to SEA-029.
 *
 * Anyone may search, signed in or not, and gets the same answer either way:
 * nothing about the searcher changes the ranking or a price (SEA-023).
 * Every result is a listing public at the instant of the query, located only
 * at the precision its address policy allows. Every path is relative to
 * `/api/v1`.
 */

/** The orders a result set can be asked for. SEA-008, SEA-018. */
export const SearchSort = {
  /**
   * The default. Text relevance when `q` is given, then the listing's
   * quality score, then newest first, then the listing id.
   */
  Relevance: 'relevance',
  Newest: 'newest',
  /** Needs `currency`: prices in different currencies are not compared. */
  PriceAscending: 'price_asc',
  PriceDescending: 'price_desc',
  /** Needs `near`. Measured to the point each listing is displayed at. */
  Distance: 'distance',
} as const;
export type SearchSort = (typeof SearchSort)[keyof typeof SearchSort];

/** Whether a result was paid for. Always present on every result. SEA-021. */
export const SearchPlacement = {
  Promoted: 'promoted',
  Organic: 'organic',
} as const;
export type SearchPlacement = (typeof SearchPlacement)[keyof typeof SearchPlacement];

/** Results per page: the default, and the most a request may ask for. SEA-019. */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;

/** The furthest a radius search may reach, in kilometres. */
export const SEARCH_MAX_RADIUS_KM = 100;

/**
 * `GET /published-listings`. Every parameter is a query-string value. An
 * unknown parameter, a malformed one, or a combination that cannot be
 * answered honestly is refused with `422`, never ignored (SEA-009).
 */
export interface ListingSearchQuery {
  /**
   * Required. One intent per result set: sale, rent and nightly prices are
   * not comparable, so they are never mixed (SEA-003).
   */
  readonly intent: ListingIntent;
  /** Free text over title, description, locality and property type. SEA-002. */
  readonly q?: string;
  /** ISO 3166-1 alpha-2. */
  readonly country?: string;
  /** A named administrative area, matched exactly, ignoring case. SEA-010. */
  readonly administrativeArea?: string;
  /** A locality, matched fuzzily: a misspelling still finds it. SEA-002. */
  readonly locality?: string;
  /** Comma-separated. */
  readonly propertyType?: string;
  /** Integer minor units. Needs `currency`. */
  readonly minPrice?: number;
  readonly maxPrice?: number;
  /** ISO 4217. Restricts results to prices in this currency. */
  readonly currency?: string;
  readonly minBedrooms?: number;
  readonly minBathrooms?: number;
  /** Floor area, square metres. SEA-006. */
  readonly minFloorAreaSqm?: number;
  readonly maxFloorAreaSqm?: number;
  /** Land: parcel size in square metres, and tenure. SEA-007. */
  readonly minParcelSqm?: number;
  readonly maxParcelSqm?: number;
  /** Comma-separated. */
  readonly tenure?: string;
  /** Short stay only: how many guests. */
  readonly guests?: number;
  /**
   * Short stay only, both or neither: local calendar dates in the
   * property's zone. Only listings a guest could have for every night,
   * under the host's own restrictions, are returned, each with the whole
   * price of the stay in `ListingSearchResult.stayTotal`. SEA-005.
   */
  readonly arrival?: string;
  readonly departure?: string;
  /** `latitude,longitude`. With `radiusKm`, a radius search. SEA-010. */
  readonly near?: string;
  readonly radiusKm?: number;
  /** `minLatitude,minLongitude,maxLatitude,maxLongitude`. A viewport. SEA-010. */
  readonly bbox?: string;
  readonly sort?: SearchSort;
  readonly cursor?: string;
  /** At most `SEARCH_MAX_LIMIT`. Above it is refused, not clamped. */
  readonly limit?: number;
}

/**
 * Where a result is, at the precision its policy allows. Only
 * `full_address` has coordinates; the others have an area and no field a
 * precise coordinate could be put in (SEA-028, PROP-035).
 */
export type SearchResultLocation =
  | {
      readonly precision: typeof AddressDisplayPolicyValues.FullAddress;
      readonly locality: string;
      readonly administrativeArea: string;
      readonly country: string;
      readonly coordinates: Coordinates;
    }
  | {
      readonly precision:
        | typeof AddressDisplayPolicyValues.StreetOnly
        | typeof AddressDisplayPolicyValues.ApproximateArea;
      readonly locality: string;
      readonly administrativeArea: string;
      readonly country: string;
      readonly area: ApproximateArea;
    };

/** One result. Never the owner, evidence, a title reference or lead data. SEA-028. */
export interface ListingSearchResult {
  readonly listingId: Uuid;
  /** `promoted` for paid placement, `organic` otherwise. SEA-021. */
  readonly placement: SearchPlacement;
  readonly intent: ListingIntent;
  readonly title: string;
  /** The listing's own price, the same for every searcher. SEA-023, SEA-024. */
  readonly price: ListingPrice;
  readonly propertyType: PropertyType | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floorArea: FloorArea | null;
  readonly maxOccupancy: number | null;
  readonly land: PublicLand | null;
  readonly location: SearchResultLocation;
  /**
   * Kilometres from `near` to the point the listing is displayed at, to one
   * decimal; null without `near`.
   */
  readonly distanceKm: number | null;
  /**
   * The whole price of the stay searched for, charges and taxes included,
   * for `guests` or else one: what a quote would say now. Null unless the
   * search named dates. SEA-005.
   */
  readonly stayTotal: Money | null;
  /**
   * How many are left for every night searched, of a unit that has several:
   * "only 1 left". Null when more than `UNITS_LEFT_SHOWN_MAX` are, when there
   * is only ever one, and when the search named no dates.
   */
  readonly unitsLeft: number | null;
  /** The first approved photograph, relative to the API's origin; null without one. */
  readonly coverPhotoUrl: string | null;
  readonly publishedAt: IsoDateTime;
  /**
   * A promoted result delivered for an advertising campaign carries the
   * token that records a click on it (`POST /ad-clicks`). Null on organic
   * results and on promotions the platform made itself.
   */
  readonly clickToken: string | null;
}

/**
 * A page of results. Promoted results, if any, come first on the first
 * page only, are labelled, and take at most the configured share of the
 * page (SEA-022). Organic order is never changed by payment: a promoted
 * listing also appears where it ranks organically, labelled `organic`.
 */
export interface ListingSearchPage {
  readonly items: readonly ListingSearchResult[];
  readonly pageInfo: PageInfo;
}

/**
 * `GET /published-listing-clusters`. The map. Takes the same filters as
 * search, plus a required `bbox` and `zoom`.
 *
 * Clusters sit on a fixed global grid whose cells depend only on the zoom,
 * are positioned at the cell's centre rather than at their members, and
 * count every member of each cell the viewport touches, inside the viewport
 * or not. Every input is already a display point, so no zoom, shift or
 * comparison of counts can locate a listing more finely than its public
 * area (SEA-014, SEA-015).
 */
export interface ListingMapQuery extends Omit<ListingSearchQuery, 'sort' | 'cursor' | 'limit'> {
  readonly bbox: string;
  /** 0 to 20, as web maps count it. */
  readonly zoom: number;
}

export interface MapCluster {
  /** The grid cell's centre: not the members' centre. */
  readonly latitude: number;
  readonly longitude: number;
  /** The cell's size, in degrees of latitude and longitude. */
  readonly cellDegrees: number;
  readonly count: number;
}

/** An individual listing on the map, at high zoom, at its display precision. */
export interface MapPoint {
  readonly listingId: Uuid;
  readonly location: SearchResultLocation;
}

export interface ListingMap {
  readonly zoom: number;
  /** `clusters` below the point zoom, or when a viewport holds too many to show singly. */
  readonly mode: 'clusters' | 'points';
  readonly clusters: readonly MapCluster[];
  readonly points: readonly MapPoint[];
}

/* -------------------------------------------------------- paid placement */

/**
 * `POST /admin/search-promotions`. Platform administrators only. A listing
 * is promoted for a period; while it lasts and the listing is public, it may
 * take a labelled slot at the top of results it matches. SEA-021, SEA-022.
 */
export interface CreateSearchPromotionRequest {
  readonly listingId: Uuid;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  /** Why: the order or agreement it was sold under. */
  readonly reason: string;
}

export interface SearchPromotionView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  readonly reason: string;
  readonly createdBy: Uuid;
  readonly createdAt: IsoDateTime;
  /** Set when ended early with `DELETE /admin/search-promotions/{id}`. */
  readonly endedAt: IsoDateTime | null;
}

/* -------------------------------------------------------------- shortlist */

/** `GET /me/saved-listings`. SEA-034. */
export interface SavedListingsQuery extends CursorPageQuery {
  /** Only listings of this intent that are public now, so every price in the answer compares. */
  readonly intent?: ListingIntent;
}

/** A listing on the caller's own shortlist. */
export interface SavedListingView {
  readonly listingId: Uuid;
  readonly savedAt: IsoDateTime;
  /** As public search shows it at this moment; null once it has left public view. */
  readonly listing: ListingSearchResult | null;
}
