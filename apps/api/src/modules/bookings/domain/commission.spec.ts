import {
  CommissionBasis,
  StayLineKind,
  asCurrencyCode,
  type StayPriceSnapshot,
} from '@officialjwise/property-booking-contracts';
import { describe, expect, it } from 'vitest';
import { splitCommission, taxIn, type CommissionSplit } from './commission';

const parts = (split: CommissionSplit | undefined): number =>
  split!.taxMinor + split!.platformMinor + split!.agencyMinor + split!.hostMinor;

describe('commission split (PAY-038)', () => {
  it('splits an odd amount three ways with no minor unit lost or made', () => {
    const { split } = splitCommission({
      totalMinor: 100_001,
      currency: 'GHS',
      taxMinor: 0,
      platformRateBasisPoints: 1_500,
      agency: { basis: CommissionBasis.Percentage, rateBasisPoints: 250 },
    });
    // 15% of 100,001 is 15,000.15 and 2.5% is 2,500.025: the leftover unit goes
    // to the largest dropped fraction, which is the host's 82,500.825.
    expect(split).toEqual({
      taxMinor: 0,
      baseMinor: 100_001,
      platformMinor: 15_000,
      agencyMinor: 2_500,
      hostMinor: 82_501,
    });
    expect(parts(split)).toBe(100_001);
  });

  it('sums exactly to the original for every odd amount and rate pair tried', () => {
    const rates: Array<[number, number]> = [
      [1_500, 250],
      [333, 333],
      [1, 1],
      [9_999, 1],
      [0, 0],
      [3_333, 3_333],
    ];
    for (let total = 1; total <= 2_001; total += 2) {
      for (const [platform, agency] of rates) {
        const { split, problem } = splitCommission({
          totalMinor: total,
          currency: 'GHS',
          taxMinor: total % 7,
          platformRateBasisPoints: platform,
          agency: { basis: CommissionBasis.Percentage, rateBasisPoints: agency },
        });
        expect(problem).toBeUndefined();
        expect(parts(split)).toBe(total);
        expect(split!.platformMinor + split!.agencyMinor + split!.hostMinor).toBe(split!.baseMinor);
      }
    }
  });

  it('takes no commission from tax', () => {
    const { split } = splitCommission({
      totalMinor: 141_625,
      currency: 'GHS',
      taxMinor: 21_234,
      platformRateBasisPoints: 1_000,
      agency: null,
    });
    expect(split).toEqual({
      taxMinor: 21_234,
      baseMinor: 120_391,
      platformMinor: 12_039,
      agencyMinor: 0,
      hostMinor: 108_352,
    });
  });

  it('pays a fixed agency commission in the booking currency, and refuses one it cannot', () => {
    const fixed = (amountMinor: number, currency = 'GHS') =>
      splitCommission({
        totalMinor: 10_000,
        currency: 'GHS',
        taxMinor: 0,
        platformRateBasisPoints: 1_000,
        agency: { basis: CommissionBasis.FixedAmount, amountMinor, currency },
      });
    expect(fixed(2_500).split).toMatchObject({
      platformMinor: 1_000,
      agencyMinor: 2_500,
      hostMinor: 6_500,
    });
    expect(fixed(9_001).problem).toMatch(/more than is left/);
    expect(fixed(2_500, 'NGN').problem).toMatch(/NGN/);
  });

  it('refuses rates that take more than the whole, a tax beyond the total, and a non-integer total', () => {
    const base = { currency: 'GHS', taxMinor: 0, agency: null } as const;
    expect(
      splitCommission({
        ...base,
        totalMinor: 100,
        platformRateBasisPoints: 6_000,
        agency: { basis: CommissionBasis.Percentage, rateBasisPoints: 5_000 },
      }).problem,
    ).toMatch(/more than the whole/);
    expect(
      splitCommission({ ...base, totalMinor: 100, taxMinor: 101, platformRateBasisPoints: 0 })
        .problem,
    ).toMatch(/tax/);
    expect(
      splitCommission({ ...base, totalMinor: 100.5, platformRateBasisPoints: 0 }).problem,
    ).toMatch(/total/);
  });

  it('counts additive tax lines and tax shown inside a line, and nothing else', () => {
    const money = (amountMinor: number) => ({ amountMinor, currency: asCurrencyCode('GHS') });
    const snapshot = {
      lines: [
        {
          kind: StayLineKind.Accommodation,
          code: 'accommodation',
          label: 'Stay',
          amount: money(135_000),
        },
        { kind: StayLineKind.Charge, code: 'cleaning', label: 'Cleaning', amount: money(10_000) },
        { kind: StayLineKind.Tax, code: 'tax:levy', label: 'Levy', amount: money(3_625) },
      ],
      includedTaxes: [
        { kind: StayLineKind.Tax, code: 'tax:vat', label: 'VAT', amount: money(17_609) },
      ],
    } as unknown as StayPriceSnapshot;
    expect(taxIn(snapshot)).toBe(3_625 + 17_609);
  });
});
