/**
 * Branded primitives.
 *
 * A `string` that holds a UUID and a `string` that holds a currency code are not
 * interchangeable, and the compiler should say so. These brands cost nothing at
 * runtime and catch the argument-order mistakes that are otherwise found in
 * production.
 */

declare const brand: unique symbol;

export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** A version 4 or version 7 UUID. */
export type Uuid = Brand<string, 'Uuid'>;

/** A local calendar date, `YYYY-MM-DD`. Never an instant. */
export type IsoDate = Brand<string, 'IsoDate'>;

/** An instant in UTC, RFC 3339, for example `2026-12-02T08:41:00.000Z`. */
export type IsoDateTime = Brand<string, 'IsoDateTime'>;

/** An ISO 4217 alphabetic currency code, for example `GHS`. */
export type CurrencyCode = Brand<string, 'CurrencyCode'>;

/** An IANA time zone identifier, for example `Africa/Accra`. */
export type TimeZoneId = Brand<string, 'TimeZoneId'>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

export function isUuid(value: string): value is Uuid {
  return UUID_PATTERN.test(value);
}

export function isIsoDate(value: string): value is IsoDate {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  // Rejects 2026-02-31 and friends, which the pattern alone accepts.
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isCurrencyCode(value: string): value is CurrencyCode {
  return CURRENCY_PATTERN.test(value);
}

/**
 * Asserting constructors. Use these at a trust boundary, where a plain string
 * arrives from outside and has to become a typed value.
 */
export function asUuid(value: string): Uuid {
  if (!isUuid(value)) {
    throw new TypeError(`Not a UUID: ${value}`);
  }
  return value;
}

export function asIsoDate(value: string): IsoDate {
  if (!isIsoDate(value)) {
    throw new TypeError(`Not a calendar date (YYYY-MM-DD): ${value}`);
  }
  return value;
}

export function asCurrencyCode(value: string): CurrencyCode {
  const upper = value.toUpperCase();
  if (!isCurrencyCode(upper)) {
    throw new TypeError(`Not an ISO 4217 currency code: ${value}`);
  }
  return upper;
}

export function asTimeZoneId(value: string): TimeZoneId {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    throw new TypeError(`Not an IANA time zone: ${value}`);
  }
  return value as TimeZoneId;
}

export function asIsoDateTime(value: string | Date): IsoDateTime {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`Not a valid instant: ${String(value)}`);
  }
  return date.toISOString() as IsoDateTime;
}
