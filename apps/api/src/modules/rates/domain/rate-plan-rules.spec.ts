import { describe, expect, it } from 'vitest';
import { planProblems } from './rate-plan-rules';

const valid = {
  activeFrom: '2027-01-01',
  activeUntil: null,
  overrides: [
    {
      kind: 'date' as const,
      startsOn: '2027-12-31',
      endsBefore: '2028-01-01',
      weekdays: null,
      amountMinor: 50_000,
    },
    {
      kind: 'weekday' as const,
      startsOn: '2027-01-01',
      endsBefore: '2028-01-01',
      weekdays: [5, 6],
      amountMinor: 30_000,
    },
  ],
  charges: [
    {
      code: 'cleaning',
      label: 'Cleaning',
      basis: 'per_stay' as const,
      amountMinor: 5_000,
      basisPoints: null,
    },
    {
      code: 'service',
      label: 'Service',
      basis: 'percentage_of_accommodation' as const,
      amountMinor: null,
      basisPoints: 500,
    },
  ],
};

describe('planProblems (RATE-001, RATE-004, RATE-009)', () => {
  it('finds nothing wrong with a well-formed plan', () => {
    expect(planProblems(valid)).toEqual([]);
  });

  it('refuses an end on or before the start', () => {
    expect(planProblems({ ...valid, activeUntil: '2027-01-01' })).toEqual([
      expect.objectContaining({ field: 'activeUntil', rule: 'after' }),
    ]);
  });

  it('keeps a date override to one night', () => {
    const overrides = [{ ...valid.overrides[0]!, endsBefore: '2028-01-02' }];
    expect(planProblems({ ...valid, overrides })).toEqual([
      expect.objectContaining({ field: 'overrides[0].endsBefore', rule: 'one_night' }),
    ]);
  });

  it('needs distinct ISO weekdays on a weekday override, and none on any other', () => {
    const overrides = [
      { ...valid.overrides[1]!, weekdays: [6, 6] },
      { ...valid.overrides[1]!, weekdays: [0] },
      { ...valid.overrides[0]!, weekdays: [1] },
    ];
    expect(planProblems({ ...valid, overrides }).map((problem) => problem.field)).toEqual([
      'overrides[0].weekdays',
      'overrides[1].weekdays',
      'overrides[2].weekdays',
    ]);
  });

  it('needs unique charge codes, and the amount or the percentage its basis calls for', () => {
    const charges = [
      valid.charges[0]!,
      { ...valid.charges[0]!, label: 'Again' },
      { ...valid.charges[1]!, code: 'pct', basisPoints: null },
      { ...valid.charges[0]!, code: 'fixed', amountMinor: null },
    ];
    expect(planProblems({ ...valid, charges }).map((problem) => problem.rule)).toEqual([
      'unique',
      'percentage',
      'amount',
    ]);
  });
});
