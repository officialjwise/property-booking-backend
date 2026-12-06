import { allocateByWeights, splitByBasisPoints } from './allocation';

/**
 * INV-B, the money rule: an amount split between parties loses no minor
 * unit, gains none, and never touches a float.
 */
describe('allocation (INV-B, PAY-038)', () => {
  it('splits an odd amount three ways and the parts sum exactly to the original', () => {
    // 15% to the platform, 2.5% to the agency, the rest to the host.
    const parts = splitByBasisPoints(100_01, [1500, 250]);
    expect(parts).toEqual([15_00, 2_50, 82_51]);
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(100_01);
  });

  it('keeps every three-way split whole, for every amount from 1 to 10,000 minor units', () => {
    for (let amount = 1; amount <= 10_000; amount += 1) {
      const parts = splitByBasisPoints(amount, [1500, 250]);
      expect(parts.reduce((sum, part) => sum + part, 0)).toBe(amount);
      expect(parts.every((part) => Number.isSafeInteger(part) && part >= 0)).toBe(true);
    }
  });

  it('gives each part within one minor unit of its exact share', () => {
    const amount = 999_999_99;
    const weights = [3, 3, 3];
    const parts = allocateByWeights(amount, weights);
    expect(parts).toEqual([333_333_33, 333_333_33, 333_333_33]);
    const odd = allocateByWeights(10, weights);
    expect(odd).toEqual([4, 3, 3]);
    expect(odd.reduce((sum, part) => sum + part, 0)).toBe(10);
  });

  it('gives the leftover units to the largest dropped fractions, earliest first on a tie', () => {
    // 7 by 1:1:1 is 2.33 each: one unit left, to the first.
    expect(allocateByWeights(7, [1, 1, 1])).toEqual([3, 2, 2]);
    // 10 by 1:2:2 is 2, 4, 4 exactly: nothing left to place.
    expect(allocateByWeights(10, [1, 2, 2])).toEqual([2, 4, 4]);
    // 10 by 3:3:1 is 4.29, 4.29, 1.43: one unit left, to the largest fraction.
    expect(allocateByWeights(10, [3, 3, 1])).toEqual([4, 4, 2]);
  });

  it('splits a negative amount as its magnitude, each part negated', () => {
    expect(allocateByWeights(-7, [1, 1, 1])).toEqual([-3, -2, -2]);
  });

  it('gives a zero weight nothing, and splits nothing into zeros', () => {
    expect(allocateByWeights(100, [0, 1, 0])).toEqual([0, 100, 0]);
    expect(allocateByWeights(0, [1, 2])).toEqual([0, 0]);
    expect(allocateByWeights(0, [0, 0])).toEqual([0, 0]);
  });

  it('is exact at the edge of a safe integer, where a float would not be', () => {
    const amount = Number.MAX_SAFE_INTEGER;
    const parts = allocateByWeights(amount, [1, 1, 1]);
    expect(BigInt(parts[0]!) + BigInt(parts[1]!) + BigInt(parts[2]!)).toBe(BigInt(amount));
  });

  it('refuses what is not money or not a split', () => {
    expect(() => allocateByWeights(10.5, [1, 1])).toThrow(/safe integer/);
    expect(() => allocateByWeights(10, [])).toThrow(/at least one part/);
    expect(() => allocateByWeights(10, [-1, 2])).toThrow(/never negative/);
    expect(() => allocateByWeights(10, [0, 0])).toThrow(/all zero/);
    expect(() => splitByBasisPoints(100, [6000, 5000])).toThrow(/more than the whole/);
    expect(() => splitByBasisPoints(100, [10_001])).toThrow(/0 to 10000/);
    expect(() => splitByBasisPoints(100, [12.5])).toThrow(/0 to 10000/);
  });
});
