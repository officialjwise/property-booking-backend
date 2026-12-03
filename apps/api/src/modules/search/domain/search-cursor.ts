import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { invalidCursor } from '@/common/pagination/cursor';
import type { SearchCriteria } from './search-criteria';

/**
 * A search cursor: where the last page ended, in the order the query asked
 * for, how deep that is, and which query it belongs to, signed. A cursor
 * from one search is refused by another, because the same position means
 * something else in a different order or a different set; and its depth
 * cannot be wound back to walk past the cap (SEA-019, SEA-029), because the
 * signature covers it. Opaque to clients.
 */
export interface DecodedSearchCursor {
  readonly values: readonly string[];
  readonly id: string;
  /** Organic results already served before this position. */
  readonly depth: number;
}

const MAC_CHARS = 22;

/** The cursor-signing key, derived for this purpose alone. */
export function cursorKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'pmtp/search-cursor/v1', 'search-cursor', 32));
}

const sign = (key: Buffer, body: string): string =>
  createHmac('sha256', key).update(body).digest().subarray(0, 16).toString('base64url');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The SQL type each key is compared as, and what its text must look like. */
export type KeyCast = 'real' | 'float8' | 'integer' | 'bigint' | 'timestamptz';

const NUMBER = /^-?\d+(?:\.\d+)?(?:e[-+]?\d{1,3})?$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?([+-])(\d{2})(?::(\d{2}))?$/;

/**
 * Whether `text` is a value Postgres will cast to `cast` without error, so
 * a forged cursor is a `422`, never a failed query.
 */
export function isKeyText(text: string, cast: KeyCast): boolean {
  switch (cast) {
    case 'real':
    case 'float8': {
      const value = Number(text);
      const limit = cast === 'real' ? 3e38 : 1e308;
      return NUMBER.test(text) && Number.isFinite(value) && Math.abs(value) < limit;
    }
    case 'integer':
      return /^-?\d{1,9}$/.test(text);
    case 'bigint':
      return /^-?\d{1,18}$/.test(text);
    case 'timestamptz': {
      const match = TIMESTAMP.exec(text);
      if (!match) {
        return false;
      }
      const [
        year = 0,
        month = 0,
        day = 0,
        hour = 0,
        minute = 0,
        second = 0,
        ,
        offsetHours = 0,
        offsetMinutes = 0,
      ] = match.slice(1).map(Number);
      const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
      return (
        at.getUTCFullYear() === year &&
        at.getUTCMonth() === month - 1 &&
        at.getUTCDate() === day &&
        at.getUTCHours() === hour &&
        at.getUTCMinutes() === minute &&
        at.getUTCSeconds() === second &&
        offsetHours <= 15 &&
        (Number.isNaN(offsetMinutes) || offsetMinutes < 60)
      );
    }
  }
}

/** Which query a cursor belongs to: every criterion, order included. */
export function fingerprint(criteria: SearchCriteria): string {
  return createHash('sha256').update(JSON.stringify(criteria)).digest('base64url').slice(0, 16);
}

export function encodeSearchCursor(
  key: Buffer,
  criteria: SearchCriteria,
  position: DecodedSearchCursor,
): string {
  const body = Buffer.from(
    JSON.stringify({
      f: fingerprint(criteria),
      v: position.values,
      i: position.id,
      n: position.depth,
    }),
  ).toString('base64url');
  return `${body}${sign(key, body)}`;
}

/** Throws `VALIDATION_FAILED` for a cursor this query did not issue. */
export function decodeSearchCursor(
  key: Buffer,
  cursor: string,
  criteria: SearchCriteria,
  casts: readonly KeyCast[],
): DecodedSearchCursor {
  const body = cursor.slice(0, -MAC_CHARS);
  const mac = Buffer.from(cursor.slice(-MAC_CHARS));
  const expected = Buffer.from(sign(key, body));
  if (
    cursor.length <= MAC_CHARS ||
    mac.length !== expected.length ||
    !timingSafeEqual(mac, expected)
  ) {
    throw invalidCursor();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw invalidCursor();
  }
  const { f, v, i, n } = parsed as Record<string, unknown>;
  if (
    f !== fingerprint(criteria) ||
    typeof n !== 'number' ||
    !Number.isInteger(n) ||
    n < 0 ||
    typeof i !== 'string' ||
    !UUID.test(i) ||
    !Array.isArray(v) ||
    v.length !== casts.length ||
    !v.every(
      (value, index): value is string =>
        typeof value === 'string' && value.length <= 64 && isKeyText(value, casts[index]!),
    )
  ) {
    throw invalidCursor();
  }
  return { values: v, id: i, depth: n };
}
