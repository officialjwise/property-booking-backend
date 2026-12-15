import {
  DUNNING_SCHEDULE,
  SUBSCRIPTION_DUNNING_DAYS,
  type DunningStep,
} from '@officialjwise/property-booking-contracts';
import { DateTime } from 'luxon';
import { oneMonthAfter } from './fee-rules';

/**
 * Subscriptions (ADS-023 to ADS-026). A subscription's months are UTC
 * calendar months, each starting where the last ended, one month on by the
 * calendar as a listing's fee periods are (FEE-005): 31 January runs to 28
 * February. An organization has no one time zone, so UTC is the calendar.
 */
export type UtcDate = string;

export function utcDateOf(at: Date): UtcDate {
  return DateTime.fromJSDate(at, { zone: 'utc' }).toISODate()!;
}

export function addDays(date: UtcDate, days: number): UtcDate {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ days }).toISODate()!;
}

export function startOfUtcDate(date: UtcDate): Date {
  return DateTime.fromISO(date, { zone: 'utc' }).startOf('day').toJSDate();
}

/** The month that starts on `start`: end exclusive. */
export function monthFrom(start: UtcDate): { readonly start: UtcDate; readonly end: UtcDate } {
  return { start, end: oneMonthAfter(start) };
}

/**
 * The next month is invoiced this many days before it begins, so it can be
 * paid with no gap. It is due on its first day.
 */
export const SUBSCRIPTION_INVOICE_LEAD_DAYS = 7;

/** Whether the next month is invoiced now: its first day is close enough. */
export function nextMonthInvoicedBy(coveredUntil: UtcDate, today: UtcDate): boolean {
  return addDays(coveredUntil, -SUBSCRIPTION_INVOICE_LEAD_DAYS) <= today;
}

/**
 * ADS-024: the steps of the dunning sequence due by `today`, for a month
 * unpaid from `startedOn` (day 0), in order.
 */
export function dunningStepsDue(startedOn: UtcDate, today: UtcDate): DunningStep[] {
  return (Object.entries(DUNNING_SCHEDULE) as Array<[DunningStep, number]>)
    .filter(([, day]) => addDays(startedOn, day) <= today)
    .sort(([, a], [, b]) => a - b)
    .map(([step]) => step);
}

/** ADS-024: the day the sequence completes, and the entitlements end at its start. */
export function lapsesOn(startedOn: UtcDate): UtcDate {
  return addDays(startedOn, SUBSCRIPTION_DUNNING_DAYS);
}

/** A version on offer at `at`: published, available, and not ended (ADS-026). */
export function onOffer(version: { availableFrom: Date; endsAt: Date | null }, at: Date): boolean {
  return version.availableFrom <= at && (version.endsAt === null || version.endsAt > at);
}

/**
 * ADS-026: the version a month starting `start` is billed at. The chosen
 * version, unless it is a promotion that has ended by the month's first
 * instant: then the plan's newest standard version available by then, or,
 * if none is yet, its first. The database lets no promotion be published
 * before a standard version of its plan, so there is always one, and a
 * promotion ends with nobody acting.
 */
export function versionForMonth<V extends { availableFrom: Date; endsAt: Date | null }>(
  chosen: V,
  planVersions: readonly V[],
  start: UtcDate,
): V {
  const begins = startOfUtcDate(start);
  if (chosen.endsAt === null || chosen.endsAt > begins) {
    return chosen;
  }
  const standard = [...planVersions]
    .filter((version) => version.endsAt === null)
    .sort((a, b) => a.availableFrom.getTime() - b.availableFrom.getTime());
  const available = standard.filter((version) => version.availableFrom <= begins);
  const successor = available[available.length - 1] ?? standard[0];
  if (!successor) {
    throw new Error('A promotion has no standard version of its plan to end into.');
  }
  return successor;
}
