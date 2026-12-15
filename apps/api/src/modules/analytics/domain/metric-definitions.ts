import {
  AnalyticsDepth,
  AnalyticsEventName,
  MetricName,
  MetricTimeZone,
  MetricTransactionType,
  MetricUnit,
  type MetricDefinitionView,
} from '@officialjwise/property-booking-contracts';

/**
 * Every published metric, with its written definition (ANL-007). The API
 * serves a metric's definition beside every figure of it, and publishes no
 * figure that is not one of these.
 *
 * A count counts one stage of one transaction type. A conversion divides
 * the later of two named, adjacent stages of one transaction type by the
 * earlier, over the same cohort (ANL-008). No metric adds counts of
 * different stages together, and none spans lead, viewing, booking and
 * payment: a test refuses any definition that does. Money is computed from
 * the ledger, one currency per figure (ANL-009, ANL-010).
 */
export interface MetricDefinition extends MetricDefinitionView {
  /**
   * The stages a figure is made of, as taxonomy events: one for a count,
   * the earlier then the later for a conversion. Empty for money, which is
   * read from the ledger, never from events.
   */
  readonly stages: readonly AnalyticsEventName[];
}

const HALF_OPEN =
  'The period is [from, until): from its first instant, up to but not including until.';
const LONG_TERM = [
  MetricTransactionType.Sale,
  MetricTransactionType.LongTermRent,
  MetricTransactionType.CommercialLease,
] as const;

