/**
 * Splitting an amount of money between parties without losing a minor unit.
 *
 * Every share is computed exactly, as a fraction, in integer arithmetic: no
 * floating point touches an amount (the platform's money rule). The shares
 * are rounded down, and the minor units that rounding left over go one each
 * to the shares whose dropped fractions were largest, so the parts always
 * add up to the whole and no part is more than one minor unit from its exact
 * share. This is the largest-remainder method; ties go to the earlier share,
 * so the same split always comes out the same way.
 */

function toBigInt(value: number | bigint, what: string): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${what} must be a safe integer, received ${value}`);
  }
  return BigInt(value);
}

function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`${value} is outside the range of a safe integer`);
  }
  return Number(value);
}

/**
 * Splits `amountMinor` into one part per weight, in proportion to the
 * weights. The parts sum to `amountMinor` exactly; a zero weight gets zero.
 * A negative amount is split as its magnitude, and every part negated.
 */
export function allocateByWeights(
  amountMinor: number | bigint,
  weights: readonly (number | bigint)[],
): number[] {
  const amount = toBigInt(amountMinor, 'The amount');
  const ws = weights.map((weight, index) => toBigInt(weight, `Weight ${index}`));
  if (ws.length === 0) {
    throw new TypeError('An amount is split into at least one part');
  }
  if (ws.some((weight) => weight < 0n)) {
    throw new RangeError('A weight is never negative');
  }
  const total = ws.reduce((sum, weight) => sum + weight, 0n);
  if (total === 0n) {
    if (amount === 0n) {
      return ws.map(() => 0);
    }
    throw new RangeError('A non-zero amount cannot be split by weights that are all zero');
  }
  if (amount < 0n) {
    return allocateByWeights(-amount, ws).map((part) => (part === 0 ? 0 : -part));
  }
  const exact = ws.map((weight) => amount * weight);
  const parts = exact.map((value) => value / total);
  let left = amount - parts.reduce((sum, part) => sum + part, 0n);
  // The leftover units go to the largest dropped fractions, earliest first.
  const order = exact
    .map((value, index) => ({ index, dropped: value % total }))
    .filter((entry) => ws[entry.index]! > 0n)
    .sort((a, b) => (a.dropped === b.dropped ? a.index - b.index : a.dropped > b.dropped ? -1 : 1));
  for (const { index } of order) {
    if (left === 0n) {
      break;
    }
    parts[index] = parts[index]! + 1n;
    left -= 1n;
  }
  return parts.map(toSafeNumber);
}

/** 10,000 basis points make the whole. */
export const BASIS_POINTS = 10_000;

/**
 * Splits `amountMinor` by rates in basis points: one part per rate, and the
 * rest of the amount last. `[1500, 250]` of 10001 is the platform's 15%, an
 * agency's 2.5% and what is left, together exactly 10001. The rates may not
 * add up to more than the whole.
 */
export function splitByBasisPoints(
  amountMinor: number | bigint,
  rates: readonly number[],
): number[] {
  for (const rate of rates) {
    if (!Number.isSafeInteger(rate) || rate < 0 || rate > BASIS_POINTS) {
      throw new RangeError(`A rate is 0 to ${BASIS_POINTS} basis points, received ${rate}`);
    }
  }
  const taken = rates.reduce((sum, rate) => sum + rate, 0);
  if (taken > BASIS_POINTS) {
    throw new RangeError(`Rates of ${taken} basis points take more than the whole amount`);
  }
  return allocateByWeights(amountMinor, [...rates, BASIS_POINTS - taken]);
}
