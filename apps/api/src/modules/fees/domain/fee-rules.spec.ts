import { DateTime } from 'luxon';
import {
  FeeTaxTreatment,
  ListingFeeStanding,
  ListingIntent,
} from '@officialjwise/property-booking-contracts';
import {
  feeInForce,
  invoiceFigures,
  localDateIn,
  nextPeriod,
  oneMonthAfter,
  paidTooFarAhead,
  paidUntil,
  receiptLines,
  responseWindowEndsOn,
  startOfLocalDate,
  standingOf,
  type ScheduledFee,
} from './fee-rules';

const at = (iso: string) => new Date(iso);
const fee = (
  id: string,
  intent: ListingIntent,
  currency: string,
  effectiveFrom: string,
): ScheduledFee => ({ id, intent, currency, effectiveFrom: at(effectiveFrom) });

const SCHEDULE = [
  fee('rent-1', ListingIntent.LongTermRent, 'GHS', '2027-01-01T00:00:00.000Z'),
  fee('rent-2', ListingIntent.LongTermRent, 'GHS', '2027-03-01T09:00:00.000Z'),
  fee('rent-3', ListingIntent.LongTermRent, 'GHS', '2027-06-01T00:00:00.000Z'),
  fee('sale-1', ListingIntent.Sale, 'GHS', '2027-02-01T00:00:00.000Z'),
  // The billing currency changed: from here the rent fee is in USD.
  fee('rent-usd', ListingIntent.LongTermRent, 'USD', '2027-08-01T00:00:00.000Z'),
];

describe('the fee in force (FEE-004, INV-B11)', () => {
  it.each([
    ['2026-12-31T23:59:59.999Z', null],
    ['2027-01-01T00:00:00.000Z', 'rent-1'],
    ['2027-03-01T08:59:59.999Z', 'rent-1'],
    ['2027-03-01T09:00:00.000Z', 'rent-2'],
    ['2027-05-31T23:59:59.999Z', 'rent-2'],
    ['2027-06-01T00:00:00.000Z', 'rent-3'],
    ['2027-08-01T00:00:00.000Z', 'rent-usd'],
  ])('at %s, for a long-term rent, is %s', (instant, expected) => {
    expect(feeInForce(SCHEDULE, ListingIntent.LongTermRent, at(instant))?.id ?? null).toBe(
      expected,
    );
  });

  it('is chosen by intent alone, in the entry’s own currency (FEE-018)', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(feeInForce(SCHEDULE, ListingIntent.LongTermRent, when)?.id).toBe('rent-2');
    expect(feeInForce(SCHEDULE, ListingIntent.Sale, when)?.id).toBe('sale-1');
    expect(feeInForce(SCHEDULE, ListingIntent.ShortStay, when)).toBeNull();
    // A later entry in another currency supersedes the earlier one: the
    // schedule has one fee per intent, whatever currency it is quoted in.
    const later = feeInForce(SCHEDULE, ListingIntent.LongTermRent, at('2027-09-01T00:00:00.000Z'));
    expect(later).toMatchObject({ id: 'rent-usd', currency: 'USD' });
  });

  it('does not depend on the order the schedule is read in', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(feeInForce([...SCHEDULE].reverse(), ListingIntent.LongTermRent, when)?.id).toBe(
      'rent-2',
    );
  });

  it('names each entry in force, scheduled or superseded at an instant', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(SCHEDULE.map((entry) => [entry.id, standingOf(entry, SCHEDULE, when)])).toEqual([
      ['rent-1', ListingFeeStanding.Superseded],
      ['rent-2', ListingFeeStanding.InForce],
      ['rent-3', ListingFeeStanding.Scheduled],
      ['sale-1', ListingFeeStanding.InForce],
      ['rent-usd', ListingFeeStanding.Scheduled],
    ]);
  });
});

