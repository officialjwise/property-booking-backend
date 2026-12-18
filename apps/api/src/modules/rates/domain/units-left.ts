import { UNITS_LEFT_SHOWN_MAX } from '@officialjwise/property-booking-contracts';

/**
 * How many are left, as the public is told. Only of a pool, because a
 * single unit is always the last one; and only when few are, so nobody can
 * read a host's occupancy off the number. Null does not say which.
 */
export function unitsLeftShown(capacity: number, available: number): number | null {
  return capacity > 1 && available > 0 && available <= UNITS_LEFT_SHOWN_MAX ? available : null;
}
