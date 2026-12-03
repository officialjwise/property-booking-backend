import {
  includedPortion,
  percentageOf,
  priceStay,
  resolveNight,
  type NightlyOverride,
  type PlanForPricing,
} from './stay-pricing';
import {
  bookingReference,
  refundOutcome,
  stayProblems,
  tierProblems,
  type CalendarDay,
} from './stay-rules';

const override = (
  partial: Partial<NightlyOverride> & Pick<NightlyOverride, 'id' | 'kind'>,
): NightlyOverride => ({
  startsOn: '2027-01-01',
  endsBefore: '2027-02-01',
  weekdays: null,
  amountMinor: 1,
  position: 0,
  ...partial,
});

const plan = (
  overrides: NightlyOverride[] = [],
  extra: Partial<PlanForPricing> = {},
): PlanForPricing => ({
  id: 'plan',
  version: 1,
  currency: 'GHS',
  baseAmountMinor: 50_000,
  occupancyBasis: 'per_unit',
  overrides,
  charges: [],
  ...extra,
});

describe('a night’s amount (RATE-004, RATE-005)', () => {
  const season = override({ id: 'season', kind: 'season', amountMinor: 60_000, position: 0 });
  // 2027-01-08 is a Friday, ISO weekday 5.
  const weekend = override({
    id: 'weekend',
    kind: 'weekday',
    weekdays: [5, 6],
    amountMinor: 70_000,
    position: 1,
  });
  const newYear = override({
    id: 'day',
    kind: 'date',
    startsOn: '2027-01-08',
    endsBefore: '2027-01-09',
    amountMinor: 90_000,
    position: 2,
  });

  it('takes the base amount where nothing covers the night', () => {
    expect(resolveNight(plan([season]), '2027-03-01')).toMatchObject({
      amountMinor: 50_000,
      source: 'base',
    });
  });

  it('prefers a date to a weekday, a weekday to a season, a season to the base', () => {
    const all = plan([season, weekend, newYear]);
    expect(resolveNight(all, '2027-01-08')).toMatchObject({ amountMinor: 90_000, source: 'date' });
    expect(resolveNight(all, '2027-01-09')).toMatchObject({
      amountMinor: 70_000,
      source: 'weekday',
    });
    expect(resolveNight(all, '2027-01-11')).toMatchObject({
      amountMinor: 60_000,
      source: 'season',
    });
    // The same answer whatever order the overrides are listed in.
    expect(resolveNight(plan([newYear, weekend, season]), '2027-01-08').overrideId).toBe('day');
  });

  it('between two of a kind, the narrower wins, then the one added later', () => {
    const wide = override({ id: 'wide', kind: 'season', amountMinor: 1_000, position: 5 });
    const narrow = override({
      id: 'narrow',
      kind: 'season',
      endsBefore: '2027-01-10',
      amountMinor: 2_000,
      position: 0,
    });
    expect(resolveNight(plan([wide, narrow]), '2027-01-05').overrideId).toBe('narrow');
    const later = override({ id: 'later', kind: 'season', amountMinor: 3_000, position: 9 });
    expect(resolveNight(plan([later, wide]), '2027-01-20').overrideId).toBe('later');
  });

  it('explains itself: every override, whether it covered the night, and which was chosen (RATE-006)', () => {
    expect(resolveNight(plan([season, weekend]), '2027-01-11').considered).toEqual([
      { id: 'season', kind: 'season', covers: true, chosen: true },
      { id: 'weekend', kind: 'weekday', covers: false, chosen: false },
    ]);
  });
});

describe('money (RATE-013)', () => {
  it('rounds a percentage once, half to even, in integers', () => {
    expect(percentageOf(1_005, 1_000)).toBe(100); // 100.5 → 100
    expect(percentageOf(1_015, 1_000)).toBe(102); // 101.5 → 102
    expect(percentageOf(Number.MAX_SAFE_INTEGER, 10_000)).toBe(Number.MAX_SAFE_INTEGER);
    expect(includedPortion(11_500, 1_500)).toBe(1_500);
  });

  it('prices every line on the server, and the lines add up to the total exactly', () => {
    const priced = priceStay(
      plan([], {
        occupancyBasis: 'per_guest',
        baseAmountMinor: 33_333,
        charges: [
          {
            code: 'cleaning',
            label: 'Cleaning',
            basis: 'per_stay',
            amountMinor: 15_000,
            basisPoints: null,
          },
          {
            code: 'linen',
            label: 'Linen',
            basis: 'per_night',
            amountMinor: 1_111,
            basisPoints: null,
          },
          {
            code: 'breakfast',
            label: 'Breakfast',
            basis: 'per_guest_per_night',
            amountMinor: 2_500,
            basisPoints: null,
          },
          {
            code: 'service',
            label: 'Service',
            basis: 'percentage_of_accommodation',
            amountMinor: null,
            basisPoints: 1_250,
          },
        ],
      }),
      { arrival: '2027-01-10', departure: '2027-01-13', guests: 2 },
      [
        {
          id: 'vat',
          name: 'VAT',
          basisPoints: 1_500,
          mode: 'additive',
          base: 'accommodation_and_charges',
        },
        {
          id: 'levy',
          name: 'Tourism levy',
          basisPoints: 100,
          mode: 'inclusive',
          base: 'accommodation',
        },
      ],
    );
    expect(priced.nights.map((night) => night.amountMinor)).toEqual([66_666, 66_666, 66_666]);
    const amounts = Object.fromEntries(priced.lines.map((line) => [line.code, line.amountMinor]));
    expect(amounts).toEqual({
      accommodation: 199_998,
      cleaning: 15_000,
      linen: 3_333,
      breakfast: 15_000,
      service: 25_000, // 24 999.75
      'tax:vat': 38_750, // 15% of 258 331, 38 749.65
    });
    expect(priced.totalMinor).toBe(priced.lines.reduce((sum, line) => sum + line.amountMinor, 0));
    expect(priced.totalMinor).toBe(297_081);
    // Included tax is shown, and never added again.
    expect(priced.includedTaxes).toEqual([
      { kind: 'tax', code: 'tax:levy', label: 'Tourism levy (included)', amountMinor: 1_980 },
    ]);
  });
});

