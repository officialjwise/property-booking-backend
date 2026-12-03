import {
  CommissionBasis,
  ListingIntent,
  MandateStatus,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import {
  commissionProblems,
  confersAuthority,
  conflictsOf,
  coveragesConflict,
  inForceAt,
  type Coverage,
} from './mandates';

const at = (iso: string) => new Date(iso);
const START = at('2026-06-01T00:00:00.000Z');
const END = at('2027-06-01T00:00:00.000Z');

describe('mandate validity, a pure function of dates, status and intent (ORG-016 to ORG-019)', () => {
  const mandate = {
    status: MandateStatus.Active,
    startsAt: START,
    endsAt: END,
    intents: [ListingIntent.Sale, ListingIntent.LongTermRent],
  };

  it('confers authority for a covered intent inside its period', () => {
    expect(confersAuthority(mandate, ListingIntent.Sale, START)).toBe(true);
    expect(
      confersAuthority(mandate, ListingIntent.LongTermRent, at('2026-12-01T00:00:00.000Z')),
    ).toBe(true);
    expect(confersAuthority(mandate, ListingIntent.Sale, new Date(END.getTime() - 1))).toBe(true);
  });

  it('confers none for another intent, before its start, or from its end', () => {
    expect(confersAuthority(mandate, ListingIntent.ShortStay, START)).toBe(false);
    expect(confersAuthority(mandate, ListingIntent.Sale, new Date(START.getTime() - 1))).toBe(
      false,
    );
    expect(confersAuthority(mandate, ListingIntent.Sale, END)).toBe(false);
  });

  it.each([MandateStatus.Draft, MandateStatus.Revoked, MandateStatus.Expired])(
    'confers none while %s, whatever the dates',
    (status) => {
      expect(confersAuthority({ ...mandate, status }, ListingIntent.Sale, START)).toBe(false);
    },
  );
});

describe('exclusivity conflicts (ORG-020)', () => {
  const base: Coverage = {
    mandateId: 'a',
    propertyId: 'p1',
    intent: ListingIntent.Sale,
    isExclusive: true,
    startsAt: START,
    endsAt: END,
    isLive: true,
  };
  const other = (changes: Partial<Coverage>): Coverage => ({ ...base, mandateId: 'b', ...changes });

  it('refuses a second exclusive mandate, and anything beside an exclusive one', () => {
    expect(coveragesConflict(base, other({}))).toBe(true);
    expect(coveragesConflict(base, other({ isExclusive: false }))).toBe(true);
    expect(coveragesConflict(other({ isExclusive: false }), base)).toBe(true);
  });

  it('allows two non-exclusive mandates side by side', () => {
    expect(coveragesConflict({ ...base, isExclusive: false }, other({ isExclusive: false }))).toBe(
      false,
    );
  });

  it('allows what does not overlap: another property, intent or period, or one no longer live', () => {
    expect(coveragesConflict(base, other({ propertyId: 'p2' }))).toBe(false);
    expect(coveragesConflict(base, other({ intent: ListingIntent.LongTermRent }))).toBe(false);
    expect(
      coveragesConflict(base, other({ startsAt: END, endsAt: at('2028-01-01T00:00:00.000Z') })),
    ).toBe(false);
    expect(coveragesConflict(base, other({ isLive: false }))).toBe(false);
    expect(coveragesConflict(base, { ...base })).toBe(false);
  });

  it('names every existing coverage a proposal conflicts with', () => {
    const existing = [
      other({}),
      other({ mandateId: 'c', propertyId: 'p2' }),
      other({ mandateId: 'd', intent: ListingIntent.ShortStay }),
    ];
    expect(
      conflictsOf([base, { ...base, propertyId: 'p2' }], existing).map((c) => c.mandateId),
    ).toEqual(['b', 'c']);
  });
});

describe('versions (ORG-021, ORG-023)', () => {
  const versions = [
    { version: 1, effectiveFrom: at('2026-06-01T00:00:00.000Z'), rate: 250 },
    { version: 2, effectiveFrom: at('2026-09-01T00:00:00.000Z'), rate: 300 },
    { version: 3, effectiveFrom: at('2027-01-01T00:00:00.000Z'), rate: 200 },
  ];

  it('reads back the terms in force on any date, whatever came later', () => {
    expect(inForceAt(versions, at('2026-07-15T00:00:00.000Z'))?.rate).toBe(250);
    expect(inForceAt(versions, at('2026-09-01T00:00:00.000Z'))?.rate).toBe(300);
    expect(inForceAt(versions, at('2027-03-01T00:00:00.000Z'))?.rate).toBe(200);
    expect(inForceAt(versions, at('2026-01-01T00:00:00.000Z'))).toBeNull();
  });
});

describe('commission terms (ORG-028)', () => {
  it('accepts basis points or minor units with a currency, and nothing in between', () => {
    expect(commissionProblems({ basis: CommissionBasis.Percentage, rateBasisPoints: 250 })).toEqual(
      [],
    );
    expect(
      commissionProblems({
        basis: CommissionBasis.FixedAmount,
        amount: { amountMinor: 500_000, currency: asCurrencyCode('GHS') },
      }),
    ).toEqual([]);
    expect(
      commissionProblems({ basis: CommissionBasis.Percentage, rateBasisPoints: 2.5 }),
    ).toHaveLength(1);
    expect(commissionProblems({ basis: CommissionBasis.Percentage })).toHaveLength(1);
    expect(
      commissionProblems({ basis: CommissionBasis.Percentage, rateBasisPoints: 10_001 }),
    ).toHaveLength(1);
    expect(commissionProblems({ basis: CommissionBasis.FixedAmount })).toHaveLength(1);
    expect(
      commissionProblems({
        basis: CommissionBasis.FixedAmount,
        amount: { amountMinor: 0.5, currency: asCurrencyCode('GHS') },
      }),
    ).toHaveLength(1);
  });
});
