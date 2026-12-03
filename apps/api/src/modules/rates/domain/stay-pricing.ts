import { DateTime } from 'luxon';

/** A calendar date on the property's clock, `YYYY-MM-DD`. Never an instant. */
export type LocalDate = string;

export type OverrideKind = 'date' | 'weekday' | 'season';
export type OccupancyBasisValue = 'per_unit' | 'per_guest';
export type ChargeBasisValue =
  'per_stay' | 'per_night' | 'per_guest_per_night' | 'percentage_of_accommodation';
export type TaxModeValue = 'inclusive' | 'additive';
export type TaxBaseValue = 'accommodation' | 'accommodation_and_charges';

/**
 * RATE-005: the order in which a night's amount is decided, most specific
 * first. A specific date beats a weekday rule, which beats a season, which
 * beats the plan's base amount. Between two overrides of the same kind the
 * one covering fewer days wins; between two of the same kind and span, the
 * one added later. Nothing is left to the order rows come back in.
 */
export const OVERRIDE_PRECEDENCE: readonly OverrideKind[] = ['date', 'weekday', 'season'];

export interface NightlyOverride {
  readonly id: string;
  readonly kind: OverrideKind;
  /** First night it covers. */
  readonly startsOn: LocalDate;
  /** The night after the last it covers. */
  readonly endsBefore: LocalDate;
  /** ISO weekdays, 1 Monday to 7 Sunday: `weekday` overrides only. */
  readonly weekdays: readonly number[] | null;
  readonly amountMinor: number;
  /** Its place in the order the plan's overrides were added. */
  readonly position: number;
}

export interface ChargeRule {
  readonly code: string;
  readonly label: string;
  readonly basis: ChargeBasisValue;
  /** Minor units: every basis but a percentage. */
  readonly amountMinor: number | null;
  /** Hundredths of a percent: `percentage_of_accommodation` only. */
  readonly basisPoints: number | null;
}

export interface PlanForPricing {
  readonly id: string;
  readonly version: number;
  readonly currency: string;
  readonly baseAmountMinor: number;
  readonly occupancyBasis: OccupancyBasisValue;
  readonly overrides: readonly NightlyOverride[];
  readonly charges: readonly ChargeRule[];
}

export interface TaxRuleForPricing {
  readonly id: string;
  readonly name: string;
  readonly basisPoints: number;
  readonly mode: TaxModeValue;
  readonly base: TaxBaseValue;
}

export interface NightResolution {
  readonly date: LocalDate;
  readonly amountMinor: number;
  readonly source: 'base' | OverrideKind;
  readonly overrideId: string | null;
  /** Every override the plan has, and whether it covered this night: the explanation (RATE-006). */
  readonly considered: ReadonlyArray<{
    readonly id: string;
    readonly kind: OverrideKind;
    readonly covers: boolean;
    readonly chosen: boolean;
  }>;
}

export interface PricedLine {
  readonly kind: 'accommodation' | 'charge' | 'tax';
  readonly code: string;
  readonly label: string;
  readonly amountMinor: number;
}

export interface PricedStay {
  readonly nights: ReadonlyArray<{
    readonly date: LocalDate;
    readonly amountMinor: number;
    readonly source: 'base' | OverrideKind;
  }>;
  /** Added together, these are the total. */
  readonly lines: readonly PricedLine[];
  /** Tax already inside an amount above, shown and never added again. */
  readonly includedTaxes: readonly PricedLine[];
  readonly totalMinor: number;
}

/** The rule this file applies wherever an amount is not a whole number of minor units (RATE-013). */
export const ROUNDING_RULE =
  'Amounts are integers in minor units. Rounding happens only where a percentage is taken of an amount, ' +
  'once per line, to the nearest minor unit with halves to even. Totals are sums of lines and are never rounded.';

export function nightsOf(arrival: LocalDate, departure: LocalDate): LocalDate[] {
  const nights: LocalDate[] = [];
  let night = DateTime.fromISO(arrival, { zone: 'utc' });
  const end = DateTime.fromISO(departure, { zone: 'utc' });
  while (night < end) {
    nights.push(night.toISODate()!);
    night = night.plus({ days: 1 });
  }
  return nights;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ days }).toISODate()!;
}

export function daysBetween(from: LocalDate, to: LocalDate): number {
  return Math.round(
    DateTime.fromISO(to, { zone: 'utc' }).diff(DateTime.fromISO(from, { zone: 'utc' }), 'days')
      .days,
  );
}

/** The calendar date it is now on a property's clock. */
export function localDateAt(instant: Date, timeZone: string): LocalDate {
  return DateTime.fromJSDate(instant, { zone: timeZone }).toISODate()!;
}

function covers(override: NightlyOverride, date: LocalDate): boolean {
  if (date < override.startsOn || date >= override.endsBefore) {
    return false;
  }
  if (override.kind !== 'weekday') {
    return true;
  }
  const weekday = DateTime.fromISO(date, { zone: 'utc' }).weekday;
  return (override.weekdays ?? []).includes(weekday);
}