describe('restrictions (RATE-024, RATE-026 to RATE-029)', () => {
  const day = (date: string, extra: Partial<CalendarDay> = {}): [string, CalendarDay] => [
    date,
    {
      date,
      capacity: 1,
      availableCount: 1,
      closed: false,
      minStay: null,
      maxStay: null,
      closedToArrival: false,
      closedToDeparture: false,
      ...extra,
    },
  ];
  const stay = { arrival: '2027-01-10', departure: '2027-01-12' };

  it('finds nothing wrong with an open stay', () => {
    const calendar = new Map([day('2027-01-10'), day('2027-01-11')]);
    expect(stayProblems(calendar, stay, '2027-12-31')).toEqual([]);
  });

  it('treats a night nobody maintains as not offered, and a date past the horizon as beyond it', () => {
    expect(stayProblems(new Map([day('2027-01-10')]), stay, '2027-01-10')).toEqual([
      { code: 'beyond_horizon', date: '2027-01-10' },
      { code: 'not_offered', date: '2027-01-11' },
    ]);
  });

  it('reads minimum, maximum and closed-to-arrival from the arrival, closed-to-departure from the departure', () => {
    const calendar = new Map([
      day('2027-01-10', { minStay: 3, closedToArrival: true }),
      day('2027-01-11', { maxStay: 1, closed: true }),
      day('2027-01-12', { closedToDeparture: true, minStay: 9 }),
    ]);
    expect(stayProblems(calendar, stay, '2027-12-31').map((problem) => problem.code)).toEqual([
      'unavailable',
      'minimum_stay',
      'closed_to_arrival',
      'closed_to_departure',
    ]);
    // Counted elsewhere, under serialization: restrictions still apply, availability is not read.
    expect(
      stayProblems(calendar, stay, '2027-12-31', false).map((problem) => problem.code),
    ).toEqual(['minimum_stay', 'closed_to_arrival', 'closed_to_departure']);
  });
});

describe('the cancellation policy, a pure function of dates, the moment and the amount paid (BOOK-034, BOOK-038)', () => {
  const tiers = [
    { daysBeforeArrival: 1, refundPercent: 50 },
    { daysBeforeArrival: 7, refundPercent: 100 },
  ];

  it('gives each tier its last day on the property’s calendar', () => {
    const outcome = refundOutcome({
      tiers,
      arrival: '2027-01-20',
      timeZone: 'Africa/Accra',
      at: new Date('2027-01-13T10:00:00Z'),
      paidMinor: 100_001,
    });
    expect(outcome).toMatchObject({
      localDate: '2027-01-13',
      daysBeforeArrival: 7,
      tier: { daysBeforeArrival: 7, refundPercent: 100 },
      refundableMinor: 100_001,
      retainedMinor: 0,
    });
    expect(outcome.deadlines).toEqual([
      { tier: tiers[1], lastDay: '2027-01-13' },
      { tier: tiers[0], lastDay: '2027-01-19' },
    ]);
  });

  it('decides on the property’s date, not the server’s: late evening in Honolulu is still the deadline', () => {
    // 09:30 UTC on the 14th is 23:30 on the 13th in Honolulu.
    const at = new Date('2027-01-14T09:30:00Z');
    const honolulu = refundOutcome({
      tiers,
      arrival: '2027-01-20',
      timeZone: 'Pacific/Honolulu',
      at,
      paidMinor: 100_001,
    });
    const tokyo = refundOutcome({
      tiers,
      arrival: '2027-01-20',
      timeZone: 'Asia/Tokyo',
      at,
      paidMinor: 100_001,
    });
    expect(honolulu).toMatchObject({ localDate: '2027-01-13', refundableMinor: 100_001 });
    // The same instant is the 14th in Tokyo: the half-refund tier, rounded once, halves to even.
    expect(tokyo).toMatchObject({
      localDate: '2027-01-14',
      refundableMinor: 50_000,
      retainedMinor: 50_001,
    });
  });

  it('refunds nothing inside the last tier, and refuses tiers that grow as arrival nears', () => {
    expect(
      refundOutcome({
        tiers,
        arrival: '2027-01-20',
        timeZone: 'Africa/Accra',
        at: new Date('2027-01-20T08:00:00Z'),
        paidMinor: 9,
      }),
    ).toMatchObject({ tier: null, refundableMinor: 0, retainedMinor: 9 });
    expect(
      tierProblems([
        { daysBeforeArrival: 7, refundPercent: 50 },
        { daysBeforeArrival: 1, refundPercent: 100 },
      ]),
    ).toEqual(['a refund never grows as arrival nears']);
  });
});

describe('booking references (BOOK-022)', () => {
  it('are two groups of four from an alphabet with nothing to misread', () => {
    const reference = bookingReference(() => Uint8Array.from([0, 1, 18, 31, 32, 255, 100, 200]));
    expect(reference).toBe('01JZ-0Z48');
    expect(reference).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });
});
