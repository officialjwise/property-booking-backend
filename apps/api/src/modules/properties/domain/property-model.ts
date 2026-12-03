import {
  PropertyType,
  UnitType,
  type ApiErrorDetail,
  type Coordinates,
  type FloorArea,
  type LandDetailsInput,
  type StructuredAddressInput,
} from '@officialjwise/property-booking-contracts';

/**
 * The property model's rules, as pure functions. PROP-001 to PROP-008.
 *
 * The DTOs check shape, types and ranges at the edge; these check what a
 * decorator cannot see: precision, a real IANA zone, fields that belong only
 * to one type, and a market's own address format. Each problem is returned,
 * never only the first.
 */

/** Decimal places in a finite number as JavaScript writes it, exponent included. */
export function decimalPlaces(value: number): number {
  if (!Number.isFinite(value)) {
    return Number.POSITIVE_INFINITY;
  }
  const [mantissa = '', exponent] = String(value).toLowerCase().split('e');
  const fraction = mantissa.split('.')[1] ?? '';
  return Math.max(0, fraction.length - Number(exponent ?? 0));
}

/** Whether the runtime knows the zone. `Etc/GMT+3` and `Africa/Accra` both pass. */
export function isIanaTimeZone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ghana's digital address code: a two-letter district prefix, then two
 * groups of three or four digits, for example `GA-183-8164`. PROP-003.
 */
const NATIONAL_ADDRESS_FORMATS: Readonly<Record<string, RegExp>> = {
  GH: /^[A-Z]{2}-\d{3,4}-\d{3,4}$/,
};

/** Coordinates are stored as given: more than six decimal places is refused, not rounded. */
export const COORDINATE_DECIMALS = 6;
/** Areas are stored to the hundredth. */
export const AREA_DECIMALS = 2;

export function coordinateProblems(
  coordinates: Coordinates,
  field = 'coordinates',
): ApiErrorDetail[] {
  const problems: ApiErrorDetail[] = [];
  for (const axis of ['latitude', 'longitude'] as const) {
    if (decimalPlaces(coordinates[axis]) > COORDINATE_DECIMALS) {
      problems.push({
        field: `${field}.${axis}`,
        rule: 'precision',
        message: `${axis} has more than ${COORDINATE_DECIMALS} decimal places; it is stored exactly, never rounded`,
      });
    }
  }
  return problems;
}

export function addressProblems(
  address: StructuredAddressInput,
  field = 'address',
): ApiErrorDetail[] {
  const code = address.nationalAddressCode;
  const format = NATIONAL_ADDRESS_FORMATS[address.country];
  if (code && format && !format.test(code)) {
    return [
      {
        field: `${field}.nationalAddressCode`,
        rule: 'format',
        message: `not a valid national address code for ${address.country}`,
      },
    ];
  }
  return [];
}

export function landProblems(
  type: PropertyType,
  land: LandDetailsInput | undefined,
  field = 'land',
): ApiErrorDetail[] {
  if (land === undefined) {
    return [];
  }
  if (type !== PropertyType.Land) {
    return [{ field, rule: 'land_only', message: 'land details belong to land only' }];
  }
  const size = land.parcelSizeSqm;
  if (size !== undefined && size !== null && decimalPlaces(size) > AREA_DECIMALS) {
    return [
      {
        field: `${field}.parcelSizeSqm`,
        rule: 'precision',
        message: `more than ${AREA_DECIMALS} decimal places`,
      },
    ];
  }
  return [];
}

export function timeZoneProblems(timeZone: string, field = 'timeZone'): ApiErrorDetail[] {
  return isIanaTimeZone(timeZone)
    ? []
    : [{ field, rule: 'time_zone', message: 'not an IANA time zone, for example Africa/Accra' }];
}

export function floorAreaProblems(
  floorArea: FloorArea | null | undefined,
  field = 'floorArea',
): ApiErrorDetail[] {
  if (!floorArea || decimalPlaces(floorArea.value) <= AREA_DECIMALS) {
    return [];
  }
  return [
    {
      field: `${field}.value`,
      rule: 'precision',
      message: `more than ${AREA_DECIMALS} decimal places`,
    },
  ];
}

/** A number for a `numeric` column, written as JavaScript writes it: exact, never rounded. */
export function toNumeric(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** A `numeric` column back to a number. Exact for the scales stored here. */
export function fromNumeric(value: string | null): number | null {
  return value === null ? null : Number(value);
}

/**
 * The unit a single dwelling is made with (PROP-006): a property with
 * exactly one unit, so inventory has no special case. Its details can be
 * filled in afterwards.
 */
export const SINGLE_DWELLING_UNIT = {
  reference: 'Main',
  type: UnitType.House,
  capacity: 1,
} as const;
