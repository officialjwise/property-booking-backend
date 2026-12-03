import {
  AddressDisplayPolicy,
  type ApproximateArea,
  type PublicLocation,
} from '@officialjwise/property-booking-contracts';

/**
 * Address privacy, as pure functions. PROP-034 to PROP-036.
 *
 * An approximate location is the centre of the grid cell the property lies
 * in. It depends only on the true point, so every request, and every listing
 * of the property, gets the same answer: there is no noise to average away,
 * and every property in the cell shares it, so nothing narrows it further.
 * A random offset per request would average out to the true point.
 */

/** About 1.1 km of latitude: the default cell. */
export const DEFAULT_GRID_DEGREES = 0.01;
const METRES_PER_DEGREE = 111_320;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

export function approximateArea(
  latitude: number,
  longitude: number,
  gridDegrees: number = DEFAULT_GRID_DEGREES,
): ApproximateArea {
  const centre = (value: number): number =>
    round6((Math.floor(value / gridDegrees) + 0.5) * gridDegrees);
  const lat = centre(latitude);
  const lng = centre(longitude);
  const halfHeight = (gridDegrees * METRES_PER_DEGREE) / 2;
  const halfWidth = (gridDegrees * METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180)) / 2;
  return {
    latitude: lat,
    longitude: lng,
    radiusMetres: Math.ceil(Math.hypot(halfHeight, halfWidth) / 100) * 100,
  };
}

/** What a public location is built from: a described property's model. */
export interface LocatedProperty {
  readonly houseNumber: string | null;
  readonly streetLine: string | null;
  readonly streetLine2: string | null;
  readonly locality: string;
  readonly administrativeArea: string;
  readonly postalCode: string | null;
  readonly country: string;
  readonly nationalAddressCode: string | null;
  readonly latitude: number;
  readonly longitude: number;
}

/**
 * PROP-035: the location at exactly the precision the policy allows. For
 * anything but `full_address` the precise coordinate is withheld by never
 * being copied into the result, not by rounding it.
 */
export function publicLocation(
  property: LocatedProperty,
  policy: AddressDisplayPolicy,
  gridDegrees: number = DEFAULT_GRID_DEGREES,
): PublicLocation {
  switch (policy) {
    case AddressDisplayPolicy.FullAddress:
      return {
        precision: AddressDisplayPolicy.FullAddress,
        address: {
          houseNumber: property.houseNumber,
          streetLine: property.streetLine,
          streetLine2: property.streetLine2,
          locality: property.locality,
          administrativeArea: property.administrativeArea,
          postalCode: property.postalCode,
          country: property.country,
          nationalAddressCode: property.nationalAddressCode,
        },
        coordinates: { latitude: property.latitude, longitude: property.longitude },
      };
    case AddressDisplayPolicy.StreetOnly:
      return {
        precision: AddressDisplayPolicy.StreetOnly,
        streetLine: property.streetLine,
        locality: property.locality,
        administrativeArea: property.administrativeArea,
        country: property.country,
        area: approximateArea(property.latitude, property.longitude, gridDegrees),
      };
    case AddressDisplayPolicy.ApproximateArea:
      return {
        precision: AddressDisplayPolicy.ApproximateArea,
        locality: property.locality,
        administrativeArea: property.administrativeArea,
        country: property.country,
        area: approximateArea(property.latitude, property.longitude, gridDegrees),
      };
  }
}
