import {
  addMoney,
  allocateMoney,
  compareMoney,
  formatMoney,
  minorUnitExponent,
  money,
  multiplyMoney,
  subtractMoney,
  sumMoney,
  zeroMoney,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';

/**
 * Money is the single most consequential primitive in this system, so it is
 * tested for the things that actually go wrong in payment code: currency
 * mixing, float contamination, rounding bias and lost remainders.
 *
 * Covers PLT-019, PLT-020 and PLT-021.
 */
describe('Money', () => {
  it('rejects a non-integer amount, because minor units are integers', () => {
    expect(() => money(10.5, 'GHS')).toThrow(/safe integer/i);
    expect(() => money(Number.NaN, 'GHS')).toThrow(/safe integer/i);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1, 'GHS')).toThrow(/safe integer/i);
  });

  it('rejects anything that is not an ISO 4217 code', () => {
    expect(() => money(100, 'GH')).toThrow(/ISO 4217/);
    expect(() => money(100, 'CEDIS')).toThrow(/ISO 4217/);
    expect(money(100, 'ghs').currency).toBe('GHS');
  });

  it('refuses to combine different currencies', () => {
    const ghs = money(1_000, 'GHS');
    const usd = money(1_000, 'USD');

    expect(() => addMoney(ghs, usd)).toThrow(/Cannot combine GHS with USD/);
    expect(() => subtractMoney(ghs, usd)).toThrow(/Cannot combine/);
    expect(() => compareMoney(ghs, usd)).toThrow(/Cannot combine/);
  });

  it('adds and subtracts without floating point error', () => {
    // 0.1 + 0.2 in minor units is simply 10 + 20.
    const total = addMoney(money(10, 'GHS'), money(20, 'GHS'));
    expect(total.amountMinor).toBe(30);

    const sum = sumMoney([money(1, 'GHS'), money(2, 'GHS'), money(3, 'GHS')], 'GHS');
    expect(sum).toEqual(money(6, 'GHS'));
    expect(sumMoney([], 'GHS')).toEqual(zeroMoney('GHS'));
  });

  it('knows the currencies that are not two-decimal', () => {
    expect(minorUnitExponent(asCurrencyCode('GHS'))).toBe(2);
    expect(minorUnitExponent(asCurrencyCode('JPY'))).toBe(0);
    expect(minorUnitExponent(asCurrencyCode('KWD'))).toBe(3);
  });

  describe('multiplication', () => {
    it('rounds half to even by default, so repeated commission does not drift upward', () => {
      // 2.5 and 3.5 both land on the even neighbour.
      expect(multiplyMoney(money(5, 'GHS'), 0.5).amountMinor).toBe(2);
      expect(multiplyMoney(money(7, 'GHS'), 0.5).amountMinor).toBe(4);
    });

    it('rounds half up when asked', () => {
      expect(multiplyMoney(money(5, 'GHS'), 0.5, 'half-up').amountMinor).toBe(3);
    });

    it('truncates when asked', () => {
      expect(multiplyMoney(money(199, 'GHS'), 0.5, 'down').amountMinor).toBe(99);
    });

    it('rejects a non-finite factor', () => {
      expect(() => multiplyMoney(money(100, 'GHS'), Number.POSITIVE_INFINITY)).toThrow(/finite/);
    });

    it('applies a realistic commission rate', () => {
      const booking = money(45_000, 'GHS'); // GHS 450.00
      expect(multiplyMoney(booking, 0.15).amountMinor).toBe(6_750); // GHS 67.50
    });
  });

  describe('allocation', () => {
    it('splits without losing a minor unit', () => {
      const shares = allocateMoney(money(100, 'GHS'), 3);

      expect(shares.map((share) => share.amountMinor)).toEqual([34, 33, 33]);
      expect(sumMoney(shares, 'GHS')).toEqual(money(100, 'GHS'));
    });

    it('splits a negative amount without losing a minor unit either', () => {
      const shares = allocateMoney(money(-100, 'GHS'), 3);

      expect(sumMoney(shares, 'GHS')).toEqual(money(-100, 'GHS'));
    });

    it('splits evenly when it divides evenly', () => {
      expect(allocateMoney(money(99, 'GHS'), 3).map((s) => s.amountMinor)).toEqual([33, 33, 33]);
    });

    it('rejects a nonsensical number of parts', () => {
      expect(() => allocateMoney(money(100, 'GHS'), 0)).toThrow(/positive integer/);
      expect(() => allocateMoney(money(100, 'GHS'), 1.5)).toThrow(/positive integer/);
    });
  });

  it('formats for display using the currency exponent', () => {
    expect(formatMoney(money(45_000, 'GHS'))).toContain('450.00');
    expect(formatMoney(money(4_500, 'JPY'))).toContain('4,500');
  });
});
