import {
  AddressDisplayPolicy,
  PartnerFeedField,
  type PartnerFeedListing,
  type PublicListing,
  type PublicLocation,
} from '@officialjwise/property-booking-contracts';

/**
 * PRT-008, PRT-010, INV-E1: the serialisation allowlist. A partner's item is
 * built here and only here, from the public view of a listing, which is
 * already gate-checked and cut to its address policy, one catalogued field
 * at a time. Every builder names each part it copies and makes a new value.
 * None returns, spreads or copies an object it was given. So a field added
 * to a listing, to its public view, or to any part of one, reaches no
 * partner until it is named here, in a reviewed change, and then approved
 * into a partner's scope.
 */
type Builders = {
  readonly [F in PartnerFeedField]-?: (listing: PublicListing) => PartnerFeedListing[F];
};

function location(source: PublicLocation): PublicLocation {
  switch (source.precision) {
    case AddressDisplayPolicy.FullAddress:
      return {
        precision: source.precision,
        address: {
          houseNumber: source.address.houseNumber,
          streetLine: source.address.streetLine,
          streetLine2: source.address.streetLine2,
          locality: source.address.locality,
          administrativeArea: source.address.administrativeArea,
          postalCode: source.address.postalCode,
          country: source.address.country,
          nationalAddressCode: source.address.nationalAddressCode,
        },
        coordinates: {
          latitude: source.coordinates.latitude,
          longitude: source.coordinates.longitude,
        },
      };
    case AddressDisplayPolicy.StreetOnly:
      return {
        precision: source.precision,
        streetLine: source.streetLine,
        locality: source.locality,
        administrativeArea: source.administrativeArea,
        country: source.country,
        area: {
          latitude: source.area.latitude,
          longitude: source.area.longitude,
          radiusMetres: source.area.radiusMetres,
        },
      };
    case AddressDisplayPolicy.ApproximateArea:
      return {
        precision: source.precision,
        locality: source.locality,
        administrativeArea: source.administrativeArea,
        country: source.country,
        area: {
          latitude: source.area.latitude,
          longitude: source.area.longitude,
          radiusMetres: source.area.radiusMetres,
        },
      };
  }
}

const BUILDERS: Builders = {
  intent: (listing) => listing.intent,
  title: (listing) => listing.title,
  description: (listing) => listing.description,
  price: (listing) => ({
    amount: {
      amountMinor: listing.price.amount.amountMinor,
      currency: listing.price.amount.currency,
    },
    basis: listing.price.basis,
  }),
  propertyType: (listing) => listing.propertyType,
  unit: (listing) =>
    listing.unit === null
      ? null
      : {
          type: listing.unit.type,
          bedrooms: listing.unit.bedrooms,
          bathrooms: listing.unit.bathrooms,
          floorArea:
            listing.unit.floorArea === null
              ? null
              : { value: listing.unit.floorArea.value, unit: listing.unit.floorArea.unit },
          maxOccupancy: listing.unit.maxOccupancy,
        },
  land: (listing) =>
    listing.land === null
      ? null
      : { parcelSizeSqm: listing.land.parcelSizeSqm, tenure: listing.land.tenure },
  location: (listing) => location(listing.location),
  media: (listing) =>
    listing.media.map((item) => ({
      id: item.id,
      kind: item.kind,
      caption: item.caption,
      url: item.url,
    })),
  publishedAt: (listing) => listing.publishedAt,
  expiresAt: (listing) => listing.expiresAt,
};

/** The catalogue, in the order an item lists its fields. */
export const PARTNER_FEED_FIELDS: readonly PartnerFeedField[] = Object.values(PartnerFeedField);

/** One partner's item: the listing's id and each field its scope names, built afresh. */
export function partnerItem(
  listing: PublicListing,
  scope: readonly PartnerFeedField[],
): PartnerFeedListing {
  const item: Record<string, unknown> = { listingId: listing.id };
  for (const field of PARTNER_FEED_FIELDS) {
    if (scope.includes(field)) {
      item[field] = BUILDERS[field](listing);
    }
  }
  return item as unknown as PartnerFeedListing;
}
