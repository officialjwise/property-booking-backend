import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { AnalyticsDepth } from './subscriptions';

/**
 * Analytics (ANL-001 to ANL-012).
 *
 * Every analytics event is derived from a domain event the outbox
 * delivered, so analytics never records something the database did not
 * commit, and each is one of a closed taxonomy (`AnalyticsEventName`): the
 * database refuses any other name. Every figure the API publishes is one
 * of a closed list of metrics (`MetricName`), each with a written
 * definition served beside the figure. No metric adds counts of different
 * stages together, and a conversion is always from one named stage to the
 * next, within one transaction type. Money is computed from the ledger,
 * one currency at a time, and never summed across currencies.
 */

/** The closed taxonomy (ANL-001). `docs/analytics/event-taxonomy.md` documents each. */
export const AnalyticsEventName = {
  ListingPublished: 'listing_published',
  ListingUnpublished: 'listing_unpublished',
  EnquiryReceived: 'enquiry_received',
  ViewingConfirmed: 'viewing_confirmed',
  BookingRequested: 'booking_requested',
  BookingAccepted: 'booking_accepted',
  BookingDeclined: 'booking_declined',
  BookingExpired: 'booking_expired',
} as const;
export type AnalyticsEventName = (typeof AnalyticsEventName)[keyof typeof AnalyticsEventName];

/**
 * What a figure is about (ANL-007). A listing's intent is its transaction
 * type; money is typed by what it was paid for.
 */
export const MetricTransactionType = {
  Sale: 'sale',
  LongTermRent: 'long_term_rent',
  CommercialLease: 'commercial_lease',
  ShortStay: 'short_stay',
  /** Every listing, whatever its intent: catalogue figures only. */
  Catalogue: 'catalogue',
  ListingFee: 'listing_fee',
  Subscription: 'subscription',
  Advertising: 'advertising',
} as const;
export type MetricTransactionType =
  (typeof MetricTransactionType)[keyof typeof MetricTransactionType];

/** The closed list of published metrics (ANL-007). */
export const MetricName = {
  ListingsPublished: 'listings_published',
  EnquiriesReceived: 'enquiries_received',
  ViewingsConfirmed: 'viewings_confirmed',
  LeadToViewingConversion: 'lead_to_viewing_conversion',
  BookingRequestsReceived: 'booking_requests_received',
  BookingsAccepted: 'bookings_accepted',
  BookingRequestToAcceptanceConversion: 'booking_request_to_acceptance_conversion',
  NightsAcceptedByStayDate: 'nights_accepted_by_stay_date',
  PlatformRevenue: 'platform_revenue',
} as const;
export type MetricName = (typeof MetricName)[keyof typeof MetricName];

export const MetricUnit = {
  Count: 'count',
  /** A share between 0 and 1, from one named stage to the next. */
  Ratio: 'ratio',
  /** Minor units of one currency. */
  Money: 'money',
} as const;
export type MetricUnit = (typeof MetricUnit)[keyof typeof MetricUnit];

/** The clock a figure's period is read on (ANL-012). */
export const MetricTimeZone = {
  Utc: 'UTC',
  /** The property's IANA zone: a stay date is a local calendar date, never an instant. */
  PropertyLocal: 'property_local',
} as const;
export type MetricTimeZone = (typeof MetricTimeZone)[keyof typeof MetricTimeZone];

/** A metric's written definition (ANL-007, ANL-008, ANL-012, ANL-013), served with every figure. */
export interface MetricDefinitionView {
  readonly name: MetricName;
  readonly title: string;
  readonly unit: MetricUnit;
  /** What is counted or summed. For a conversion, the later of the two stages. */
  readonly numerator: string;
  /** For a conversion, the earlier stage. Null for a count or a sum. */
  readonly denominator: string | null;
  readonly filters: readonly string[];
  /** Which instant or date places an item in the period. */
  readonly timeBasis: string;
  readonly timeZone: MetricTimeZone;
  /** The period's boundaries: always `[from, until)`. */
  readonly periodBoundary: string;
  readonly transactionTypes: readonly MetricTransactionType[];
  /**
   * ANL-013: how long after a period ends its figure may still change
   * because a later event lands in it. Zero: never.
   */
  readonly settlingHours: number;
  /** The subscription depth that shows it (ADS-020). */
  readonly depth: AnalyticsDepth;
}

/** One figure: one metric, one transaction type, and for money one currency. */
export interface MetricFigure {
  readonly metric: MetricName;
  readonly transactionType: MetricTransactionType;
  /** A count, or a share between 0 and 1. Null for a share of nothing, and for money. */
  readonly value: number | null;
  /** For a conversion: the two stage counts the share is made of. */
  readonly stages?: { readonly from: number; readonly to: number };
  /** For money only: minor units in one currency, never summed across currencies (ANL-009). */
  readonly amount?: Money;
  /** ANL-013: true while the period is within its metric's settling time. */
  readonly provisional: boolean;
}

/** `GET /organizations/{organizationId}/analytics`: one organization's own figures (ANL-014, ANL-019). */
export interface OrganizationAnalyticsView {
  readonly organizationId: Uuid;
  readonly from: IsoDate;
  readonly until: IsoDate;
  readonly depth: AnalyticsDepth;
  readonly figures: readonly MetricFigure[];
  /** The definition of every metric in `figures`, once each. */
  readonly definitions: readonly MetricDefinitionView[];
  /** Metrics the organization's plan does not show, by name, with the route to one that does. */
  readonly withheld: readonly { readonly metric: MetricName; readonly reason: string }[];
  readonly computedAt: IsoDateTime;
}

/** `GET /admin/analytics/revenue`: the platform's revenue from the ledger, per currency (ANL-009, ANL-010). */
export interface PlatformRevenueView {
  readonly from: IsoDate;
  readonly until: IsoDate;
  readonly figures: readonly MetricFigure[];
  readonly definitions: readonly MetricDefinitionView[];
  readonly computedAt: IsoDateTime;
}
