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

/** A version's monthly price, as a rule compares it. */
export interface MonthlyPrice {
  readonly priceMinor: string | number | bigint;
  readonly currency: string;
}

function cheaper(a: MonthlyPrice, b: MonthlyPrice): boolean {
  return a.currency === b.currency && BigInt(a.priceMinor) < BigInt(b.priceMinor);
}

/**
 * ADR-0010, as the product owner settled it later still on 2026-12-15: **an
 * upgrade is carried by one invoice at its price before a downgrade takes
 * effect** (ADS-021, ADS-022, ADS-023, ADS-025). The first month a change of
 * plan applies to, when that is not the next month invoiced; null when it is.
 *
 * A subscription that stands at a version dearer per month than the one its
 * latest month, or its trial, was granted at was upgraded since, and no
 * invoice has charged the upgrade yet: an upgrade raises a month already
 * granted, and a paid invoice grants the next at its own version. The next
 * invoice is the first to charge the upgraded price, so a version cheaper
 * than the one the subscription stands at applies from the month after it.
 * Any other change applies from the next month, as before: one asked for
 * after the upgraded price was invoiced, one to a version as dear, and one
 * with no upgrade behind it.
 *
 * `nextMonth` is the month the next invoice is for, or the open invoice's.
 */
export function changeAppliesFrom(change: {
  readonly nextMonth: UtcDate;
  readonly standing: MonthlyPrice;
  readonly granted: MonthlyPrice | null;
  readonly target: MonthlyPrice;
}): UtcDate | null {
  const uncarried = change.granted !== null && cheaper(change.granted, change.standing);
  return uncarried && cheaper(change.target, change.standing)
    ? oneMonthAfter(change.nextMonth)
    : null;
}
