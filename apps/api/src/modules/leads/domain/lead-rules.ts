import {
  ListingIntent,
  LeadStatus,
  OfferSide,
  OfferStatus,
} from '@officialjwise/property-booking-contracts';

/** Intents a person can enquire about. A short stay is asked for by booking, not by enquiry. */
export const ENQUIRY_INTENTS: readonly ListingIntent[] = [
  ListingIntent.Sale,
  ListingIntent.LongTermRent,
  ListingIntent.CommercialLease,
];

/** Intents an offer can be made on: buying, or taking a commercial lease (LEAD-015). */
export const OFFER_INTENTS: readonly ListingIntent[] = [
  ListingIntent.Sale,
  ListingIntent.CommercialLease,
];

/** A lead still being worked. The partial unique index allows one per person per listing. */
export const OPEN_LEAD_STATUSES: readonly LeadStatus[] = [
  LeadStatus.New,
  LeadStatus.Assigned,
  LeadStatus.Contacted,
  LeadStatus.Qualified,
  LeadStatus.ViewingArranged,
  LeadStatus.OfferInProgress,
];

export function isOpenLead(status: LeadStatus): boolean {
  return OPEN_LEAD_STATUSES.includes(status);
}

/**
 * LEAD-007: where a member may move a lead by hand. `assigned` is reached
 * only by assigning someone, never by setting it; `archived` is the end of
 * every path.
 */
export const LEAD_TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  [LeadStatus.New]: [
    LeadStatus.Contacted,
    LeadStatus.Qualified,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.Assigned]: [
    LeadStatus.Contacted,
    LeadStatus.Qualified,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.Contacted]: [
    LeadStatus.Qualified,
    LeadStatus.ViewingArranged,
    LeadStatus.OfferInProgress,
    LeadStatus.Won,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.Qualified]: [
    LeadStatus.ViewingArranged,
    LeadStatus.OfferInProgress,
    LeadStatus.Won,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.ViewingArranged]: [
    LeadStatus.Qualified,
    LeadStatus.OfferInProgress,
    LeadStatus.Won,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.OfferInProgress]: [
    LeadStatus.ViewingArranged,
    LeadStatus.Won,
    LeadStatus.Lost,
    LeadStatus.Archived,
  ],
  [LeadStatus.Won]: [LeadStatus.Archived],
  [LeadStatus.Lost]: [LeadStatus.Archived],
  [LeadStatus.Archived]: [],
};

export function canMoveLead(from: LeadStatus, to: LeadStatus): boolean {
  return LEAD_TRANSITIONS[from].includes(to);
}

/** Stages a lead passes through on its own as the work happens, in order. */
const PROGRESS: readonly LeadStatus[] = [
  LeadStatus.New,
  LeadStatus.Assigned,
  LeadStatus.Contacted,
  LeadStatus.Qualified,
  LeadStatus.ViewingArranged,
  LeadStatus.OfferInProgress,
];

/**
 * The stage a lead moves to when a viewing is confirmed or an offer is made,
 * or null when it is already there or past it. Only forward, and never out
 * of a closed lead.
 */
export function advancedBy(
  current: LeadStatus,
  activity: 'viewing_confirmed' | 'offer_made',
): LeadStatus | null {
  const target =
    activity === 'viewing_confirmed' ? LeadStatus.ViewingArranged : LeadStatus.OfferInProgress;
  const from = PROGRESS.indexOf(current);
  return from >= 0 && from < PROGRESS.indexOf(target) ? target : null;
}

/** An offer that can still be answered. */
export const OPEN_OFFER_STATUSES: readonly OfferStatus[] = [
  OfferStatus.Submitted,
  OfferStatus.UnderConsideration,
];

/**
 * An offer's status as it stands at `now`: an open offer past its expiry has
 * lapsed whether or not the sweep has recorded it yet (LEAD-016).
 */
export function offerStatusAt(
  offer: { readonly status: OfferStatus; readonly expiresAt: Date },
  now: Date,
): OfferStatus {
  return OPEN_OFFER_STATUSES.includes(offer.status) && offer.expiresAt.getTime() <= now.getTime()
    ? OfferStatus.Lapsed
    : offer.status;
}

/** The side that answers an offer is the side that did not make it (LEAD-017). */
export function answeringSide(madeBy: OfferSide): OfferSide {
  return madeBy === OfferSide.Offeror ? OfferSide.Organization : OfferSide.Offeror;
}

/** The longest an offer may stay open. */
export const OFFER_MAX_OPEN_DAYS = 90;
