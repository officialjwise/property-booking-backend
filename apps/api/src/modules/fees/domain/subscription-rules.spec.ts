import {
  DUNNING_SCHEDULE,
  SUBSCRIPTION_DUNNING_DAYS,
} from '@officialjwise/property-booking-contracts';
import {
  SUBSCRIPTION_INVOICE_LEAD_DAYS,
  addDays,
  changeAppliesFrom,
  dunningStepsDue,
  lapsesOn,
  monthFrom,
  nextMonthInvoicedBy,
  onOffer,
  utcDateOf,
  versionForMonth,
} from './subscription-rules';

const version = (
  name: string,
  availableFrom: string,
  endsAt: string | null = null,
): { name: string; availableFrom: Date; endsAt: Date | null } => ({
  name,
  availableFrom: new Date(availableFrom),
  endsAt: endsAt === null ? null : new Date(endsAt),
});

describe('subscription rules (ADS-023 to ADS-026)', () => {
  describe('months', () => {
    it('are UTC calendar months, one month on by the calendar, as the database checks', () => {
      expect(monthFrom('2027-05-03')).toEqual({ start: '2027-05-03', end: '2027-06-03' });
      expect(monthFrom('2027-01-31')).toEqual({ start: '2027-01-31', end: '2027-02-28' });
      expect(monthFrom('2028-01-31')).toEqual({ start: '2028-01-31', end: '2028-02-29' });
      expect(monthFrom('2027-12-15')).toEqual({ start: '2027-12-15', end: '2028-01-15' });
    });

    it('take the UTC date of an instant, never the server’s zone', () => {
      expect(utcDateOf(new Date('2027-05-02T23:59:59.999Z'))).toBe('2027-05-02');
      expect(utcDateOf(new Date('2027-05-03T00:00:00.000Z'))).toBe('2027-05-03');
      expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
      expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    });
  });

  describe('invoicing ahead (ADS-023)', () => {
    it('invoices the next month from seven days before it begins, and not a day sooner', () => {
      expect(SUBSCRIPTION_INVOICE_LEAD_DAYS).toBe(7);
      expect(nextMonthInvoicedBy('2027-06-03', '2027-05-26')).toBe(false);
      expect(nextMonthInvoicedBy('2027-06-03', '2027-05-27')).toBe(true);
      expect(nextMonthInvoicedBy('2027-06-03', '2027-06-10')).toBe(true);
    });
  });

  describe('the dunning sequence (ADS-024)', () => {
    it('is overdue on day 0, a reminder on day 3, a final notice on day 7, and completes on day 14', () => {
      expect(DUNNING_SCHEDULE).toEqual({ overdue: 0, reminder: 3, final_notice: 7 });
      expect(Math.max(...Object.values(DUNNING_SCHEDULE))).toBeLessThan(SUBSCRIPTION_DUNNING_DAYS);
      expect(dunningStepsDue('2027-06-03', '2027-06-02')).toEqual([]);
      expect(dunningStepsDue('2027-06-03', '2027-06-03')).toEqual(['overdue']);
      expect(dunningStepsDue('2027-06-03', '2027-06-05')).toEqual(['overdue']);
      expect(dunningStepsDue('2027-06-03', '2027-06-06')).toEqual(['overdue', 'reminder']);
      expect(dunningStepsDue('2027-06-03', '2027-06-10')).toEqual([
        'overdue',
        'reminder',
        'final_notice',
      ]);
      expect(lapsesOn('2027-06-03')).toBe('2027-06-17');
      expect(lapsesOn('2027-02-20')).toBe('2027-03-06');
    });
  });

  describe('offers and promotions (ADS-026)', () => {
    it('offers a version from its first instant until its end, exclusive', () => {
      const promotion = version('promotion', '2027-05-01T00:00:00Z', '2027-05-31T00:00:00Z');
      expect(onOffer(promotion, new Date('2027-04-30T23:59:59Z'))).toBe(false);
      expect(onOffer(promotion, new Date('2027-05-01T00:00:00Z'))).toBe(true);
      expect(onOffer(promotion, new Date('2027-05-30T23:59:59Z'))).toBe(true);
      expect(onOffer(promotion, new Date('2027-05-31T00:00:00Z'))).toBe(false);
      expect(onOffer(version('standard', '2027-01-01T00:00:00Z'), new Date('2099-01-01'))).toBe(
        true,
      );
    });

    it('bills a month at its chosen version unless that is a promotion ended by the month’s first instant: then the newest standard version available by then', () => {
      const first = version('first', '2027-01-01T00:00:00Z');
      const second = version('second', '2027-04-01T00:00:00Z');
      const third = version('third', '2027-09-01T00:00:00Z');
      const promotion = version('promotion', '2027-05-01T00:00:00Z', '2027-06-03T00:00:00Z');
      const plan = [first, second, third, promotion];

      expect(versionForMonth(promotion, plan, '2027-05-03').name).toBe('promotion');
      expect(versionForMonth(promotion, plan, '2027-06-02').name).toBe('promotion');
      expect(versionForMonth(promotion, plan, '2027-06-03').name).toBe('second');
      expect(versionForMonth(promotion, plan, '2027-09-03').name).toBe('third');
      expect(versionForMonth(first, plan, '2027-09-03').name).toBe('first');
      // A promotion published before any standard version is available falls to the first.
      expect(
        versionForMonth(
          promotion,
          [promotion, version('later', '2028-01-01T00:00:00Z')],
          '2027-07-01',
        ).name,
      ).toBe('later');
      expect(() => versionForMonth(promotion, [promotion], '2027-07-01')).toThrow(
        /no standard version/,
      );
    });
  });

  describe('an upgrade carried by one invoice before a downgrade (ADR-0010, later still on 2026-12-15)', () => {
    const ghs = (priceMinor: number) => ({ priceMinor, currency: 'GHS' });
    const usd = (priceMinor: number) => ({ priceMinor, currency: 'USD' });

    it('waits until the month after the next one invoiced for a cheaper version, while the subscription stands dearer than its latest month was granted at', () => {
      const change = { nextMonth: '2027-06-03', standing: ghs(250_00), granted: ghs(50_00) };
      expect(changeAppliesFrom({ ...change, target: ghs(50_00) })).toBe('2027-07-03');
      expect(changeAppliesFrom({ ...change, target: ghs(249_99) })).toBe('2027-07-03');
      // One month on by the calendar, as every invoice's month is.
      expect(changeAppliesFrom({ ...change, nextMonth: '2027-01-31', target: ghs(50_00) })).toBe(
        '2027-02-28',
      );
      // Amounts compare as integers, however many digits.
      expect(
        changeAppliesFrom({
          nextMonth: '2027-06-03',
          standing: { priceMinor: '100000000000', currency: 'GHS' },
          granted: { priceMinor: '99999999999', currency: 'GHS' },
          target: { priceMinor: '9', currency: 'GHS' },
        }),
      ).toBe('2027-07-03');
    });

    it('applies any other change from the next month, as before: once carried, with no upgrade behind it, before anything was granted, or to a version as dear', () => {
      const target = ghs(50_00);
      const at = { nextMonth: '2027-06-03', target };
      expect(changeAppliesFrom({ ...at, standing: ghs(250_00), granted: ghs(250_00) })).toBeNull();
      expect(changeAppliesFrom({ ...at, standing: ghs(250_00), granted: ghs(300_00) })).toBeNull();
      expect(changeAppliesFrom({ ...at, standing: ghs(250_00), granted: null })).toBeNull();
      expect(
        changeAppliesFrom({
          nextMonth: '2027-06-03',
          standing: ghs(250_00),
          granted: ghs(50_00),
          target: ghs(250_00),
        }),
      ).toBeNull();
    });

    it('judges nothing across currencies: amounts in two do not compare', () => {
      expect(
        changeAppliesFrom({
          nextMonth: '2027-06-03',
          standing: ghs(250_00),
          granted: usd(1),
          target: ghs(50_00),
        }),
      ).toBeNull();
      expect(
        changeAppliesFrom({
          nextMonth: '2027-06-03',
          standing: ghs(250_00),
          granted: ghs(50_00),
          target: usd(1),
        }),
      ).toBeNull();
    });
  });
});
