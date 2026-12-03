import {
  ListingIntent,
  SEARCH_MAX_RADIUS_KM,
  SearchSort,
  type ApiErrorDetail,
  type LandTenure,
  type PropertyType,
} from '@officialjwise/property-booking-contracts';
import { validationFailed } from '@/common/errors/app-error';
import type { GeoBox, GeoPoint } from './geo';

/**
 * What a search asks, after the DTO has checked each parameter's shape:
 * the cross-parameter rules, which a DTO cannot see. Every problem is
 * reported at once, and nothing is ignored (SEA-009).
 */
export interface RawSearchInput {
  readonly intent: ListingIntent;
  readonly q?: string;
  readonly country?: string;
  readonly administrativeArea?: string;
  readonly locality?: string;
  readonly propertyType?: readonly PropertyType[];
  readonly minPrice?: number;
  readonly maxPrice?: number;
  readonly currency?: string;
  readonly minBedrooms?: number;
  readonly minBathrooms?: number;
  readonly minFloorAreaSqm?: number;
  readonly maxFloorAreaSqm?: number;
  readonly minParcelSqm?: number;
  readonly maxParcelSqm?: number;
  readonly tenure?: readonly LandTenure[];
  readonly guests?: number;
  readonly arrival?: string;
  readonly departure?: string;
  readonly near?: string;
  readonly radiusKm?: number;
  readonly bbox?: string;
  readonly sort?: SearchSort;
}

export interface Range {
  readonly min: number | null;
  readonly max: number | null;
}

export interface SearchCriteria {
  readonly intent: ListingIntent;
  readonly text: string | null;
  readonly country: string | null;
  readonly administrativeArea: string | null;
  readonly locality: string | null;
  readonly propertyTypes: readonly PropertyType[];
  readonly currency: string | null;
  readonly price: Range | null;
  readonly minBedrooms: number | null;
  readonly minBathrooms: number | null;
  readonly floorAreaSqm: Range | null;
  readonly parcelSqm: Range | null;
  readonly tenures: readonly LandTenure[];
  readonly guests: number | null;
  readonly stay: { readonly arrival: string; readonly departure: string } | null;
  readonly near: GeoPoint | null;
  readonly radiusMetres: number | null;
  readonly box: GeoBox | null;
  readonly sort: SearchSort;
}

/** The longest stay a search may ask about. */
export const MAX_STAY_NIGHTS = 90;

const COORDINATE = /^-?\d{1,3}(?:\.\d{1,8})?$/;

function coordinates(value: string, count: number): number[] | null {
  const parts = value.split(',');
  if (parts.length !== count || !parts.every((part) => COORDINATE.test(part.trim()))) {
    return null;
  }
  return parts.map((part) => Number(part.trim()));
}

const validLatitude = (value: number): boolean => value >= -90 && value <= 90;
const validLongitude = (value: number): boolean => value >= -180 && value <= 180;

function calendarDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value ? null : at;
}

function range(min: number | undefined, max: number | undefined): Range | null {
  return min === undefined && max === undefined ? null : { min: min ?? null, max: max ?? null };
}

