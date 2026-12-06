import { convertMinor, divideHalfEven, parseRate } from './conversion';

/** PAY-029, PAY-030: a conversion at a stated rate, between currencies of any exponent. */
describe('currency conversion (PAY-029, PAY-030)', () => {
  it('reads a rate exactly, never as the float nearest it', () => {
    expect(parseRate('0.083512')).toEqual({
      numerator: 83512n,
      denominator: 1_000_000n,
      text: '0.083512',
    });
    expect(parseRate('12')).toEqual({ numerator: 12n, denominator: 1n, text: '12' });
  });

  it('refuses a rate that is not a positive decimal', () => {
    for (const text of ['0', '0.000', '-1', '1e3', '1.', '.5', 'abc', '1.0000000000001']) {
      expect(parseRate(text)).toBeNull();
    }
  });

  it('rounds half to even, so repeated conversions do not drift one way', () => {
    expect(divideHalfEven(5n, 2n)).toBe(2n);
    expect(divideHalfEven(7n, 2n)).toBe(4n);
    expect(divideHalfEven(-5n, 2n)).toBe(-2n);
    expect(divideHalfEven(10n, 3n)).toBe(3n);
    expect(divideHalfEven(11n, 3n)).toBe(4n);
  });

  it('converts between two-decimal currencies', () => {
    // 1,000.00 GHS at 0.083512 USD per GHS is 83.512 USD: 83.51.
    expect(convertMinor(1_000_00, parseRate('0.083512')!, 2, 2)).toBe(83_51);
  });

  it('converts into a currency with no minor unit, and one with three', () => {
    // 100.00 USD at 151.237 JPY per USD is 15,123.7 JPY: 15,124.
    expect(convertMinor(100_00, parseRate('151.237')!, 2, 0)).toBe(15_124);
    // 100.00 USD at 0.30712 KWD per USD is 30.712 KWD: 30712 fils.
    expect(convertMinor(100_00, parseRate('0.30712')!, 2, 3)).toBe(30_712);
    // 5,000 JPY at 0.0066 USD per JPY is 33.00 USD.
    expect(convertMinor(5_000, parseRate('0.0066')!, 0, 2)).toBe(33_00);
  });

  it('refuses an amount that is not an integer', () => {
    expect(() => convertMinor(10.5, parseRate('1')!, 2, 2)).toThrow(/safe integer/);
  });
});
