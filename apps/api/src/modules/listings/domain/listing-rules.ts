import {
  AddressDisplayPolicy,
  CompletenessGap,
  ListingIntent,
  ListingStatus,
  PriceBasis,
  PropertyType,
  type ListingPrice,
} from '@officialjwise/property-booking-contracts';

/**
 * The listing's rules, as pure functions: its lifecycle (PROP-013), what a
 * price may be for an intent (PROP-012), what a property type may be listed
 * for, completeness (the gate's condition 5) and what makes a change
 * material (PROP-015).
 */

/**
 * Permitted transitions, from each status. `published` appears only as the
 * publish gate's target: the gate is the one caller allowed to ask for it,
 * and the database refuses it from anywhere else.
 */
export const TRANSITIONS: Readonly<Record<ListingStatus, readonly ListingStatus[]>> = {
  [ListingStatus.Draft]: [ListingStatus.Submitted, ListingStatus.Archived],
  [ListingStatus.Submitted]: [
    ListingStatus.InReview,
    ListingStatus.Published,
    ListingStatus.Draft,
    ListingStatus.Archived,
  ],
  [ListingStatus.InReview]: [ListingStatus.Submitted, ListingStatus.Draft],
  [ListingStatus.Published]: [
    ListingStatus.Paused,
    ListingStatus.Expired,
    ListingStatus.Withdrawn,
    ListingStatus.InReview,
    ListingStatus.LetOrSold,
  ],
  [ListingStatus.Paused]: [
    ListingStatus.Published,
    ListingStatus.Withdrawn,
    ListingStatus.Archived,
  ],
  [ListingStatus.Expired]: [ListingStatus.Published, ListingStatus.Archived],
  [ListingStatus.Withdrawn]: [ListingStatus.Published, ListingStatus.Draft, ListingStatus.Archived],
  [ListingStatus.LetOrSold]: [ListingStatus.Archived],
  [ListingStatus.Archived]: [],
};