export function criteriaFrom(input: RawSearchInput): SearchCriteria {
  const problems: ApiErrorDetail[] = [];
  const refuse = (field: string, rule: string, message: string): void => {
    problems.push({ field, rule, message });
  };

  const shortStay = input.intent === ListingIntent.ShortStay;
  const priced = input.minPrice !== undefined || input.maxPrice !== undefined;
  const priceSort =
    input.sort === SearchSort.PriceAscending || input.sort === SearchSort.PriceDescending;
  if ((priced || priceSort) && input.currency === undefined) {
    refuse(
      'currency',
      'required',
      'a price filter or price order needs currency: prices in different currencies are not compared',
    );
  }
  const ordered = (field: string, min?: number, max?: number): void => {
    if (min !== undefined && max !== undefined && min > max) {
      refuse(field, 'range', `${field}: the minimum is above the maximum`);
    }
  };
  ordered('minPrice', input.minPrice, input.maxPrice);
  ordered('minFloorAreaSqm', input.minFloorAreaSqm, input.maxFloorAreaSqm);
  ordered('minParcelSqm', input.minParcelSqm, input.maxParcelSqm);

  for (const field of ['guests', 'arrival', 'departure'] as const) {
    if (input[field] !== undefined && !shortStay) {
      refuse(field, 'short_stay_only', `${field} applies to short_stay searches only`);
    }
  }
  let stay: SearchCriteria['stay'] = null;
  if ((input.arrival === undefined) !== (input.departure === undefined)) {
    refuse('departure', 'together', 'arrival and departure are given together or not at all');
  } else if (input.arrival !== undefined && input.departure !== undefined) {
    const arrival = calendarDate(input.arrival);
    const departure = calendarDate(input.departure);
    if (arrival === null) {
      refuse('arrival', 'date', 'arrival must be a calendar date, YYYY-MM-DD');
    }
    if (departure === null) {
      refuse('departure', 'date', 'departure must be a calendar date, YYYY-MM-DD');
    }
    if (arrival !== null && departure !== null) {
      const nights = (departure - arrival) / 86_400_000;
      if (nights < 1) {
        refuse('departure', 'after_arrival', 'departure must be after arrival');
      } else if (nights > MAX_STAY_NIGHTS) {
        refuse(
          'departure',
          'max_nights',
          `a stay searched for is at most ${MAX_STAY_NIGHTS} nights`,
        );
      } else {
        stay = { arrival: input.arrival, departure: input.departure };
      }
    }
  }

  let near: GeoPoint | null = null;
  if (input.near !== undefined) {
    const parts = coordinates(input.near, 2);
    if (!parts || !validLatitude(parts[0]!) || !validLongitude(parts[1]!)) {
      refuse('near', 'coordinates', 'near must be latitude,longitude in decimal degrees');
    } else {
      near = { latitude: parts[0]!, longitude: parts[1]! };
    }
  }
  if (input.radiusKm !== undefined && input.near === undefined) {
    refuse('radiusKm', 'needs_near', 'radiusKm needs near');
  }
  if (input.radiusKm !== undefined && input.radiusKm > SEARCH_MAX_RADIUS_KM) {
    refuse('radiusKm', 'max', `radiusKm is at most ${SEARCH_MAX_RADIUS_KM}`);
  }
  if (input.sort === SearchSort.Distance && input.near === undefined) {
    refuse('sort', 'needs_near', 'sort=distance needs near');
  }

  let box: GeoBox | null = null;
  if (input.bbox !== undefined) {
    const parts = coordinates(input.bbox, 4);
    if (!parts) {
      refuse(
        'bbox',
        'coordinates',
        'bbox must be minLatitude,minLongitude,maxLatitude,maxLongitude',
      );
    } else {
      const [minLatitude, minLongitude, maxLatitude, maxLongitude] = parts as [
        number,
        number,
        number,
        number,
      ];
      if (
        ![minLatitude, maxLatitude].every(validLatitude) ||
        ![minLongitude, maxLongitude].every(validLongitude)
      ) {
        refuse('bbox', 'coordinates', 'bbox corners must be valid latitudes and longitudes');
      } else if (minLatitude >= maxLatitude || minLongitude >= maxLongitude) {
        refuse(
          'bbox',
          'order',
          'bbox minimums must be below its maximums; a box across the antimeridian is not supported',
        );
      } else {
        box = { minLatitude, minLongitude, maxLatitude, maxLongitude };
      }
    }
  }

  if (problems.length > 0) {
    throw validationFailed(problems);
  }

  return {
    intent: input.intent,
    text: input.q?.trim() ? input.q.trim() : null,
    country: input.country ?? null,
    administrativeArea: input.administrativeArea?.trim() || null,
    locality: input.locality?.trim() || null,
    propertyTypes: [...new Set(input.propertyType ?? [])].sort(),
    currency: input.currency ?? null,
    price: range(input.minPrice, input.maxPrice),
    minBedrooms: input.minBedrooms ?? null,
    minBathrooms: input.minBathrooms ?? null,
    floorAreaSqm: range(input.minFloorAreaSqm, input.maxFloorAreaSqm),
    parcelSqm: range(input.minParcelSqm, input.maxParcelSqm),
    tenures: [...new Set(input.tenure ?? [])].sort(),
    guests: input.guests ?? null,
    stay,
    near,
    radiusMetres: input.radiusKm !== undefined ? input.radiusKm * 1000 : null,
    box,
    sort: input.sort ?? SearchSort.Relevance,
  };
}
