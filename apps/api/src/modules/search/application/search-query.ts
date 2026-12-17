import { SearchSort } from '@officialjwise/property-booking-contracts';
import { Brackets, type EntityManager, type SelectQueryBuilder } from 'typeorm';
import type { StayCondition } from '@/modules/rates/public';
import type { SearchCriteria } from '../domain/search-criteria';
import type { KeyCast } from '../domain/search-cursor';
import type { SearchDocumentEntity } from '../infrastructure/search.entities';
import type { GeoStrategy } from './geo-strategies';

/** The alias every search query uses for `search_documents`. */
export const D = 'd';

const TEXT_QUERY = `websearch_to_tsquery('english'::regconfig, :searchText)`;

/**
 * Applies every filter the criteria carry. The search list and the map use
 * this one function, so they always describe the same set (SEA-017).
 * `available` is the dated stay's condition, null when the criteria name no
 * dates: required, so that no caller forgets to ask (SEA-005).
 */
export function applyCriteria(
  builder: SelectQueryBuilder<SearchDocumentEntity>,
  criteria: SearchCriteria,
  geo: GeoStrategy,
  available: StayCondition | null,
  localities?: readonly string[] | null,
): SelectQueryBuilder<SearchDocumentEntity> {
  builder.andWhere(`${D}.intent = :intent`, { intent: criteria.intent });
  if (criteria.text) {
    builder.andWhere(`${D}.document @@ ${TEXT_QUERY}`, { searchText: criteria.text });
  }
  if (criteria.country) {
    builder.andWhere(`${D}.country = :country`, { country: criteria.country });
  }
  if (criteria.administrativeArea) {
    builder.andWhere(`lower(${D}.administrative_area) = lower(:administrativeArea)`, {
      administrativeArea: criteria.administrativeArea,
    });
  }
  if (localities) {
    builder.andWhere(`${D}.locality IN (:...localities)`, { localities: [...localities] });
  } else if (criteria.locality) {
    builder.andWhere(`${D}.locality % :locality`, { locality: criteria.locality });
  }
  if (criteria.propertyTypes.length > 0) {
    builder.andWhere(`${D}.property_type IN (:...propertyTypes)`, {
      propertyTypes: criteria.propertyTypes,
    });
  }
  if (criteria.currency) {
    builder.andWhere(`${D}.price_currency = :currency`, { currency: criteria.currency });
  }
  between(builder, `${D}.price_amount_minor`, 'price', criteria.price);
  if (criteria.minBedrooms !== null) {
    builder.andWhere(`${D}.bedrooms >= :minBedrooms`, { minBedrooms: criteria.minBedrooms });
  }
  if (criteria.minBathrooms !== null) {
    builder.andWhere(`${D}.bathrooms >= :minBathrooms`, { minBathrooms: criteria.minBathrooms });
  }
  between(builder, `${D}.floor_area_sqm`, 'floorArea', criteria.floorAreaSqm);
  between(builder, `${D}.land_parcel_sqm`, 'parcel', criteria.parcelSqm);
  if (criteria.tenures.length > 0) {
    builder.andWhere(`${D}.land_tenure IN (:...tenures)`, { tenures: criteria.tenures });
  }
  if (criteria.guests !== null) {
    builder.andWhere(`${D}.max_occupancy >= :guests`, { guests: criteria.guests });
  }
  if (available) {
    builder.andWhere(available.sql, available.parameters);
  }
  if (criteria.near && criteria.radiusMetres !== null) {
    const within = geo.within(D, criteria.near, criteria.radiusMetres);
    builder.andWhere(within.sql, within.parameters);
  }
  if (criteria.box) {
    builder.andWhere(
      `${D}.display_latitude BETWEEN :boxMinLat AND :boxMaxLat AND ${D}.display_longitude BETWEEN :boxMinLng AND :boxMaxLng`,
      {
        boxMinLat: criteria.box.minLatitude,
        boxMaxLat: criteria.box.maxLatitude,
        boxMinLng: criteria.box.minLongitude,
        boxMaxLng: criteria.box.maxLongitude,
      },
    );
  }
  return builder;
}

function between(
  builder: SelectQueryBuilder<SearchDocumentEntity>,
  column: string,
  name: string,
  range: SearchCriteria['price'],
): void {
  if (range?.min !== null && range?.min !== undefined) {
    builder.andWhere(`${column} >= :${name}Min`, { [`${name}Min`]: range.min });
  }
  if (range?.max !== null && range?.max !== undefined) {
    builder.andWhere(`${column} <= :${name}Max`, { [`${name}Max`]: range.max });
  }
}

