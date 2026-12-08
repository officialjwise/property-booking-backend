/**
 * Converting an amount between currencies at a stated rate (PAY-029).
 *
 * The rate is a decimal string, read exactly: `"0.083512"` is 83512 over a
 * million, never the float nearest it. The converted amount is rounded once,
 * half to even, so repeated conversions do not drift one way.
 */

const RATE = /^(\d{1,12})(?:\.(\d{1,12}))?$/;

export interface ExactRate {
  readonly numerator: bigint;
  readonly denominator: bigint;
  /** As given, for the record: the rate is stored as the decimal the caller stated. */
  readonly text: string;
}

/** A positive decimal with at most 12 digits either side of the point, or null. */
export function parseRate(text: string): ExactRate | null {
  const match = RATE.exec(text);
  if (!match) {
    return null;
  }
  const whole = match[1]!;
  const fraction = match[2] ?? '';
  const numerator = BigInt(`${whole}${fraction}`);
  if (numerator === 0n) {
    return null;
  }
  return { numerator, denominator: 10n ** BigInt(fraction.length), text };
}

/** `numerator / denominator`, rounded to the nearest integer, a half to the even one. */
export function divideHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('A divisor is positive');
  }
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const quotient = magnitude / denominator;
  const remainder = magnitude % denominator;
  const twice = remainder * 2n;
  let rounded = quotient;
  if (twice > denominator || (twice === denominator && quotient % 2n === 1n)) {
    rounded += 1n;
  }
  return negative ? -rounded : rounded;
}

/**
 * `amountMinor` of a currency with `fromExponent` decimal places, in a
 * currency with `toExponent`, at `rate` units of the second per unit of the
 * first.
 */
export function convertMinor(
  amountMinor: number,
  rate: ExactRate,
  fromExponent: number,
  toExponent: number,
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new TypeError(`An amount is a safe integer, received ${amountMinor}`);
  }
  const numerator = BigInt(amountMinor) * rate.numerator * 10n ** BigInt(toExponent);
  const denominator = rate.denominator * 10n ** BigInt(fromExponent);
  const converted = divideHalfEven(numerator, denominator);
  if (converted > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('The converted amount is beyond a safe integer');
  }
  return Number(converted);
}
