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
  receiptLines,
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
  fee('rent-usd', ListingIntent.LongTermRent, 'USD', '2027-01-01T00:00:00.000Z'),
  fee('sale-1', ListingIntent.Sale, 'GHS', '2027-02-01T00:00:00.000Z'),
];

describe('the fee in force (FEE-004, INV-B11)', () => {
  it.each([
    ['2026-12-31T23:59:59.999Z', null],
    ['2027-01-01T00:00:00.000Z', 'rent-1'],
    ['2027-03-01T08:59:59.999Z', 'rent-1'],
    ['2027-03-01T09:00:00.000Z', 'rent-2'],
    ['2027-05-31T23:59:59.999Z', 'rent-2'],
    ['2027-06-01T00:00:00.000Z', 'rent-3'],
  ])('at %s, for a long-term rent in GHS, is %s', (instant, expected) => {
    expect(feeInForce(SCHEDULE, ListingIntent.LongTermRent, 'GHS', at(instant))?.id ?? null).toBe(
      expected,
    );
  });

  it('is chosen by intent and by currency, never across them', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(feeInForce(SCHEDULE, ListingIntent.LongTermRent, 'USD', when)?.id).toBe('rent-usd');
    expect(feeInForce(SCHEDULE, ListingIntent.Sale, 'GHS', when)?.id).toBe('sale-1');
    expect(feeInForce(SCHEDULE, ListingIntent.Sale, 'USD', when)).toBeNull();
    expect(feeInForce(SCHEDULE, ListingIntent.ShortStay, 'GHS', when)).toBeNull();
  });

  it('does not depend on the order the schedule is read in', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(feeInForce([...SCHEDULE].reverse(), ListingIntent.LongTermRent, 'GHS', when)?.id).toBe(
      'rent-2',
    );
  });

  it('names each entry in force, scheduled or superseded at an instant', () => {
    const when = at('2027-04-01T00:00:00.000Z');
    expect(SCHEDULE.map((entry) => [entry.id, standingOf(entry, SCHEDULE, when)])).toEqual([
      ['rent-1', ListingFeeStanding.Superseded],
      ['rent-2', ListingFeeStanding.InForce],
      ['rent-3', ListingFeeStanding.Scheduled],
      ['rent-usd', ListingFeeStanding.InForce],
      ['sale-1', ListingFeeStanding.InForce],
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

  it('starts today when nothing is paid, or the last paid period has ended', () => {
    expect(nextPeriod('2027-03-14', null)).toEqual({ start: '2027-03-14', end: '2027-04-14' });
    expect(nextPeriod('2027-03-14', '2027-03-14')).toEqual({
      start: '2027-03-14',
      end: '2027-04-14',
    });
    expect(nextPeriod('2027-03-14', '2027-03-01')).toEqual({
      start: '2027-03-14',
      end: '2027-04-14',
    });
  });

  it('follows straight on from a paid period still running, so renewal leaves no gap', () => {
    expect(nextPeriod('2027-03-14', '2027-03-20')).toEqual({
      start: '2027-03-20',
      end: '2027-04-20',
    });
  });

  it('invoices the next period only, not one beyond it', () => {
    expect(paidTooFarAhead('2027-03-14', null)).toBe(false);
    expect(paidTooFarAhead('2027-03-14', '2027-04-14')).toBe(false);
    expect(paidTooFarAhead('2027-03-14', '2027-04-15')).toBe(true);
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