function byPrecedence(a: NightlyOverride, b: NightlyOverride): number {
  const kind = OVERRIDE_PRECEDENCE.indexOf(a.kind) - OVERRIDE_PRECEDENCE.indexOf(b.kind);
  if (kind !== 0) {
    return kind;
  }
  const span = daysBetween(a.startsOn, a.endsBefore) - daysBetween(b.startsOn, b.endsBefore);
  if (span !== 0) {
    return span;
  }
  return b.position - a.position;
}

/** RATE-004, RATE-005: one night's amount, and why. */
export function resolveNight(plan: PlanForPricing, date: LocalDate): NightResolution {
  const covering = plan.overrides.filter((override) => covers(override, date));
  const winner = [...covering].sort(byPrecedence)[0] ?? null;
  return {
    date,
    amountMinor: winner ? winner.amountMinor : plan.baseAmountMinor,
    source: winner ? winner.kind : 'base',
    overrideId: winner ? winner.id : null,
    considered: plan.overrides.map((override) => ({
      id: override.id,
      kind: override.kind,
      covers: covering.includes(override),
      chosen: override === winner,
    })),
  };
}

/** Halves to even, in integers: the only rounding there is. */
function divideHalfEven(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const twice = 2n * (numerator % denominator);
  if (twice < denominator) {
    return quotient;
  }
  if (twice > denominator) {
    return quotient + 1n;
  }
  return quotient % 2n === 0n ? quotient : quotient + 1n;
}

/** A percentage, in hundredths of a percent, of an amount. */
export function percentageOf(amountMinor: number, basisPoints: number): number {
  return Number(divideHalfEven(BigInt(amountMinor) * BigInt(basisPoints), 10_000n));
}

/** The tax inside a tax-inclusive amount: amount × r / (1 + r). */
export function includedPortion(amountMinor: number, basisPoints: number): number {
  return Number(
    divideHalfEven(BigInt(amountMinor) * BigInt(basisPoints), BigInt(10_000 + basisPoints)),
  );
}

function chargeAmount(
  charge: ChargeRule,
  accommodationMinor: number,
  nights: number,
  guests: number,
): number {
  switch (charge.basis) {
    case 'per_stay':
      return charge.amountMinor!;
    case 'per_night':
      return charge.amountMinor! * nights;
    case 'per_guest_per_night':
      return charge.amountMinor! * nights * guests;
    case 'percentage_of_accommodation':
      return percentageOf(accommodationMinor, charge.basisPoints!);
  }
}

/**
 * RATE-009 to RATE-013: the price of a stay, every line of it, computed on
 * the server from the plan and the jurisdiction's taxes. The lines add up
 * to the total exactly: nothing is rounded after a line is made.
 */
export function priceStay(
  plan: PlanForPricing,
  stay: { readonly arrival: LocalDate; readonly departure: LocalDate; readonly guests: number },
  taxes: readonly TaxRuleForPricing[],
): PricedStay {
  const perGuest = plan.occupancyBasis === 'per_guest' ? stay.guests : 1;
  const nights = nightsOf(stay.arrival, stay.departure).map((date) => {
    const resolved = resolveNight(plan, date);
    return { date, amountMinor: resolved.amountMinor * perGuest, source: resolved.source };
  });
  const accommodationMinor = nights.reduce((sum, night) => sum + night.amountMinor, 0);
  const charges: PricedLine[] = plan.charges.map((charge) => ({
    kind: 'charge',
    code: charge.code,
    label: charge.label,
    amountMinor: chargeAmount(charge, accommodationMinor, nights.length, stay.guests),
  }));
  const chargesMinor = charges.reduce((sum, line) => sum + line.amountMinor, 0);
  const additive: PricedLine[] = [];
  const included: PricedLine[] = [];
  for (const tax of taxes) {
    const base =
      tax.base === 'accommodation' ? accommodationMinor : accommodationMinor + chargesMinor;
    if (tax.mode === 'additive') {
      additive.push({
        kind: 'tax',
        code: `tax:${tax.id}`,
        label: tax.name,
        amountMinor: percentageOf(base, tax.basisPoints),
      });
    } else {
      included.push({
        kind: 'tax',
        code: `tax:${tax.id}`,
        label: `${tax.name} (included)`,
        amountMinor: includedPortion(base, tax.basisPoints),
      });
    }
  }
  const lines: PricedLine[] = [
    {
      kind: 'accommodation',
      code: 'accommodation',
      label: `${nights.length} night${nights.length === 1 ? '' : 's'}`,
      amountMinor: accommodationMinor,
    },
    ...charges,
    ...additive,
  ];
  return {
    nights,
    lines,
    includedTaxes: included,
    totalMinor: lines.reduce((sum, line) => sum + line.amountMinor, 0),
  };
}
