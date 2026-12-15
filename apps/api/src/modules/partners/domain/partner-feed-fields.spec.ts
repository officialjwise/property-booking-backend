import {
  AddressDisplayPolicy,
  ListingIntent,
  PartnerFeedField,
  PriceBasis,
  PropertyType,
  asCurrencyCode,
  asIsoDateTime,
  type PublicListing,
  type PublicLocation,
} from '@officialjwise/property-booking-contracts';
import { PARTNER_FEED_FIELDS, partnerItem } from './partner-feed-fields';

const LOCATIONS: Record<AddressDisplayPolicy, PublicLocation> = {
  [AddressDisplayPolicy.FullAddress]: {
    precision: AddressDisplayPolicy.FullAddress,
    address: {
      houseNumber: '14',
      streetLine: 'Liberation Road',
      streetLine2: null,
      locality: 'Airport Residential Area',
      administrativeArea: 'Greater Accra',
      postalCode: null,
      country: 'GH',
      nationalAddressCode: 'GA-183-8164',
    },
    coordinates: { latitude: 5.603717, longitude: -0.186964 },
  },
  [AddressDisplayPolicy.StreetOnly]: {
    precision: AddressDisplayPolicy.StreetOnly,
    streetLine: 'Liberation Road',
    locality: 'Airport Residential Area',
    administrativeArea: 'Greater Accra',
    country: 'GH',
    area: { latitude: 5.6041, longitude: -0.1873, radiusMetres: 250 },
  },
  [AddressDisplayPolicy.ApproximateArea]: {
    precision: AddressDisplayPolicy.ApproximateArea,
    locality: 'Airport Residential Area',
    administrativeArea: 'Greater Accra',
    country: 'GH',
    area: { latitude: 5.6052, longitude: -0.1881, radiusMetres: 1_000 },
  },
};

function listing(precision: AddressDisplayPolicy): PublicListing {
  return {
    id: '7d1c9f2e-4b8a-4c3e-9f1d-2a6b8c0e4f13' as PublicListing['id'],
    organizationId: '0b2e4c6a-8d1f-4a3b-9c5e-7f9a1b3d5e70' as PublicListing['organizationId'],
    intent: ListingIntent.LongTermRent,
    title: 'Three-bedroom house in Airport Residential',
    description: 'A bright, well-kept home.',
    price: {
      amount: { amountMinor: 850_000, currency: asCurrencyCode('GHS') },
      basis: PriceBasis.PerMonth,
    },
    propertyType: PropertyType.SingleDwelling,
    unit: {
      type: 'house',
      bedrooms: 3,
      bathrooms: 2,
      floorArea: { value: 180, unit: 'sqm' },
      maxOccupancy: 6,
    } as unknown as PublicListing['unit'],
    land: null,
    location: LOCATIONS[precision],
    media: [
      {
        id: '3a5c7e9b-1d2f-4a6b-8c0e-2f4a6c8e0b13',
        kind: 'image',
        caption: 'Front of the house',
        url: 'https://media.example.test/v/3a5c/large.jpg',
      },
    ] as unknown as PublicListing['media'],
    publishedAt: asIsoDateTime(new Date('2027-05-03T09:00:00.000Z')),
    expiresAt: asIsoDateTime(new Date('2027-08-01T09:00:00.000Z')),
  };
}

/** Adds a field to every object, at every depth, as a careless change to the view might. */
function tagged<T>(value: T): T {
  if (Array.isArray(value)) return value.map(tagged) as T;
  if (value === null || typeof value !== 'object') return value;
  const copy: Record<string, unknown> = { canary: 'inv-e1', internalNote: 'inv-e1-note' };
  for (const [key, inner] of Object.entries(value)) copy[key] = tagged(inner);
  return copy as T;
}

/** Every key of a value, at every depth, as `a.b.c`. */
function paths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((inner) => paths(inner, `${prefix}[]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => [
    `${prefix}${key}`,
    ...paths(inner, `${prefix}${key}.`),
  ]);
}

describe('the partner feed’s allowlist (PRT-008, PRT-010, INV-E1)', () => {
  it('names every field of the catalogue, in its order', () => {
    expect(PARTNER_FEED_FIELDS).toEqual(Object.values(PartnerFeedField));
  });

  it.each(Object.values(AddressDisplayPolicy))(
    'builds an item from the scope alone, and nothing added to the view at any depth passes (%s)',
    (precision) => {
      const view = listing(precision);
      const clean = partnerItem(view, PARTNER_FEED_FIELDS);
      expect(Object.keys(clean)).toEqual(['listingId', ...PARTNER_FEED_FIELDS]);
      expect(clean.listingId).toBe(view.id);
      for (const field of PARTNER_FEED_FIELDS) {
        expect(clean[field]).toEqual(view[field]);
      }
      // The organization the view carries is not in the catalogue.
      expect(JSON.stringify(clean)).not.toContain(view.organizationId);

      const careless = partnerItem(tagged(view), PARTNER_FEED_FIELDS);
      expect(careless).toEqual(clean);
      expect(paths(careless).filter((path) => /canary|internalNote/.test(path))).toEqual([]);
    },
  );

  it.each(PARTNER_FEED_FIELDS)(
    'gives the listing id and %s alone for a scope of that field',
    (field) => {
      const item = partnerItem(tagged(listing(AddressDisplayPolicy.ApproximateArea)), [field]);
      expect(Object.keys(item)).toEqual(['listingId', field]);
    },
  );

  it('gives the listing id alone for an empty scope, which never reaches a read', () => {
    expect(partnerItem(listing(AddressDisplayPolicy.FullAddress), [])).toEqual({
      listingId: '7d1c9f2e-4b8a-4c3e-9f1d-2a6b8c0e4f13',
    });
  });

  it('copies no object it was given: changing the item changes nothing of the view', () => {
    const view = listing(AddressDisplayPolicy.FullAddress);
    const item = partnerItem(view, PARTNER_FEED_FIELDS);
    const seen = new Set<unknown>();
    const collect = (value: unknown) => {
      if (value !== null && typeof value === 'object') {
        seen.add(value);
        Object.values(value).forEach(collect);
      }
    };
    collect(view);
    const shared: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (value !== null && typeof value === 'object') {
        if (seen.has(value)) shared.push(path);
        for (const [key, inner] of Object.entries(value)) walk(inner, `${path}.${key}`);
      }
    };
    walk(item, 'item');
    expect(shared).toEqual([]);
  });
});
