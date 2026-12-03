import { Injectable } from '@nestjs/common';
import { GeoCapability } from '@/infrastructure/database/geo/geo-capability';
import { EARTH_RADIUS_METRES, boxAround, type GeoPoint } from '../domain/geo';

/**
 * A condition or expression to add to a search query, with its parameters.
 * Every geo operation reads the display point (SEA-015): a radius drawn
 * around a hidden location, then shrunk, would otherwise find it.
 */
export interface SqlFragment {
  readonly sql: string;
  readonly parameters: Readonly<Record<string, number>>;
}

/**
 * The radius filter and the distance measure, two ways, chosen once at boot
 * by the `GeoCapability` probe (SEA-013, ADR-0005). Both measure on the
 * same sphere; `test/integration/search-geo-parity.spec.ts` holds them to
 * the same rows for the same fixture. A bounding box is a latitude and
 * longitude rectangle by definition, so both strategies answer it the same
 * way, on the indexed canonical columns, and it is not part of this seam.
 */
export interface GeoStrategy {
  readonly name: 'postgis' | 'great_circle';
  within(alias: string, centre: GeoPoint, metres: number): SqlFragment;
  /** Metres from `centre` to the display point, as a double. */
  distance(alias: string, centre: GeoPoint): SqlFragment;
}

/** `ST_DWithin` on the display point's geography, through its GIST index. */
export class PostgisGeoStrategy implements GeoStrategy {
  readonly name = 'postgis';

  within(alias: string, centre: GeoPoint, metres: number): SqlFragment {
    return {
      sql: `ST_DWithin(${alias}.display_location, ST_SetSRID(ST_MakePoint(:geoLng, :geoLat), 4326)::geography, :geoMetres, false)`,
      parameters: { geoLat: centre.latitude, geoLng: centre.longitude, geoMetres: metres },
    };
  }

  distance(alias: string, centre: GeoPoint): SqlFragment {
    return {
      sql: `ST_Distance(${alias}.display_location, ST_SetSRID(ST_MakePoint(:geoLng, :geoLat), 4326)::geography, false)`,
      parameters: { geoLat: centre.latitude, geoLng: centre.longitude },
    };
  }
}

/**
 * Without PostGIS: the circle's bounding box on the indexed latitude and
 * longitude, then the exact great-circle distance on what is left.
 */
export class GreatCircleGeoStrategy implements GeoStrategy {
  readonly name = 'great_circle';

  within(alias: string, centre: GeoPoint, metres: number): SqlFragment {
    const box = boxAround(centre, metres);
    const distance = this.distance(alias, centre);
    return {
      sql:
        `${alias}.display_latitude BETWEEN :geoMinLat AND :geoMaxLat ` +
        `AND ${alias}.display_longitude BETWEEN :geoMinLng AND :geoMaxLng ` +
        `AND ${distance.sql} <= :geoMetres`,
      parameters: {
        ...distance.parameters,
        geoMinLat: box.minLatitude,
        geoMaxLat: box.maxLatitude,
        geoMinLng: box.minLongitude,
        geoMaxLng: box.maxLongitude,
        geoMetres: metres,
      },
    };
  }

  distance(alias: string, centre: GeoPoint): SqlFragment {
    const lat = `${alias}.display_latitude::float8`;
    const lng = `${alias}.display_longitude::float8`;
    return {
      sql:
        `(2 * ${EARTH_RADIUS_METRES} * asin(least(1, sqrt(` +
        `power(sin(radians(${lat} - :geoLat) / 2), 2) + ` +
        `cos(radians(:geoLat)) * cos(radians(${lat})) * power(sin(radians(${lng} - :geoLng) / 2), 2)` +
        `))))`,
      parameters: { geoLat: centre.latitude, geoLng: centre.longitude },
    };
  }
}

/** The strategy this database supports, decided once at boot. */
@Injectable()
export class GeoStrategies {
  readonly active: GeoStrategy;

  constructor(capability: GeoCapability) {
    this.active = capability.hasPostgis ? new PostgisGeoStrategy() : new GreatCircleGeoStrategy();
  }
}