/**
 * The localities a fuzzy `locality` names, through the trigram index on the
 * table of names: a misspelt locality still finds it (SEA-002). Resolved to
 * exact names first,
 * so the search itself is an exact match the planner can estimate and
 * index: filtering on similarity inside an ordered, limited scan reads the
 * whole intent when nothing matches. Null when the query names none.
 */
export async function resolveLocalities(
  manager: EntityManager,
  criteria: SearchCriteria,
): Promise<string[] | null> {
  if (!criteria.locality) {
    return null;
  }
  // `search_localities` holds names only, kept by a trigger on the index.
  const rows = await manager.query<Array<{ name: string }>>(
    `SELECT name FROM search_localities WHERE name % $1 ORDER BY name LIMIT 50`,
    [criteria.locality],
  );
  return rows.map((row) => row.name);
}

/** One key of the result order. The listing id, ascending, always follows the last. */
export interface SortKey {
  /** The expression, selected as `alias`, ordered and compared on. */
  readonly sql: string;
  readonly alias: string;
  readonly direction: 'ASC' | 'DESC';
  /** The SQL type a cursor value is cast to, so it compares exactly. */
  readonly cast: KeyCast;
  readonly parameters: Readonly<Record<string, number | string>>;
}

/**
 * The documented order for each sort (SEA-008, SEA-018). Every key's value
 * is read back as text, so a cursor carries it exactly: a timestamp keeps
 * its microseconds and a float its every bit.
 */
export function sortKeys(criteria: SearchCriteria, geo: GeoStrategy): SortKey[] {
  const published: SortKey = {
    sql: `${D}.published_at`,
    alias: 'k_published',
    direction: 'DESC',
    cast: 'timestamptz',
    parameters: {},
  };
  const quality: SortKey = {
    sql: `${D}.rank_score`,
    alias: 'k_quality',
    direction: 'DESC',
    cast: 'integer',
    parameters: {},
  };
  switch (criteria.sort) {
    case SearchSort.Relevance:
      return criteria.text
        ? [
            {
              sql: `ts_rank(${D}.headline, ${TEXT_QUERY})`,
              alias: 'k_text',
              direction: 'DESC',
              cast: 'real',
              parameters: { searchText: criteria.text },
            },
            quality,
            published,
          ]
        : [quality, published];
    case SearchSort.Newest:
      return [published];
    case SearchSort.PriceAscending:
    case SearchSort.PriceDescending:
      return [
        {
          sql: `${D}.price_amount_minor`,
          alias: 'k_price',
          direction: criteria.sort === SearchSort.PriceAscending ? 'ASC' : 'DESC',
          cast: 'bigint',
          parameters: {},
        },
      ];
    case SearchSort.Distance: {
      const distance = geo.distance(D, criteria.near!);
      return [
        {
          sql: distance.sql,
          alias: 'k_distance',
          direction: 'ASC',
          cast: 'float8',
          parameters: distance.parameters,
        },
      ];
    }
  }
}

/**
 * Every order runs one way: the listing id breaks ties in the same
 * direction as the keys before it. A position is then one row-value
 * comparison, which an index range can start from and which evaluates each
 * key once, where an OR of mixed directions would rescan from the start and
 * recompute text rank in every branch.
 */
export function directionOf(keys: readonly SortKey[]): 'ASC' | 'DESC' {
  return keys[0]!.direction;
}

/** Selects every key as text, orders by them, then by the listing id. */
export function orderBy(
  builder: SelectQueryBuilder<SearchDocumentEntity>,
  keys: readonly SortKey[],
): SelectQueryBuilder<SearchDocumentEntity> {
  for (const key of keys) {
    builder.addSelect(`(${key.sql})::text`, key.alias).setParameters({ ...key.parameters });
    builder.addOrderBy(`(${key.sql})`, key.direction);
  }
  return builder.addOrderBy(`${D}.listing_id`, directionOf(keys));
}

/** Where a page ended: each key's value as text, then the listing id. */
export interface SearchPosition {
  readonly values: readonly string[];
  readonly id: string;
}

/** Rows strictly after `position` in the order. */
export function keyset(keys: readonly SortKey[], position: SearchPosition): Brackets {
  return new Brackets((outer) => {
    const parameters: Record<string, string> = { keysetId: position.id };
    const values = keys.map((key, index) => {
      parameters[`keyset${index}`] = position.values[index]!;
      return `CAST(:keyset${index} AS ${key.cast})`;
    });
    const columns = [...keys.map((key) => `(${key.sql})`), `${D}.listing_id`].join(', ');
    const after = directionOf(keys) === 'DESC' ? '<' : '>';
    outer.where(
      `(${columns}) ${after} (${[...values, 'CAST(:keysetId AS uuid)'].join(', ')})`,
      parameters,
    );
  });
}
