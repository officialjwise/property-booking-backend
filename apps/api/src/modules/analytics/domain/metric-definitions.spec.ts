import {
  AnalyticsEventName,
  MetricName,
  MetricTimeZone,
  MetricTransactionType,
  MetricUnit,
} from '@officialjwise/property-booking-contracts';
import { TAXONOMY } from './analytics-taxonomy';
import { METRICS, definitionView, provisional, share } from './metric-definitions';

/** The funnel's stages, in order, for each kind of transaction. */
const FUNNELS: Readonly<Record<string, readonly AnalyticsEventName[]>> = {
  long_term: [AnalyticsEventName.EnquiryReceived, AnalyticsEventName.ViewingConfirmed],
  short_stay: [AnalyticsEventName.BookingRequested, AnalyticsEventName.BookingAccepted],
};
/** Which family each stage belongs to: lead, viewing, booking. Payments are the ledger's. */
const FAMILY: Partial<Record<AnalyticsEventName, string>> = {
  [AnalyticsEventName.EnquiryReceived]: 'lead',
  [AnalyticsEventName.ViewingConfirmed]: 'viewing',
  [AnalyticsEventName.BookingRequested]: 'booking',
  [AnalyticsEventName.BookingAccepted]: 'booking',
  [AnalyticsEventName.BookingDeclined]: 'booking',
  [AnalyticsEventName.BookingExpired]: 'booking',
  [AnalyticsEventName.ListingPublished]: 'catalogue',
  [AnalyticsEventName.ListingUnpublished]: 'catalogue',
};

describe('every metric has a written definition (ANL-007, ANL-012, ANL-013)', () => {
  it('defines exactly the closed list of metrics, once each', () => {
    expect(METRICS.map((metric) => metric.name).sort()).toEqual(Object.values(MetricName).sort());
  });

  it.each(METRICS.map((metric) => [metric.name, metric] as const))(
    '%s names its numerator, denominator, filters, time basis, zone, boundary and transaction type',
    (_name, metric) => {
      expect(metric.title.length).toBeGreaterThan(5);
      expect(metric.numerator.length).toBeGreaterThan(20);
      expect(metric.filters.length).toBeGreaterThan(0);
      expect(metric.timeBasis.length).toBeGreaterThan(10);
      expect(metric.periodBoundary).toMatch(/until/);
      expect(Object.values(MetricTimeZone)).toContain(metric.timeZone);
      expect(metric.transactionTypes.length).toBeGreaterThan(0);
      expect(metric.settlingHours).toBeGreaterThanOrEqual(0);
      // A share has both stages written out; a count or a sum has no denominator.
      if (metric.unit === MetricUnit.Ratio) {
        expect(metric.denominator?.length ?? 0).toBeGreaterThan(20);
      } else {
        expect(metric.denominator).toBeNull();
      }
    },
  );

  it('places every stay-date metric on the property’s local calendar date, and nothing else there', () => {
    for (const metric of METRICS) {
      const stayDate = /stay date/i.test(metric.timeBasis);
      expect({
        metric: metric.name,
        local: metric.timeZone === MetricTimeZone.PropertyLocal,
      }).toEqual({ metric: metric.name, local: stayDate });
    }
  });

  it('serves the definition without its internal stage list', () => {
    for (const metric of METRICS) {
      expect(definitionView(metric)).not.toHaveProperty('stages');
      expect(Object.keys(definitionView(metric)).sort()).toEqual(
        Object.keys(metric)
          .filter((key) => key !== 'stages')
          .sort(),
      );
    }
  });
});

describe('no figure merges lead, viewing, booking and payment counts (ANL-008, ANL-009, ANL-010)', () => {
  it('counts one stage per count metric, in one family', () => {
    for (const metric of METRICS.filter((m) => m.unit === MetricUnit.Count)) {
      expect({ metric: metric.name, stages: metric.stages.length }).toEqual({
        metric: metric.name,
        stages: 1,
      });
    }
  });

  it('states every conversion from one named stage to the next, within one funnel and one transaction type each', () => {
    for (const metric of METRICS.filter((m) => m.unit === MetricUnit.Ratio)) {
      expect(metric.stages).toHaveLength(2);
      const funnel = Object.values(FUNNELS).find((stages) => stages.includes(metric.stages[0]!));
      expect(funnel).toBeDefined();
      // Adjacent stages of one funnel, earlier first.
      expect(funnel!.indexOf(metric.stages[1]!) - funnel!.indexOf(metric.stages[0]!)).toBe(1);
      // Never a share of one family by another's count: stays by stays, leads by leads.
      const short = metric.stages.every((stage) => FAMILY[stage] === 'booking');
      expect(metric.transactionTypes).toEqual(
        short
          ? [MetricTransactionType.ShortStay]
          : [
              MetricTransactionType.Sale,
              MetricTransactionType.LongTermRent,
              MetricTransactionType.CommercialLease,
            ],
      );
    }
  });

  it('has no metric whose stages span families, and none that mixes stays with long-term intents', () => {
    for (const metric of METRICS) {
      const families = new Set(metric.stages.map((stage) => FAMILY[stage]));
      const crossesFunnels =
        families.has('booking') && (families.has('lead') || families.has('viewing'));
      expect({ metric: metric.name, crossesFunnels }).toEqual({
        metric: metric.name,
        crossesFunnels: false,
      });
      const types = new Set(metric.transactionTypes);
      expect(
        types.has(MetricTransactionType.ShortStay) &&
          (types.has(MetricTransactionType.Sale) ||
            types.has(MetricTransactionType.LongTermRent) ||
            types.has(MetricTransactionType.CommercialLease)),
      ).toBe(false);
    }
  });

  it('reads money from the ledger alone, per currency, never from events', () => {
    for (const metric of METRICS.filter((m) => m.unit === MetricUnit.Money)) {
      expect(metric.stages).toEqual([]);
      expect(metric.numerator).toMatch(/ledger/);
      expect(metric.filters.join(' ')).toMatch(/per currency/);
      expect(metric.filters.join(' ')).toMatch(/Never summed across currencies/);
    }
  });

  it('draws every stage from the taxonomy', () => {
    const names = TAXONOMY.map((entry) => entry.name);
    for (const metric of METRICS) {
      for (const stage of metric.stages) expect(names).toContain(stage);
    }
  });
});

describe('a share and its settling', () => {
  it('is the later stage over the earlier, and null for a share of nothing', () => {
    expect(share(4, 1)).toBe(0.25);
    expect(share(0, 0)).toBeNull();
    expect(() => share(1, 2)).toThrow(/not a share/);
    expect(() => share(-1, 0)).toThrow(/not a share/);
    expect(() => share(1.5, 1)).toThrow(/not a share/);
  });

  it('is provisional until the settling time after the period ends (ANL-013)', () => {
    const metric = METRICS.find((m) => m.name === MetricName.BookingRequestToAcceptanceConversion)!;
    const end = new Date('2027-05-10T00:00:00.000Z');
    expect(provisional(metric, end, new Date('2027-05-11T23:59:59.000Z'))).toBe(true);
    expect(provisional(metric, end, new Date('2027-05-12T00:00:00.000Z'))).toBe(false);
  });
});