export const METRICS: readonly MetricDefinition[] = [
  {
    name: MetricName.ListingsPublished,
    title: 'Listings published',
    unit: MetricUnit.Count,
    numerator:
      'listing_published events: each time one of the organization’s listings passed the publish gate and became public.',
    denominator: null,
    filters: ['The organization’s own listings only.'],
    timeBasis: 'The instant the listing was published.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [MetricTransactionType.Catalogue],
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.ListingPublished],
  },
  {
    name: MetricName.EnquiriesReceived,
    title: 'Enquiries received',
    unit: MetricUnit.Count,
    numerator:
      'enquiry_received events: every enquiry, including one that joined a lead already open.',
    denominator: null,
    filters: ['The organization’s own listings only.', 'One figure per listing intent.'],
    timeBasis: 'The instant the enquiry was sent.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [...LONG_TERM],
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.EnquiryReceived],
  },
  {
    name: MetricName.ViewingsConfirmed,
    title: 'Viewings confirmed',
    unit: MetricUnit.Count,
    numerator:
      'viewing_confirmed events: each viewing whose time both sides agreed, once, however often its time later moved.',
    denominator: null,
    filters: ['The organization’s own listings only.', 'One figure per listing intent.'],
    timeBasis: 'The instant the viewing was first confirmed.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [...LONG_TERM],
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.ViewingConfirmed],
  },
  {
    name: MetricName.LeadToViewingConversion,
    title: 'Leads that reached a confirmed viewing',
    unit: MetricUnit.Ratio,
    numerator:
      'Of the leads in the denominator, those with at least one viewing confirmed within 30 days of the lead opening.',
    denominator:
      'Leads opened in the period: enquiry_received events that opened a lead (newLead).',
    filters: ['The organization’s own listings only.', 'One figure per listing intent.'],
    timeBasis: 'The instant the lead was opened, for both stages: a cohort.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [...LONG_TERM],
    settlingHours: 30 * 24,
    depth: AnalyticsDepth.Advanced,
    stages: [AnalyticsEventName.EnquiryReceived, AnalyticsEventName.ViewingConfirmed],
  },
  {
    name: MetricName.BookingRequestsReceived,
    title: 'Stay requests received',
    unit: MetricUnit.Count,
    numerator: 'booking_requested events: each free reservation a guest asked for.',
    denominator: null,
    filters: ['The organization’s own listings only.'],
    timeBasis: 'The instant the guest asked.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [MetricTransactionType.ShortStay],
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.BookingRequested],
  },
  {
    name: MetricName.BookingsAccepted,
    title: 'Stays accepted',
    unit: MetricUnit.Count,
    numerator:
      'booking_accepted events: each requested stay the organization accepted. A later cancellation is not subtracted.',
    denominator: null,
    filters: ['The organization’s own listings only.'],
    timeBasis: 'The instant the stay was accepted.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [MetricTransactionType.ShortStay],
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.BookingAccepted],
  },
  {
    name: MetricName.BookingRequestToAcceptanceConversion,
    title: 'Stay requests accepted',
    unit: MetricUnit.Ratio,
    numerator: 'Of the requests in the denominator, those the organization accepted.',
    denominator: 'Stay requests received in the period: booking_requested events.',
    filters: ['The organization’s own listings only.'],
    timeBasis: 'The instant the guest asked, for both stages: a cohort.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [MetricTransactionType.ShortStay],
    // A request is answered or expires within RESERVATION_RESPONSE_HOURS (24).
    settlingHours: 48,
    depth: AnalyticsDepth.Advanced,
    stages: [AnalyticsEventName.BookingRequested, AnalyticsEventName.BookingAccepted],
  },
  {
    name: MetricName.NightsAcceptedByStayDate,
    title: 'Nights accepted, by stay date',
    unit: MetricUnit.Count,
    numerator:
      'Nights of accepted stays (booking_accepted), as accepted, each counted on its own stay date, from arrival up to but not including departure. A later cancellation is not subtracted, and a later amendment does not move them: this counts what was accepted, not occupancy.',
    denominator: null,
    filters: ['The organization’s own listings only.'],
    timeBasis:
      'The stay date: the property’s local calendar date, never an instant and never the server’s zone.',
    timeZone: MetricTimeZone.PropertyLocal,
    periodBoundary: 'Stay dates from `from` up to but not including `until`, both local dates.',
    transactionTypes: [MetricTransactionType.ShortStay],
    // An acceptance can be made up to the night itself.
    settlingHours: 24,
    depth: AnalyticsDepth.Basic,
    stages: [AnalyticsEventName.BookingAccepted],
  },
  {
    name: MetricName.PlatformRevenue,
    title: 'Platform revenue',
    unit: MetricUnit.Money,
    numerator:
      'The ledger’s platform revenue account, net: credits less debits, so a chargeback’s reversal is taken off the kind of payment it reverses.',
    denominator: null,
    filters: [
      'One figure per currency and per kind of payment: listing fees, subscriptions, advertising.',
      'Never summed across currencies: no conversion basis is applied.',
    ],
    timeBasis: 'The instant each posting took effect in the ledger.',
    timeZone: MetricTimeZone.Utc,
    periodBoundary: HALF_OPEN,
    transactionTypes: [
      MetricTransactionType.ListingFee,
      MetricTransactionType.Subscription,
      MetricTransactionType.Advertising,
    ],
    // A card payment can be disputed for about 120 days.
    settlingHours: 120 * 24,
    depth: AnalyticsDepth.Advanced,
    stages: [],
  },
];

export function definitionOf(name: MetricName): MetricDefinition {
  const found = METRICS.find((metric) => metric.name === name);
  if (!found) throw new Error(`No definition for metric ${name}`);
  return found;
}

/** The definition as served, field by field: never the internal stage list. */
export function definitionView(metric: MetricDefinition): MetricDefinitionView {
  return {
    name: metric.name,
    title: metric.title,
    unit: metric.unit,
    numerator: metric.numerator,
    denominator: metric.denominator,
    filters: metric.filters,
    timeBasis: metric.timeBasis,
    timeZone: metric.timeZone,
    periodBoundary: metric.periodBoundary,
    transactionTypes: metric.transactionTypes,
    settlingHours: metric.settlingHours,
    depth: metric.depth,
  };
}

/** A conversion's share: null for a share of nothing, never a division by zero. */
export function share(from: number, to: number): number | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || to > from) {
    throw new Error(`A conversion of ${to} from ${from} is not a share`);
  }
  return from === 0 ? null : to / from;
}

/**
 * ANL-013: a figure is provisional while its period's end is less than its
 * metric's settling time ago.
 */
export function provisional(metric: MetricDefinition, periodEnd: Date, now: Date): boolean {
  return now.getTime() < periodEnd.getTime() + metric.settlingHours * 3_600_000;
}
