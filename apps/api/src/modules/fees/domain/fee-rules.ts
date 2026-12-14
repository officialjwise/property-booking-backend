import {
  FeeTaxTreatment,
  ListingFeeStanding,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { DateTime } from 'luxon';

/** A calendar date, `YYYY-MM-DD`, in a property's own time zone. */
export type LocalDate = string;

/** What the rules need of a schedule entry. */
export interface ScheduledFee {
  readonly id: string;
  readonly intent: ListingIntent;
  readonly currency: string;
  readonly effectiveFrom: Date;
}

/**
 * FEE-004, INV-B11: the fee an invoice issued at `at` carries. The entry with
 * the latest `effectiveFrom` at or before `at`, for the intent; none when
 * nothing has taken effect yet. The currency is the entry's own, the
 * platform's billing currency, never the listing's (FEE-018). The database
 * checks the same rule on every invoice it stores
 * (`listing_fee_invoices_fee_in_force`).
 */
export function feeInForce<T extends ScheduledFee>(
  fees: readonly T[],
  intent: ListingIntent,
  at: Date,
): T | null {
  let found: T | null = null;
  for (const fee of fees) {
    if (fee.intent !== intent) continue;
    if (fee.effectiveFrom.getTime() > at.getTime()) continue;
    if (!found || fee.effectiveFrom.getTime() > found.effectiveFrom.getTime()) found = fee;
  }
  return found;
}

/** Whether an entry is the one in force at `at`, is still to come, or has been replaced. */
export function standingOf<T extends ScheduledFee>(
  fee: T,
  fees: readonly T[],
  at: Date,
): ListingFeeStanding {
  if (fee.effectiveFrom.getTime() > at.getTime()) return ListingFeeStanding.Scheduled;
  return feeInForce(fees, fee.intent, at)?.id === fee.id
    ? ListingFeeStanding.InForce
    : ListingFeeStanding.Superseded;
}

/** The calendar date it is at `at` where the property stands. Never the server's zone. */
export function localDateIn(at: Date, timeZone: string): LocalDate {
  const date = DateTime.fromJSDate(at, { zone: timeZone }).toISODate();
  if (!date) throw new Error(`Not a usable time zone: ${timeZone}`);
  return date;
}

/**
 * One month on, by the calendar: the 14th to the 14th. A start on a day the
 * next month lacks ends on that month's last day, so 31 January runs to 28
 * (or 29) February, and the following period starts there.
 */
export function oneMonthAfter(date: LocalDate): LocalDate {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ months: 1 }).toISODate()!;
}

export interface FeePeriod {
  readonly start: LocalDate;
  /** Exclusive. */
  readonly end: LocalDate;
}

/**
 * The period a listing's next invoice is for (ADR-0010; settled 2026-12-14,
 * FEE-021): the earliest dates, from today in the property's calendar, that
 * no paid period still covers. `covered` is what each period still covers,
 * after any chargeback (FEE-019).
 *
 * - It starts where the cover running through today ends, so renewal
 *   follows straight on and leaves no gap (FEE-012); with nothing covering
 *   today, it starts today.
 * - It runs one calendar month, or up to the start of the next paid period
 *   if that comes sooner, so it never overlaps a period already held.
 *
 * A period cut short by the next one is still charged the whole monthly
 * fee. That is the product owner's rule, not a defect: there is no
 * pro-rating. Pro-rating would be a new stored field, never a rereading of
 * an issued invoice.
 */
export function nextPeriod(today: LocalDate, covered: readonly FeePeriod[]): FeePeriod {
  const start = paidUntil(today, covered) ?? today;
  const monthOn = oneMonthAfter(start);
  let end = monthOn;
  for (const range of covered) {
    if (range.start > start && range.start < end) end = range.start;
  }
  return { start, end };
}

/**
 * Renewal is for the next period only: a listing covered without a break
 * for more than a month ahead is not invoiced again until less than a
 * month remains. A gap within the month is invoiced at once (FEE-021).
 */
export function paidTooFarAhead(today: LocalDate, covered: readonly FeePeriod[]): boolean {
  const until = paidUntil(today, covered);
  return until !== null && until > oneMonthAfter(today);
}

/**
 * FEE-020: the first date no paid period covers, walking on from today
 * through periods that follow one another without a gap. Null when nothing
 * covers today. Each range is what a period still covers, after any
 * chargeback (FEE-019); an empty one covers nothing.
 */
export function paidUntil(today: LocalDate, covered: readonly FeePeriod[]): LocalDate | null {
  let day = today;
  let found = false;
  for (;;) {
    const next = covered.find((range) => range.start <= day && day < range.end);
    if (!next) return found ? day : null;
    found = true;
    day = next.end;
  }
}

/** The first date after a response window, for a fee that began at `firstFeeAt` (ADR-0010). */
export function responseWindowEndsOn(firstFeeAt: Date, timeZone: string): LocalDate {
  return oneMonthAfter(localDateIn(firstFeeAt, timeZone));
}

/** The instant a local date begins where the property stands. */
export function startOfLocalDate(date: LocalDate, timeZone: string): Date {
  return DateTime.fromISO(date, { zone: timeZone }).startOf('day').toJSDate();
}

export interface InvoiceFigures {
  readonly feeMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
}

/**
 * FEE-014: the fee and its tax as separate figures, and their sum. Under
 * `none` the tax is a stated zero. A treatment that charges tax would be a
 * new case here and a new value in the database's check, never a change to
 * how an issued invoice reads.
 */
export function invoiceFigures(feeMinor: number, treatment: FeeTaxTreatment): InvoiceFigures {
  switch (treatment) {
    case FeeTaxTreatment.None:
      return { feeMinor, taxMinor: 0, totalMinor: feeMinor };
  }
}

const INTENT_WORDS: Readonly<Record<ListingIntent, string>> = {
  sale: 'sale',
  long_term_rent: 'long-term rent',
  commercial_lease: 'commercial lease',
  short_stay: 'short stay',
};

export interface ReceiptLine {
  readonly description: string;
  readonly amountMinor: number;
}

/**
 * FEE-009, FEE-014: a receipt's lines, from an invoice's stored figures
 * alone. The fee, always; a tax line only when a tax was charged, which
 * under `none` it never is.
 */
export function receiptLines(invoice: {
  readonly intent: ListingIntent;
  readonly periodStart: LocalDate;
  readonly periodEnd: LocalDate;
  readonly feeMinor: number;
  readonly taxMinor: number;
}): ReceiptLine[] {
  const lastDay = DateTime.fromISO(invoice.periodEnd, { zone: 'utc' })
    .minus({ days: 1 })
    .toISODate()!;
  const lines: ReceiptLine[] = [
    {
      description: `Listing fee, ${INTENT_WORDS[invoice.intent]}, ${invoice.periodStart} to ${lastDay}`,
      amountMinor: invoice.feeMinor,
    },
  ];
  if (invoice.taxMinor > 0) {
    lines.push({ description: 'Tax', amountMinor: invoice.taxMinor });
  }
  return lines;
}