describe('periods, in the property’s zone (ADR-0010)', () => {
  it('reads today where the property is, never on the server’s clock', () => {
    // 23:30 UTC on 28 February is already 1 March in Auckland, and still the 28th in Accra.
    const instant = at('2027-02-28T23:30:00.000Z');
    expect(localDateIn(instant, 'Africa/Accra')).toBe('2027-02-28');
    expect(localDateIn(instant, 'Pacific/Auckland')).toBe('2027-03-01');
    expect(localDateIn(instant, 'America/Los_Angeles')).toBe('2027-02-28');
  });

  it.each([
    ['2027-03-14', '2027-04-14'],
    ['2027-01-31', '2027-02-28'],
    ['2028-01-31', '2028-02-29'],
    ['2027-12-15', '2028-01-15'],
    ['2027-03-31', '2027-04-30'],
  ])('runs one calendar month from %s to %s, no part months', (start, end) => {
    expect(oneMonthAfter(start)).toBe(end);
  });

  // Changed in slice 7 (FEE-021): these took the end of the last paid
  // period; they now take what each period covers. A last paid end E is the
  // cover running through today to E, and every expectation is as it was.
  const paidTo = (end: string) => ({
    start: DateTime.fromISO(end, { zone: 'utc' }).minus({ months: 1 }).toISODate()!,
    end,
  });

  it('starts today when nothing is paid, or the last paid period has ended', () => {
    expect(nextPeriod('2027-03-14', [])).toEqual({ start: '2027-03-14', end: '2027-04-14' });
    expect(nextPeriod('2027-03-14', [paidTo('2027-03-14')])).toEqual({
      start: '2027-03-14',
      end: '2027-04-14',
    });
    expect(nextPeriod('2027-03-14', [paidTo('2027-03-01')])).toEqual({
      start: '2027-03-14',
      end: '2027-04-14',
    });
  });

  it('follows straight on from a paid period still running, so renewal leaves no gap', () => {
    expect(nextPeriod('2027-03-14', [paidTo('2027-03-20')])).toEqual({
      start: '2027-03-20',
      end: '2027-04-20',
    });
  });

  it('invoices the next period only, not one beyond it', () => {
    expect(paidTooFarAhead('2027-03-14', [])).toBe(false);
    expect(paidTooFarAhead('2027-03-14', [paidTo('2027-04-14')])).toBe(false);
    // Paid to 15 April with today the 14th of March: two months, back to back.
    expect(paidTooFarAhead('2027-03-14', [paidTo('2027-03-15'), paidTo('2027-04-15')])).toBe(true);
  });

  describe('the earliest dates no paid period covers (FEE-021, settled 2026-12-14)', () => {
    // March charged back on the 20th, April already paid.
    const chargedBackMarch = { start: '2027-03-14', end: '2027-03-20' };
    const april = { start: '2027-04-14', end: '2027-05-14' };

    it('bills the dates a chargeback left before a paid period, and stops where that period starts', () => {
      expect(nextPeriod('2027-03-20', [chargedBackMarch, april])).toEqual({
        start: '2027-03-20',
        end: '2027-04-14',
      });
      expect(paidTooFarAhead('2027-03-20', [chargedBackMarch, april])).toBe(false);
    });

    it('bills the gap from today, never dates already past', () => {
      expect(nextPeriod('2027-04-01', [chargedBackMarch, april])).toEqual({
        start: '2027-04-01',
        end: '2027-04-14',
      });
    });

    it('bills a whole month when the next paid period is further off than that', () => {
      const june = { start: '2027-06-01', end: '2027-07-01' };
      expect(nextPeriod('2027-03-20', [chargedBackMarch, june])).toEqual({
        start: '2027-03-20',
        end: '2027-04-20',
      });
    });

    it('bills the first gap of several, and after the cover that runs through today', () => {
      const may = { start: '2027-05-20', end: '2027-06-20' };
      expect(nextPeriod('2027-04-20', [april, may])).toEqual({
        start: '2027-05-14',
        end: '2027-05-20',
      });
    });

    it('bills a gap that opens within the month, however far the cover runs beyond it', () => {
      const late = { start: '2027-04-01', end: '2027-09-01' };
      expect(paidTooFarAhead('2027-03-20', [late])).toBe(false);
      expect(nextPeriod('2027-03-20', [late])).toEqual({ start: '2027-03-20', end: '2027-04-01' });
    });

    it('still waits while the cover runs unbroken for more than a month', () => {
      const may = { start: '2027-05-14', end: '2027-06-14' };
      expect(paidTooFarAhead('2027-04-20', [april, may])).toBe(true);
    });
  });
});

describe('a listing’s fee standing, as its billing screen reads it (FEE-020)', () => {
  const periods = [
    { start: '2027-03-14', end: '2027-04-14' },
    { start: '2027-04-14', end: '2027-05-14' },
    { start: '2027-06-01', end: '2027-07-01' },
  ];

  it('is paid until the first uncovered date, through renewals that follow on without a gap', () => {
    expect(paidUntil('2027-03-20', periods)).toBe('2027-05-14');
    expect(paidUntil('2027-04-14', periods)).toBe('2027-05-14');
    expect(paidUntil('2027-06-15', periods)).toBe('2027-07-01');
  });

  it('is paid until nothing when nothing covers today, in a gap or before the first period', () => {
    expect(paidUntil('2027-05-14', periods)).toBeNull();
    expect(paidUntil('2027-03-13', periods)).toBeNull();
    expect(paidUntil('2027-03-20', [])).toBeNull();
  });

  it('counts a charged-back period only as far as it still covers, and an emptied one not at all (FEE-019)', () => {
    const chargedBack = [
      { start: '2027-03-14', end: '2027-03-20' },
      { start: '2027-04-14', end: '2027-04-14' },
    ];
    expect(paidUntil('2027-03-18', chargedBack)).toBe('2027-03-20');
    expect(paidUntil('2027-03-20', chargedBack)).toBeNull();
    expect(paidUntil('2027-04-14', chargedBack)).toBeNull();
  });

  it('ends a response window one calendar month after the first fee’s day, at that day’s start in the property’s zone', () => {
    expect(responseWindowEndsOn(at('2027-01-31T23:30:00.000Z'), 'Africa/Accra')).toBe('2027-02-28');
    // 23:30 UTC on the 31st is already 1 February in Nairobi.
    expect(responseWindowEndsOn(at('2027-01-31T23:30:00.000Z'), 'Africa/Nairobi')).toBe(
      '2027-03-01',
    );
    expect(startOfLocalDate('2027-03-01', 'Africa/Nairobi').toISOString()).toBe(
      '2027-02-28T21:00:00.000Z',
    );
  });
});

describe('an invoice’s figures (FEE-014)', () => {
  it('keeps the fee and the tax apart, the tax a stated zero, the total their sum', () => {
    expect(invoiceFigures(150_00, FeeTaxTreatment.None)).toEqual({
      feeMinor: 150_00,
      taxMinor: 0,
      totalMinor: 150_00,
    });
  });
});

describe('a receipt’s lines (FEE-009, FEE-014)', () => {
  it('shows the fee for the period’s first to last day, and no tax line when the tax is zero', () => {
    expect(
      receiptLines({
        intent: ListingIntent.LongTermRent,
        periodStart: '2027-03-14',
        periodEnd: '2027-04-14',
        feeMinor: 150_00,
        taxMinor: 0,
      }),
    ).toEqual([
      { description: 'Listing fee, long-term rent, 2027-03-14 to 2027-04-13', amountMinor: 150_00 },
    ]);
  });
});