export function canTransition(from: ListingStatus, to: ListingStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** The statuses the publish gate may publish from. */
export const PUBLISHABLE_FROM: readonly ListingStatus[] = (
  Object.keys(TRANSITIONS) as ListingStatus[]
).filter((status) => canTransition(status, ListingStatus.Published));

/** Whose content may change, and how: everything but review, completion and archive. */
export const EDITABLE: readonly ListingStatus[] = [
  ListingStatus.Draft,
  ListingStatus.Submitted,
  ListingStatus.Published,
  ListingStatus.Paused,
  ListingStatus.Expired,
  ListingStatus.Withdrawn,
];

/** PROP-012: the bases a price may have, for each intent. */
export const PRICE_BASES: Readonly<Record<ListingIntent, readonly PriceBasis[]>> = {
  [ListingIntent.Sale]: [PriceBasis.TotalSalePrice],
  [ListingIntent.LongTermRent]: [PriceBasis.PerMonth, PriceBasis.PerAnnum],
  [ListingIntent.CommercialLease]: [
    PriceBasis.PerMonth,
    PriceBasis.PerAnnum,
    PriceBasis.PerSquareMetrePerAnnum,
  ],
  [ListingIntent.ShortStay]: [PriceBasis.PerNight],
};

const RESIDENTIAL: readonly PropertyType[] = [
  PropertyType.SingleDwelling,
  PropertyType.ApartmentBlock,
  PropertyType.ResidentialBuilding,
];

/** What each property type may be listed for. */
export const INTENTS_BY_PROPERTY_TYPE: Readonly<Record<PropertyType, readonly ListingIntent[]>> = {
  [PropertyType.SingleDwelling]: [
    ListingIntent.Sale,
    ListingIntent.LongTermRent,
    ListingIntent.ShortStay,
  ],
  [PropertyType.ApartmentBlock]: [
    ListingIntent.Sale,
    ListingIntent.LongTermRent,
    ListingIntent.ShortStay,
  ],
  [PropertyType.ResidentialBuilding]: [
    ListingIntent.Sale,
    ListingIntent.LongTermRent,
    ListingIntent.ShortStay,
  ],
  [PropertyType.Land]: [ListingIntent.Sale, ListingIntent.CommercialLease],
  [PropertyType.Retail]: [ListingIntent.Sale, ListingIntent.CommercialLease],
  [PropertyType.Office]: [ListingIntent.Sale, ListingIntent.CommercialLease],
  [PropertyType.Industrial]: [ListingIntent.Sale, ListingIntent.CommercialLease],
  [PropertyType.MixedUse]: [
    ListingIntent.Sale,
    ListingIntent.LongTermRent,
    ListingIntent.CommercialLease,
    ListingIntent.ShortStay,
  ],
};

/** Rent and short stay are of a unit; a sale or lease may be of the whole property. */
const UNIT_REQUIRED: readonly ListingIntent[] = [
  ListingIntent.LongTermRent,
  ListingIntent.ShortStay,
];

/** The shortest description that says anything. */
export const MIN_DESCRIPTION_LENGTH = 50;

/**
 * PROP-034: residential supply never defaults to its full address. The
 * organization may still choose it.
 */
export function defaultDisplayPolicy(type: PropertyType | null): AddressDisplayPolicy {
  return type === null || RESIDENTIAL.includes(type)
    ? AddressDisplayPolicy.ApproximateArea
    : AddressDisplayPolicy.StreetOnly;
}

export function priceFits(intent: ListingIntent, price: ListingPrice): boolean {
  return PRICE_BASES[intent].includes(price.basis);
}

export interface CompletenessInput {
  readonly intent: ListingIntent;
  readonly title: string;
  readonly description: string | null;
  readonly price: ListingPrice | null;
  readonly property: {
    readonly type: PropertyType | null;
    readonly archived: boolean;
  };
  readonly unit: {
    readonly archived: boolean;
    readonly maxOccupancy: number | null;
  } | null;
}

/**
 * Everything the listing still lacks for its intent and property type: the
 * publish gate's condition 5. Every gap, never only the first.
 */
export function completenessGaps(input: CompletenessInput): CompletenessGap[] {
  const gaps: CompletenessGap[] = [];
  if (input.title.trim().length === 0) {
    gaps.push(CompletenessGap.Title);
  }
  if ((input.description?.trim().length ?? 0) < MIN_DESCRIPTION_LENGTH) {
    gaps.push(CompletenessGap.Description);
  }
  if (input.price === null) {
    gaps.push(CompletenessGap.Price);
  } else if (!priceFits(input.intent, input.price)) {
    gaps.push(CompletenessGap.PriceBasis);
  }
  const type = input.property.type;
  if (type === null) {
    gaps.push(CompletenessGap.PropertyModel);
  } else if (!INTENTS_BY_PROPERTY_TYPE[type].includes(input.intent)) {
    gaps.push(CompletenessGap.IntentForPropertyType);
  }
  if (input.property.archived) {
    gaps.push(CompletenessGap.PropertyArchived);
  }
  if (input.unit === null) {
    if (UNIT_REQUIRED.includes(input.intent)) {
      gaps.push(CompletenessGap.Unit);
    }
  } else {
    if (input.unit.archived) {
      gaps.push(CompletenessGap.UnitArchived);
    }
    if (input.intent === ListingIntent.ShortStay && input.unit.maxOccupancy === null) {
      gaps.push(CompletenessGap.UnitMaxOccupancy);
    }
  }
  return gaps;
}

/**
 * PROP-015: whether a price change is material. A different currency or
 * basis always is; otherwise a change of at least `thresholdPercent` of the
 * old figure, either way.
 */
export function isMaterialPriceChange(
  before: ListingPrice | null,
  after: ListingPrice | null,
  thresholdPercent: number,
): boolean {
  if (before === null || after === null) {
    return before !== after;
  }
  if (before.amount.currency !== after.amount.currency || before.basis !== after.basis) {
    return true;
  }
  const change = Math.abs(after.amount.amountMinor - before.amount.amountMinor);
  // Integer arithmetic: change / before >= threshold / 100.
  return change * 100 >= before.amount.amountMinor * thresholdPercent;
}
