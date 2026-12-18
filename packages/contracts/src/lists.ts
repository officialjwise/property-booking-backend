import type { AdCampaignState } from './advertising';
import type { IsoDate, Uuid } from './common/branded';
import type { CursorPageQuery } from './common/pagination';
import type {
  BookingStatus,
  ListingIntent,
  ListingStatus,
  OfferStatus,
  OrganizationRole,
  ViewingStatus,
} from './enums';
import type { ConversationContext } from './leads';

/*
 * Filters, search and sort on the lists the dashboards show (2026-12-18).
 *
 * - Several values of one filter go comma-separated in the URL
 *   (`status=requested,confirmed`) and mean any of them. Different filters
 *   all apply.
 * - Without `sort` a list is newest first, as it always was, and its cursor
 *   is the one it always issued.
 * - A cursor belongs to one sort and one set of filters. Change either and
 *   start again without a cursor; a cursor from another sort is refused 422.
 * - Filtering happens on the server, over the whole list. A page of a cursor
 *   is not the whole list, so filtering one in the browser hides rows.
 */

/** The orders a reservation list offers. */
export const BookingListSort = {
  /** Newest reservation first. The default. */
  Newest: 'newest',
  /** Soonest arrival first: what is coming. */
  ArrivalAscending: 'arrival_asc',
  /** Latest arrival first: what has been. */
  ArrivalDescending: 'arrival_desc',
} as const;
export type BookingListSort = (typeof BookingListSort)[keyof typeof BookingListSort];

/**
 * `GET /organizations/{organizationId}/bookings` and `GET /me/bookings`.
 * Dates are the property's calendar dates; a `From` bound is inclusive and
 * an `Until` bound exclusive, so `arrivalFrom=2027-01-04&arrivalUntil=2027-01-11`
 * is one week of arrivals.
 */
export interface BookingListQuery extends CursorPageQuery {
  readonly status?: readonly BookingStatus[];
  readonly arrivalFrom?: IsoDate;
  readonly arrivalUntil?: IsoDate;
  readonly departureFrom?: IsoDate;
  readonly departureUntil?: IsoDate;
  readonly listingId?: Uuid;
  /** The start of a reservation's reference, or a whole booking id. */
  readonly query?: string;
  readonly sort?: BookingListSort;
}

/** The orders an organization's listing list offers. */
export const ListingListSort = {
  /** Newest listing first. The default. */
  Newest: 'newest',
  /** Most recently changed first. */
  RecentlyChanged: 'updated',
  /** By title, A to Z. */
  Title: 'title',
} as const;
export type ListingListSort = (typeof ListingListSort)[keyof typeof ListingListSort];

/** `GET /organizations/{organizationId}/listings`. */
export interface OrganizationListingsQuery extends CursorPageQuery {
  readonly status?: readonly ListingStatus[];
  readonly intent?: ListingIntent;
  readonly propertyId?: Uuid;
  /** Part of the title, or a whole listing id. */
  readonly query?: string;
  readonly sort?: ListingListSort;
}

/** `GET /organizations/{organizationId}/properties`. A property has no name: it is found by its address. */
export interface OrganizationPropertiesQuery extends CursorPageQuery {
  /**
   * Part of the street, the house number, the locality, the postal code or
   * the national address code; or a whole property id.
   */
  readonly query?: string;
}

/** `GET /organizations/{organizationId}/offers` and `GET /me/offers`. */
export interface OffersQuery extends CursorPageQuery {
  readonly status?: readonly OfferStatus[];
  readonly listingId?: Uuid;
}

/** `GET /me/enquiries`. An enquiry has no status of its own: its lead does. */
export interface MyEnquiriesQuery extends CursorPageQuery {
  readonly listingId?: Uuid;
}

/** `GET /me/viewings`. */
export interface MyViewingsQuery extends CursorPageQuery {
  /** The IANA zone to show each viewing's local time in; the viewing's own by default. */
  readonly timeZone?: string;
  readonly status?: readonly ViewingStatus[];
}

/** `GET /me/conversations` and `GET /organizations/{organizationId}/conversations`. */
export interface ConversationsQuery extends CursorPageQuery {
  /** `true`: only those with a message the caller has not read. */
  readonly unread?: boolean;
  readonly context?: ConversationContext;
  readonly listingId?: Uuid;
}

/** `GET /organizations/{organizationId}/memberships`. Active members only, as before. */
export interface MembershipsQuery extends CursorPageQuery {
  readonly role?: readonly OrganizationRole[];
}

/** `GET /organizations/{organizationId}/ad-campaigns`. */
export interface AdCampaignsQuery extends CursorPageQuery {
  readonly state?: readonly AdCampaignState[];
}

/**
 * `GET /organizations/{organizationId}/work-counts`: the numbers for an
 * organization's tabs and sidebar badges, read now, never cached. A count is
 * null when the caller may not list what it counts; every other count is
 * there, zero included.
 */
export interface OrganizationWorkCounts {
  /** Reservations of this organization by status: the tabs. `requested` is the number to answer. */
  readonly reservationsByStatus: Readonly<Record<BookingStatus, number>> | null;
  /** Listings of this organization by status: the tabs. */
  readonly listingsByStatus: Readonly<Record<ListingStatus, number>> | null;
  /** Conversations with a message the caller has not read. */
  readonly unreadConversations: number | null;
  /** Leads with status `new`, waiting to be assigned. */
  readonly newLeads: number | null;
  /** Viewings a seeker asked for, waiting for the organization to confirm. */
  readonly viewingsToConfirm: number | null;
  /** Offers a seeker made, waiting for the organization's answer. */
  readonly offersToAnswer: number | null;
}

/** `GET /me/work-counts`: the same, for one person's own travel and enquiries. */
export interface MyWorkCounts {
  /** The person's own reservations by status: the tabs. */
  readonly bookingsByStatus: Readonly<Record<BookingStatus, number>>;
  readonly unreadConversations: number;
  /** Offers the organization made or countered, waiting for the person's answer. */
  readonly offersToAnswer: number;
  /** Viewing times the organization proposed, waiting for the person's answer. */
  readonly viewingsToAnswer: number;
  readonly unreadNotifications: number;
}
