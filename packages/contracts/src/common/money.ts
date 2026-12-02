import { asCurrencyCode, type CurrencyCode } from './branded';

/**
 * Money.
 *
 * Always an integer in the currency's minor unit, always carrying its currency.
 * Floating point money is prohibited across this codebase: `0.1 + 0.2` is the
 * reason, and a cent lost in rounding is a reconciliation break later.
 *
 * Currencies are not all two-decimal. JPY has no minor unit, KWD has three, so
 * the exponent comes from the table below rather than from an assumption.
 */
export interface Money {
  /** Integer amount in the currency's minor unit. 1050 GHS minor units is 10.50 GHS. */
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

/** Minor-unit exponents for currencies that are not the two-decimal default. */
const EXPONENT_OVERRIDES: Readonly<Record<string, number>> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

export function minorUnitExponent(currency: CurrencyCode): number {
  return EXPONENT_OVERRIDES[currency] ?? 2;
}

export function money(amountMinor: number, currency: string): Money {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new TypeError(`Money must be a safe integer in minor units, received ${amountMinor}`);
  }
  return { amountMinor, currency: asCurrencyCode(currency) };
}

export function zeroMoney(currency: string): Money {
  return money(0, currency);
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new TypeError(`Cannot combine ${a.currency} with ${b.currency}`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function sumMoney(amounts: readonly Money[], currency: string): Money {
  return amounts.reduce<Money>((total, next) => addMoney(total, next), zeroMoney(currency));
}

export function compareMoney(a: Money, b: Money): number {
  assertSameCurrency(a, b);
  return a.amountMinor - b.amountMinor;
}

export function isNegative(amount: Money): boolean {
  return amount.amountMinor < 0;
}

export type RoundingMode = 'half-up' | 'half-even' | 'down';

/**
 * Multiply money by a rate, for example a commission percentage.
 *
 * Rounding happens exactly once, here, and the mode is explicit. `half-even`
 * is the default because repeated `half-up` rounding biases a ledger upward.
 */
export function multiplyMoney(
  amount: Money,
  factor: number,
  mode: RoundingMode = 'half-even',
): Money {
  if (!Number.isFinite(factor)) {
    throw new TypeError(`Factor must be finite, received ${factor}`);
  }
  const exact = amount.amountMinor * factor;
  return money(roundToInteger(exact, mode), amount.currency);
}

function roundToInteger(value: number, mode: RoundingMode): number {
  if (mode === 'down') {
    return Math.trunc(value);
  }
  const floor = Math.floor(value);
  const remainder = value - floor;
  if (remainder !== 0.5) {
    return Math.round(value);
  }
  if (mode === 'half-up') {
    return floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Split an amount into `parts` shares that sum exactly back to the original.
 * The remainder is distributed one minor unit at a time, so nothing is lost.
 */
export function allocateMoney(amount: Money, parts: number): Money[] {
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new TypeError(`Parts must be a positive integer, received ${parts}`);
  }
  const base = Math.trunc(amount.amountMinor / parts);
  let remainder = amount.amountMinor - base * parts;
  const step = remainder >= 0 ? 1 : -1;

  const shares: Money[] = [];
  for (let index = 0; index < parts; index += 1) {
    const extra = remainder !== 0 ? step : 0;
    remainder -= extra;
    shares.push(money(base + extra, amount.currency));
  }
  return shares;
}

/** Display only. Never use the result for arithmetic or storage. */
export function formatMoney(amount: Money, locale = 'en-GB'): string {
  const exponent = minorUnitExponent(amount.currency);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: amount.currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amount.amountMinor / 10 ** exponent);
}
