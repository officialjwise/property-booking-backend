/**
 * Great-circle geometry on a sphere, as pure functions. SEA-010, SEA-013.
 *
 * The radius is PostGIS's own for a spherical geography calculation (the
 * WGS 84 mean radius), so the fallback strategy measures exactly what
 * `ST_DWithin(..., false)` measures and the parity test can hold them to
 * the same rows.
 */
export const EARTH_RADIUS_METRES = 6_371_008.7714;

export interface GeoPoint {
  readonly latitude: number;
  readonly longitude: number;
}

/** A latitude-longitude rectangle. Never crosses the antimeridian. */
export interface GeoBox {
  readonly minLatitude: number;
  readonly minLongitude: number;
  readonly maxLatitude: number;
  readonly maxLongitude: number;
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const degrees = (value: number): number => (value * 180) / Math.PI;

export function haversineMetres(a: GeoPoint, b: GeoPoint): number {
  const dLat = radians(b.latitude - a.latitude);
  const dLng = radians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The smallest latitude-longitude rectangle holding every point within
 * `metres` of `centre`: the fallback's indexed pre-filter, which the exact
 * great-circle test then narrows. Clamped at the poles and at ±180°, so a
 * radius reaching across the antimeridian is cut there; the markets served
 * are nowhere near it.
 */
export function boxAround(centre: GeoPoint, metres: number): GeoBox {
  const angular = metres / EARTH_RADIUS_METRES;
  const dLat = degrees(angular);
  const minLatitude = centre.latitude - dLat;
  const maxLatitude = centre.latitude + dLat;
  if (minLatitude <= -90 || maxLatitude >= 90) {
    return {
      minLatitude: Math.max(-90, minLatitude),
      minLongitude: -180,
      maxLatitude: Math.min(90, maxLatitude),
      maxLongitude: 180,
    };
  }
  // The widest longitude the circle reaches, at the latitude where it
  // touches its bounding meridians.
  const dLng = degrees(
    Math.asin(Math.min(1, Math.sin(angular) / Math.cos(radians(centre.latitude)))),
  );
  return {
    minLatitude,
    minLongitude: Math.max(-180, centre.longitude - dLng),
    maxLatitude,
    maxLongitude: Math.min(180, centre.longitude + dLng),
  };
}
