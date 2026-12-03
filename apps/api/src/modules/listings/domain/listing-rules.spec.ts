import {
  AddressDisplayPolicy,
  CompletenessGap,
  ListingIntent,
  ListingStatus,
  PriceBasis,
  PropertyType,
  asCurrencyCode,
  type ListingPrice,
} from '@officialjwise/property-booking-contracts';
import {
  PUBLISHABLE_FROM,
  TRANSITIONS,
  canTransition,
  completenessGaps,
  defaultDisplayPolicy,
  isMaterialPriceChange,
  priceFits,
  type CompletenessInput,
} from './listing-rules';

const price = (amountMinor: number, basis: PriceBasis, currency = 'GHS'): ListingPrice => ({
  amount: { amountMinor, currency: asCurrencyCode(currency) },
  basis,
});

/** PROP-012, PROP-013, PROP-015, PROP-034, and the gate's condition 5. */
describe('listing rules', () => {
  describe('the lifecycle (PROP-013)', () => {
    const ALL = Object.values(ListingStatus);
    const allowed = ALL.flatMap((from) => TRANSITIONS[from].map((to) => [from, to] as const));
    const refused = ALL.flatMap((from) =>
      ALL.filter((to) => !TRANSITIONS[from].includes(to)).map((to) => [from, to] as const),
    );

    it.each(allowed)('permits %s -> %s', (from, to) => {
      expect(canTransition(from, to)).toBe(true);
    });

    it.each(refused)('refuses %s -> %s', (from, to) => {
      expect(canTransition(from, to)).toBe(false);
    });

    it('publishes only from where the gate may restore or first publish', () => {
      expect([...PUBLISHABLE_FROM].sort()).toEqual(
        [
          ListingStatus.Submitted,
          ListingStatus.Paused,
          ListingStatus.Expired,
          ListingStatus.Withdrawn,
        ].sort(),
      );
      expect(PUBLISHABLE_FROM).not.toContain(ListingStatus.Draft);
      expect(PUBLISHABLE_FROM).not.toContain(ListingStatus.InReview);
    });

    it('ends at archived, from which nothing moves', () => {
      expect(TRANSITIONS[ListingStatus.Archived]).toEqual([]);
    });
  });

  describe('price and intent (PROP-012)', () => {
    it.each([
      [ListingIntent.Sale, PriceBasis.TotalSalePrice, true],
      [ListingIntent.Sale, PriceBasis.PerNight, false],
      [ListingIntent.LongTermRent, PriceBasis.PerMonth, true],
      [ListingIntent.LongTermRent, PriceBasis.TotalSalePrice, false],
      [ListingIntent.CommercialLease, PriceBasis.PerSquareMetrePerAnnum, true],
      [ListingIntent.CommercialLease, PriceBasis.PerNight, false],
      [ListingIntent.ShortStay, PriceBasis.PerNight, true],
      [ListingIntent.ShortStay, PriceBasis.PerMonth, false],
    ])('a %s priced %s fits: %s', (intent, basis, fits) => {
      expect(priceFits(intent, price(100_00, basis))).toBe(fits);
    });
  });

  describe('completeness, per intent and property type (gate condition 5)', () => {
    const DESCRIPTION =
      'A bright, well-kept home on a quiet street, close to schools and the airport.';
    const complete: CompletenessInput = {
      intent: ListingIntent.LongTermRent,
      title: 'Three-bedroom house',
      description: DESCRIPTION,
      price: price(8_500_00, PriceBasis.PerMonth),
      property: { type: PropertyType.SingleDwelling, archived: false },
      unit: { archived: false, maxOccupancy: null },
    };

    it('finds nothing missing in a complete listing', () => {
      expect(completenessGaps(complete)).toEqual([]);
    });

    it('reports every gap at once, never only the first', () => {
      expect(
        completenessGaps({
          ...complete,
          title: ' ',
          description: 'Too short.',
          price: null,
          property: { type: PropertyType.SingleDwelling, archived: true },
          unit: null,
        }),
      ).toEqual([
        CompletenessGap.Title,
        CompletenessGap.Description,
        CompletenessGap.Price,
        CompletenessGap.PropertyArchived,
        CompletenessGap.Unit,
      ]);
    });

    it.each([
      [ListingIntent.ShortStay, PropertyType.Land, CompletenessGap.IntentForPropertyType],
      [ListingIntent.LongTermRent, PropertyType.Office, CompletenessGap.IntentForPropertyType],
      [
        ListingIntent.CommercialLease,
        PropertyType.SingleDwelling,
        CompletenessGap.IntentForPropertyType,
      ],
    ])('refuses %s on %s', (intent, type, gap) => {
      expect(
        completenessGaps({
          ...complete,
          intent,
          price: null,
          property: { type, archived: false },
        }),
      ).toContain(gap);
    });

    it('needs a described property, not one recorded with its identity only', () => {
      expect(
        completenessGaps({ ...complete, property: { type: null, archived: false } }),
      ).toContain(CompletenessGap.PropertyModel);
    });

    it('needs a unit for rent and short stay, and the unit’s occupancy for a short stay', () => {
      expect(completenessGaps({ ...complete, unit: null })).toEqual([CompletenessGap.Unit]);
      expect(
        completenessGaps({
          ...complete,
          intent: ListingIntent.ShortStay,
          price: price(650_00, PriceBasis.PerNight),
        }),
      ).toEqual([CompletenessGap.UnitMaxOccupancy]);
      expect(
        completenessGaps({
          ...complete,
          intent: ListingIntent.Sale,
          price: price(2_500_000_00, PriceBasis.TotalSalePrice),
          unit: null,
        }),
      ).toEqual([]);
    });

    it('catches a price whose basis does not fit the intent', () => {
      expect(completenessGaps({ ...complete, price: price(650_00, PriceBasis.PerNight) })).toEqual([
        CompletenessGap.PriceBasis,
      ]);
    });
  });

  describe('material change (PROP-015)', () => {
    const monthly = price(10_000_00, PriceBasis.PerMonth);

    it.each([
      [price(10_999_00, PriceBasis.PerMonth), 10, false],
      [price(11_000_00, PriceBasis.PerMonth), 10, true],
      [price(9_000_00, PriceBasis.PerMonth), 10, true],
      [price(9_001_00, PriceBasis.PerMonth), 10, false],
      [price(10_100_00, PriceBasis.PerMonth), 1, true],
    ])('%j at a %s%% threshold is material: %s', (after, threshold, material) => {
      expect(isMaterialPriceChange(monthly, after, threshold)).toBe(material);
    });

    it('treats a change of currency or basis as material whatever the figure', () => {
      expect(isMaterialPriceChange(monthly, price(10_000_00, PriceBasis.PerAnnum), 50)).toBe(true);
      expect(isMaterialPriceChange(monthly, price(10_000_00, PriceBasis.PerMonth, 'USD'), 50)).toBe(
        true,
      );
    });

    it('treats setting or clearing a price as material', () => {
      expect(isMaterialPriceChange(null, monthly, 10)).toBe(true);
      expect(isMaterialPriceChange(monthly, null, 10)).toBe(true);
      expect(isMaterialPriceChange(null, null, 10)).toBe(false);
    });
  });

  it('never defaults residential supply to its full address (PROP-034)', () => {
    for (const type of [
      PropertyType.SingleDwelling,
      PropertyType.ApartmentBlock,
      PropertyType.ResidentialBuilding,
      null,
    ]) {
      expect(defaultDisplayPolicy(type)).toBe(AddressDisplayPolicy.ApproximateArea);
    }
    for (const type of Object.values(PropertyType)) {
      expect(defaultDisplayPolicy(type)).not.toBe(AddressDisplayPolicy.FullAddress);
    }
  });
});
