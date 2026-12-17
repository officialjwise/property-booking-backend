import type { Type } from '@nestjs/common';
import {
  ChargeBasis,
  ErrorCode,
  OccupancyBasis,
  PropertyType,
  PublishCondition,
  RateOverrideKind,
  RatePlanStatus,
  TaxBase,
  TaxMode,
  UnitType,
  VerificationSubjectType,
  asIsoDate,
  asUuid,
  type CreateTaxRuleRequest,
  type StayPriceSnapshot,
  type UpdateAvailabilityRequest,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { CreateHoldUseCase } from '../../src/modules/bookings/application/quote-hold.use-cases';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import {
  CreateUnitUseCase,
  UpdateUnitUseCase,
} from '../../src/modules/properties/application/unit.use-cases';
import {
  GetPublicAvailabilityUseCase,
  GetUnitAvailabilityUseCase,
  UpdateAvailabilityUseCase,
} from '../../src/modules/rates/application/availability.use-cases';
import {
  AddCancellationPolicyVersionUseCase,
  CreateCancellationPolicyUseCase,
  GetCancellationPolicyUseCase,
} from '../../src/modules/rates/application/cancellation-policy.use-cases';
import {
  CreateRatePlanUseCase,
  ExplainNightUseCase,
  UpdateRatePlanUseCase,
} from '../../src/modules/rates/application/rate-plan.use-cases';
import {
  CreateTaxRuleUseCase,
  RetireTaxRuleUseCase,
} from '../../src/modules/rates/application/tax-rule.use-cases';
import { truncateAll } from '../database-harness';
import { DWELLING, publish, readyListing } from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  CLEANING,
  FLEXIBLE_POLICY,
  NIGHTLY,
  STAY_START,
  acceptedStay,
  availableByDate,
  bookHold,
  financeOf,
  holdStay,
  localDay,
  openNights,
  planRequest,
  poolWorld,
  quoteStay,
  shortStayListing,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';
import { approve, submittedCase } from '../support/verification-flows';

/**
 * Rates and availability through the use-cases, against the real schema:
 * cancellation policies and their versions, rate plans and what decides a
 * night's amount, taxes, the calendar and its restrictions, the horizon,
 * what the public may see, and the publish gate's short-stay condition.
 *
 * `day(n)` is the property's calendar date n days after today. Today, on
 * the harness clock, is Monday 1 March 2027 in Accra.
 */
describe('rates and availability (RATE-001 to RATE-034, BOOK-007, BOOK-008, PROP-018)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let owner: UserSubject;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const day = (days: number) => localDay(harness, days);
  const lineAmounts = (snapshot: StayPriceSnapshot) =>
    snapshot.lines.map((line) => [line.code, line.amount.amountMinor]);

  /** Opens (by default) every date of `[from, until)` on the unit, as `who`. */
  const calendar = (
    who: UserSubject,
    unitId: string,
    from: number,
    until: number,
    changes: Partial<UpdateAvailabilityRequest> = {},
  ) =>
    use(UpdateAvailabilityUseCase).execute(who, unitId, {
      from: asIsoDate(day(from)),
      until: asIsoDate(day(until)),
      open: true,
      minStay: null,
      maxStay: null,
      closedToArrival: false,
      closedToDeparture: false,
      ...changes,
    });

  beforeAll(async () => {
    harness = await bootApplication(STAY_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    guest = await world.guest.subject();
    owner = await world.owner.subject();
  });

  describe('cancellation policies (BOOK-007, BOOK-008)', () => {
    it('changes a policy only by adding a version; a quote keeps the version it captured', async () => {
      const before = await quoteStay(harness, guest, world.listingId, day(20), day(23));
      expect(before.snapshot.cancellationPolicy).toMatchObject({
        id: world.policyId,
        version: 1,
        text: FLEXIBLE_POLICY.text,
      });

      const stricter = {
        text: 'Cancel at least 30 days before arrival for a full refund. After that nothing is refunded.',
        tiers: [{ daysBeforeArrival: 30, refundPercent: 100 }],
      };
      const second = await use(AddCancellationPolicyVersionUseCase).execute(
        owner,
        world.policyId,
        stricter,
      );
      expect(second).toMatchObject({ policyId: world.policyId, version: 2, name: 'Flexible' });
      expect(await use(GetCancellationPolicyUseCase).execute(owner, world.policyId)).toMatchObject({
        version: 2,
        wording: stricter.text,
      });

      const after = await quoteStay(harness, guest, world.listingId, day(20), day(23));
      expect(after.snapshot.cancellationPolicy).toMatchObject({
        version: 2,
        text: stricter.text,
        tiers: stricter.tiers,
      });
      const [kept] = await harness.dataSource.query<Array<{ snapshot: StayPriceSnapshot }>>(
        `SELECT snapshot FROM stay_quotes WHERE id = $1`,
        [before.id],
      );
      expect(kept!.snapshot.cancellationPolicy).toMatchObject({
        version: 1,
        text: FLEXIBLE_POLICY.text,
        tiers: FLEXIBLE_POLICY.tiers,
      });
    });

    it('refuses tiers that repeat a day, or refund more as arrival nears', async () => {
      const create = (tiers: Array<{ daysBeforeArrival: number; refundPercent: number }>) =>
        use(CreateCancellationPolicyUseCase).execute(owner, world.ownerOrganization, {
          name: 'Odd',
          text: 'Odd terms.',
          tiers,
        });
      await expect(
        create([
          { daysBeforeArrival: 3, refundPercent: 100 },
          { daysBeforeArrival: 14, refundPercent: 50 },
        ]),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await expect(
        create([
          { daysBeforeArrival: 7, refundPercent: 100 },
          { daysBeforeArrival: 7, refundPercent: 50 },
        ]),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });

    it('keeps a policy inside its organization: another can neither write it, read it nor price with it', async () => {
      const agent = await world.agent.subject();
      await expect(
        use(CreateCancellationPolicyUseCase).execute(
          agent,
          world.ownerOrganization,
          FLEXIBLE_POLICY,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      await expect(
        use(GetCancellationPolicyUseCase).execute(agent, world.policyId),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

      // The agency's own policy cannot price the owner's unit.
      const agencyPolicy = await use(CreateCancellationPolicyUseCase).execute(
        agent,
        world.agency,
        FLEXIBLE_POLICY,
      );
      const pool = await poolWorld(harness, world, 2);
      await expect(
        use(CreateRatePlanUseCase).execute(
          owner,
          pool.unitId,
          planRequest(harness, agencyPolicy.policyId, {
            name: 'Borrowed policy',
            activeFrom: asIsoDate(day(200)),
          }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ field: 'cancellationPolicyId', rule: 'exists' }],
      });
    });
  });

  describe('rate plans (RATE-001 to RATE-010, RATE-012)', () => {
    it('lets one active plan price a night (RATE-002): a second over the same nights is refused, one after the first ends is not', async () => {
      const create = (changes: Parameters<typeof planRequest>[2]) =>
        use(CreateRatePlanUseCase).execute(
          owner,
          world.dwellingUnitId,
          planRequest(harness, world.policyId, changes),
        );
      await expect(
        create({ name: 'Overlapping', activeFrom: asIsoDate(day(30)) }),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

      await use(UpdateRatePlanUseCase).execute(owner, world.ratePlanId, {
        expectedVersion: 1,
        activeUntil: asIsoDate(day(30)),
      });
      const later = await create({
        name: 'From day 30',
        baseAmountMinor: 500_00,
        activeFrom: asIsoDate(day(30)),
      });

      expect(
        (await quoteStay(harness, guest, world.listingId, day(27), day(30))).snapshot,
      ).toMatchObject({
        ratePlan: { id: world.ratePlanId, version: 2 },
        total: { amountMinor: 3 * NIGHTLY + CLEANING },
      });
      expect(
        (await quoteStay(harness, guest, world.listingId, day(30), day(33))).snapshot,
      ).toMatchObject({
        ratePlan: { id: later.id, version: 1 },
        total: { amountMinor: 3 * 500_00 + CLEANING },
      });
      // A stay across the change would be priced by two plans: it is not sold.
      await expect(
        quoteStay(harness, guest, world.listingId, day(28), day(31)),
      ).rejects.toMatchObject({ code: ErrorCode.NO_ACTIVE_RATE_PLAN });
    });

    it('changes a plan only against the version read, and moves nothing already quoted, held or booked (RATE-007, RATE-008)', async () => {
      const original = 3 * NIGHTLY + CLEANING;
      const booked = await acceptedStay(
        harness,
        guest,
        await world.agent.subject(),
        world.listingId,
        day(10),
        day(13),
      );
      const quoted = await quoteStay(harness, guest, world.listingId, day(20), day(23));
      const held = await holdStay(harness, guest, world.listingId, day(30), day(33));

      const update = use(UpdateRatePlanUseCase);
      expect(
        await update.execute(owner, world.ratePlanId, {
          expectedVersion: 1,
          baseAmountMinor: 500_00,
        }),
      ).toMatchObject({ version: 2, baseAmountMinor: '50000' });
      await expect(
        update.execute(owner, world.ratePlanId, { expectedVersion: 1, name: 'A late editor' }),
      ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });

      expect(
        (await quoteStay(harness, guest, world.listingId, day(40), day(43))).snapshot,
      ).toMatchObject({ ratePlan: { version: 2 }, total: { amountMinor: 3 * 500_00 + CLEANING } });

      // The hold books at the price it was quoted, under version 1.
      const fromHold = await bookHold(harness, guest, held.id);
      expect(fromHold.booking.totalMinor).toBe(String(original));
      expect(fromHold.booking.priceSnapshot.ratePlan.version).toBe(1);
      const rows = await harness.dataSource.query<
        Array<{ total_minor: string; plan_version: number }>
      >(
        `SELECT total_minor::text, (snapshot->'ratePlan'->>'version')::int AS plan_version
           FROM stay_quotes WHERE id = $1
         UNION ALL
         SELECT total_minor::text, (price_snapshot->'ratePlan'->>'version')::int
           FROM bookings WHERE id = $2`,
        [quoted.id, booked.booking.id],
      );
      expect(rows).toEqual([
        { total_minor: String(original), plan_version: 1 },
        { total_minor: String(original), plan_version: 1 },
      ]);

      // Retired, it prices nothing more and never changes again.
      expect(
        await update.execute(owner, world.ratePlanId, {
          expectedVersion: 2,
          status: RatePlanStatus.Retired,
        }),
      ).toMatchObject({ version: 3, status: RatePlanStatus.Retired });
      await expect(
        quoteStay(harness, guest, world.listingId, day(50), day(52)),
      ).rejects.toMatchObject({ code: ErrorCode.NO_ACTIVE_RATE_PLAN });
      await expect(
        update.execute(owner, world.ratePlanId, { expectedVersion: 3, name: 'Revived' }),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    });

    it('decides a night most specific first, and explains how (RATE-004 to RATE-006)', async () => {
      // A season from day 10, Fridays and Saturdays dearer, and one Saturday dearer still.
      await use(UpdateRatePlanUseCase).execute(owner, world.ratePlanId, {
        expectedVersion: 1,
        overrides: [
          {
            kind: RateOverrideKind.Season,
            startsOn: asIsoDate(day(10)),
            endsBefore: asIsoDate(day(40)),
            weekdays: null,
            amountMinor: 400_00,
          },
          {
            kind: RateOverrideKind.Weekday,
            startsOn: asIsoDate(day(0)),
            endsBefore: asIsoDate(day(120)),
            weekdays: [5, 6],
            amountMinor: 600_00,
          },
          {
            kind: RateOverrideKind.Date,
            startsOn: asIsoDate(day(12)),
            endsBefore: asIsoDate(day(13)),
            weekdays: null,
            amountMinor: 900_00,
          },
        ],
      });

      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(14));
      expect(
        quote.snapshot.nights.map((night) => [night.date, night.amount.amountMinor, night.source]),
      ).toEqual([
        [day(10), 400_00, 'season'], // Thursday
        [day(11), 600_00, 'weekday'], // Friday
        [day(12), 900_00, 'date'], // Saturday
        [day(13), 400_00, 'season'], // Sunday
      ]);
      expect(quote.snapshot.total.amountMinor).toBe(400_00 + 600_00 + 900_00 + 400_00 + CLEANING);

      const explain = use(ExplainNightUseCase);
      const { night: saturday } = await explain.execute(owner, world.ratePlanId, day(12));
      expect(saturday).toMatchObject({ amountMinor: 900_00, source: 'date', overrideId: '2' });
      expect(saturday.considered).toEqual([
        { id: '0', kind: 'season', covers: true, chosen: false },
        { id: '1', kind: 'weekday', covers: true, chosen: false },
        { id: '2', kind: 'date', covers: true, chosen: true },
      ]);
      const { night: sunday } = await explain.execute(owner, world.ratePlanId, day(13));
      expect(sunday.considered.map((candidate) => [candidate.covers, candidate.chosen])).toEqual([
        [true, true],
        [false, false],
        [false, false],
      ]);
      // How a host prices is the host's: the guest is told there is no such plan.
      await expect(explain.execute(guest, world.ratePlanId, day(12))).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('refuses a plan’s problems all at once', async () => {
      await expect(
        use(CreateRatePlanUseCase).execute(
          owner,
          world.dwellingUnitId,
          planRequest(harness, world.policyId, {
            activeFrom: asIsoDate(day(300)),
            activeUntil: asIsoDate(day(299)),
            overrides: [
              {
                kind: RateOverrideKind.Date,
                startsOn: asIsoDate(day(300)),
                endsBefore: asIsoDate(day(302)),
                weekdays: null,
                amountMinor: 500_00,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [
          { field: 'activeUntil', rule: 'after' },
          { field: 'overrides[0].endsBefore', rule: 'one_night' },
        ],
      });
    });

    it('prices per guest when the plan says so, and refuses more guests than the unit sleeps (RATE-012)', async () => {
      await use(UpdateRatePlanUseCase).execute(owner, world.ratePlanId, {
        expectedVersion: 1,
        status: RatePlanStatus.Retired,
      });
      await use(CreateRatePlanUseCase).execute(
        owner,
        world.dwellingUnitId,
        planRequest(harness, world.policyId, {
          name: 'Per guest',
          baseAmountMinor: 150_00,
          occupancyBasis: OccupancyBasis.PerGuest,
          charges: [
            {
              code: 'linen',
              label: 'Linen',
              basis: ChargeBasis.PerGuestPerNight,
              amountMinor: 10_00,
              basisPoints: null,
            },
          ],
        }),
      );
      const quote = await quoteStay(harness, guest, world.listingId, day(5), day(8), 3);
      expect(lineAmounts(quote.snapshot)).toEqual([
        ['accommodation', 3 * 150_00 * 3],
        ['linen', 3 * 10_00 * 3],
      ]);
      expect(quote.snapshot.total.amountMinor).toBe(3 * 150_00 * 3 + 3 * 10_00 * 3);
      await expect(
        quoteStay(harness, guest, world.listingId, day(5), day(8), 5),
      ).rejects.toMatchObject({ code: ErrorCode.CAPACITY_EXCEEDED });
    });
  });

  describe('taxes (RATE-011, RATE-031)', () => {
    it('adds an additive tax and shows an inclusive one without adding it, by the property’s country and the arrival date', async () => {
      const finance = await (await financeOf(harness)).subject();
      const create = async (input: Omit<CreateTaxRuleRequest, 'activeUntil'>) => {
        // Rules apply in the order they were made: a second apart, so that order is plain.
        harness.clock.advanceSeconds(1);
        return use(CreateTaxRuleUseCase).execute(finance, { ...input, activeUntil: null });
      };
      const from = asIsoDate(day(0));
      const vat = await create({
        countryCode: 'GH',
        name: 'VAT',
        basisPoints: 15_00,
        mode: TaxMode.Inclusive,
        base: TaxBase.Accommodation,
        activeFrom: from,
      });
      const levy = await create({
        countryCode: 'GH',
        name: 'Tourism levy',
        basisPoints: 2_50,
        mode: TaxMode.Additive,
        base: TaxBase.AccommodationAndCharges,
        activeFrom: from,
      });
      await create({
        countryCode: 'NG',
        name: 'Another country’s tax',
        basisPoints: 7_50,
        mode: TaxMode.Additive,
        base: TaxBase.Accommodation,
        activeFrom: from,
      });
      const later = await create({
        countryCode: 'GH',
        name: 'A later levy',
        basisPoints: 1_00,
        mode: TaxMode.Additive,
        base: TaxBase.Accommodation,
        activeFrom: asIsoDate(day(50)),
      });

      const accommodation = 3 * NIGHTLY;
      const first = await quoteStay(harness, guest, world.listingId, day(5), day(8));
      expect(lineAmounts(first.snapshot)).toEqual([
        ['accommodation', accommodation],
        ['cleaning', CLEANING],
        // 2.5% of accommodation and charges.
        [`tax:${levy.id}`, 3_625],
      ]);
      // 15% inside the accommodation: 135,000 × 15 / 115 = 17,608.7, to the nearest unit.
      expect(
        first.snapshot.includedTaxes.map((line) => [line.code, line.amount.amountMinor]),
      ).toEqual([[`tax:${vat.id}`, 17_609]]);
      expect(first.snapshot.total.amountMinor).toBe(accommodation + CLEANING + 3_625);

      // The arrival date decides, for the whole stay.
      const codes = async (arrival: number) =>
        (
          await quoteStay(harness, guest, world.listingId, day(arrival), day(arrival + 3))
        ).snapshot.lines.map((line) => line.code);
      expect(await codes(48)).toEqual(['accommodation', 'cleaning', `tax:${levy.id}`]);
      expect(await codes(50)).toEqual([
        'accommodation',
        'cleaning',
        `tax:${levy.id}`,
        `tax:${later.id}`,
      ]);

      // Ended from a date: a stay arriving on it no longer pays it. A rule ends once.
      const retire = use(RetireTaxRuleUseCase);
      await retire.execute(finance, levy.id, { activeUntil: asIsoDate(day(60)) });
      await expect(
        retire.execute(finance, levy.id, { activeUntil: asIsoDate(day(70)) }),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      expect(await codes(59)).toContain(`tax:${levy.id}`);
      expect(await codes(60)).toEqual(['accommodation', 'cleaning', `tax:${later.id}`]);

      // A price already given keeps the taxes it was given with (RATE-031).
      const [kept] = await harness.dataSource.query<Array<{ snapshot: StayPriceSnapshot }>>(
        `SELECT snapshot FROM stay_quotes WHERE id = $1`,
        [first.id],
      );
      expect(kept!.snapshot).toEqual(first.snapshot);

      // Taxes are the platform's finance staff's to set, never a host's.
      await expect(
        use(CreateTaxRuleUseCase).execute(owner, {
          countryCode: 'GH',
          name: 'A host’s own tax',
          basisPoints: 1_00,
          mode: TaxMode.Additive,
          base: TaxBase.Accommodation,
          activeFrom: from,
          activeUntil: null,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });
  });

  describe('the calendar (RATE-016 to RATE-029)', () => {
    it('never offers a date nobody opened, and opens or closes a range of dates together (RATE-019, RATE-024)', async () => {
      // The world opened day 0 to day 119.
      await expect(
        quoteStay(harness, guest, world.listingId, day(118), day(121)),
      ).rejects.toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });

      const opened = await calendar(owner, world.dwellingUnitId, 120, 130);
      expect(opened.days.map((date) => date.date)).toEqual(
        Array.from({ length: 10 }, (_, index) => day(120 + index)),
      );
      expect(
        opened.days.every((date) => date.maintained && !date.closed && date.availableCount === 1),
      ).toBe(true);
      await quoteStay(harness, guest, world.listingId, day(118), day(121));

      await calendar(owner, world.dwellingUnitId, 124, 126, { open: false });
      await expect(
        quoteStay(harness, guest, world.listingId, day(123), day(127)),
      ).rejects.toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });
      await quoteStay(harness, guest, world.listingId, day(126), day(129));

      // Refused requests change nothing: before today, past the horizon, restrictions that contradict.
      const before = await availableByDate(harness, world.dwellingUnitId);
      await expect(calendar(owner, world.dwellingUnitId, -1, 2)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ field: 'from', rule: 'not_past' }],
      });
      await expect(calendar(owner, world.dwellingUnitId, 700, 735)).rejects.toMatchObject({
        code: ErrorCode.OUTSIDE_BOOKABLE_HORIZON,
      });
      await expect(
        calendar(owner, world.dwellingUnitId, 130, 140, { minStay: 5, maxStay: 2 }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(await availableByDate(harness, world.dwellingUnitId)).toEqual(before);
    });

    it('brings a date to the unit’s capacity only above what is allocated, and changes no date when any is refused (RATE-017, RATE-019, RATE-020)', async () => {
      const pool = await poolWorld(harness, world, 3);
      await holdStay(harness, guest, pool.listingId, day(118), day(120));
      await holdStay(harness, guest, pool.listingId, day(118), day(120));
      expect((await availableByDate(harness, pool.unitId)).get(day(118))).toEqual({
        available: 1,
        capacity: 3,
      });

      // Two rooms are held: the pool cannot shrink to one under them. The
      // new dates in the same request are not created either.
      await use(UpdateUnitUseCase).execute(owner, pool.unitId, { capacity: 1 });
      const before = await availableByDate(harness, pool.unitId);
      await expect(calendar(owner, pool.unitId, 118, 125)).rejects.toMatchObject({
        code: ErrorCode.CAPACITY_EXCEEDED,
      });
      expect(await availableByDate(harness, pool.unitId)).toEqual(before);
      expect(before.has(day(120))).toBe(false);

      // Closing keeps every allocation and sells nothing more.
      await calendar(owner, pool.unitId, 118, 120, { open: false });
      expect((await availableByDate(harness, pool.unitId)).get(day(118))).toEqual({
        available: 1,
        capacity: 3,
      });
      await expect(
        quoteStay(harness, guest, pool.listingId, day(118), day(120)),
      ).rejects.toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });

      // A date opened now takes the unit's capacity as it is now.
      await calendar(owner, pool.unitId, 120, 125);
      expect((await availableByDate(harness, pool.unitId)).get(day(120))).toEqual({
        available: 1,
        capacity: 1,
      });
    });

    it('reads stay restrictions from the arrival date and closed-to-departure from the departure date (RATE-026 to RATE-029)', async () => {
      await calendar(owner, world.dwellingUnitId, 30, 31, { minStay: 3, maxStay: 5 });
      await calendar(owner, world.dwellingUnitId, 40, 41, { closedToArrival: true });
      await calendar(owner, world.dwellingUnitId, 45, 46, { closedToDeparture: true });
      await calendar(owner, world.dwellingUnitId, 50, 51, { minStay: 4, closedToArrival: true });
      const stay = (arrival: number, departure: number) =>
        quoteStay(harness, guest, world.listingId, day(arrival), day(departure));
      const restricted = (rules: Array<[string, string]>) => ({
        code: ErrorCode.RESTRICTION_VIOLATED,
        details: rules.map(([field, rule]) => ({ field, rule })),
      });

      await expect(stay(30, 32)).rejects.toMatchObject(restricted([['arrival', 'minimum_stay']]));
      await expect(stay(30, 36)).rejects.toMatchObject(restricted([['arrival', 'maximum_stay']]));
      await stay(30, 33);
      // Arriving the day before, the stay crosses day 30 and its rules do not apply.
      await stay(29, 31);

      await expect(stay(40, 42)).rejects.toMatchObject(
        restricted([['arrival', 'closed_to_arrival']]),
      );
      await stay(39, 42);
      await expect(stay(43, 45)).rejects.toMatchObject(
        restricted([['departure', 'closed_to_departure']]),
      );
      await stay(43, 46);
      // Every reason, never only the first.
      await expect(stay(50, 52)).rejects.toMatchObject(
        restricted([
          ['arrival', 'minimum_stay'],
          ['arrival', 'closed_to_arrival'],
        ]),
      );
    });

    it('holds a quote to the restrictions as they stand when it is held (BOOK-009)', async () => {
      const quote = await quoteStay(harness, guest, world.listingId, day(60), day(62));
      await calendar(owner, world.dwellingUnitId, 60, 61, { minStay: 3 });
      await expect(use(CreateHoldUseCase).execute(guest, quote.id)).rejects.toMatchObject({
        code: ErrorCode.RESTRICTION_VIOLATED,
        details: [{ field: 'arrival', rule: 'minimum_stay' }],
      });
    });

    it('shows anyone whether a date can be had and never why: a host’s block and a sold night read the same (RATE-018, RATE-024)', async () => {
      await acceptedStay(
        harness,
        guest,
        await world.agent.subject(),
        world.listingId,
        day(10),
        day(13),
      );
      await calendar(owner, world.dwellingUnitId, 20, 23, { open: false });

      const publicView = use(GetPublicAvailabilityUseCase);
      const view = await publicView.execute(world.listingId, { from: day(-2), until: day(25) });
      for (const date of view.days) {
        expect(Object.keys(date).sort()).toEqual(['available', 'date', 'unitsLeft']);
        // There is one of this unit, so a count would say nothing a date does not.
        expect(date.unitsLeft).toBeNull();
      }
      expect(view.days.filter((date) => !date.available).map((date) => date.date)).toEqual([
        day(-2),
        day(-1),
        day(10),
        day(11),
        day(12),
        day(20),
        day(21),
        day(22),
      ]);
      // Past what the host opened, nothing is available.
      expect(
        (await publicView.execute(world.listingId, { from: day(118), until: day(122) })).days.map(
          (date) => date.available,
        ),
      ).toEqual([true, true, false, false]);

      // The host sees why.
      const hostView = await use(GetUnitAvailabilityUseCase).execute(owner, world.dwellingUnitId, {
        from: day(10),
        until: day(23),
      });
      const on = (date: string) => hostView.days.find((candidate) => candidate.date === date);
      expect(on(day(10))).toMatchObject({ maintained: true, closed: false, availableCount: 0 });
      expect(on(day(20))).toMatchObject({ maintained: true, closed: true, availableCount: 1 });
      expect(on(day(15))).toMatchObject({ maintained: true, closed: false, availableCount: 1 });
    });

    it('sells as far ahead as the horizon and no further, counted from today on the property’s clock (RATE-023)', async () => {
      // The last night anyone may stay is 730 days ahead.
      await calendar(owner, world.dwellingUnitId, 720, 731);
      await expect(calendar(owner, world.dwellingUnitId, 725, 732)).rejects.toMatchObject({
        code: ErrorCode.OUTSIDE_BOOKABLE_HORIZON,
      });
      await quoteStay(harness, guest, world.listingId, day(727), day(731));
      await expect(
        quoteStay(harness, guest, world.listingId, day(728), day(732)),
      ).rejects.toMatchObject({ code: ErrorCode.OUTSIDE_BOOKABLE_HORIZON });

      // A day later the horizon has moved by a day.
      const lastNight = day(731);
      harness.clock.advanceSeconds(24 * 60 * 60);
      expect(day(730)).toBe(lastNight);
      await calendar(owner, world.dwellingUnitId, 730, 731);
      await quoteStay(harness, guest, world.listingId, day(727), day(731));
    });

    it('lets only the unit’s own organization keep its rates and calendar', async () => {
      const agent = await world.agent.subject();
      for (const who of [agent, guest]) {
        await expect(calendar(who, world.dwellingUnitId, 10, 12)).rejects.toMatchObject({
          code: ErrorCode.NOT_FOUND,
        });
        await expect(
          use(GetUnitAvailabilityUseCase).execute(who, world.dwellingUnitId, {
            from: day(10),
            until: day(12),
          }),
        ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
        await expect(
          use(CreateRatePlanUseCase).execute(
            who,
            world.dwellingUnitId,
            planRequest(harness, world.policyId, { activeFrom: asIsoDate(day(300)) }),
          ),
        ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
        await expect(
          use(UpdateRatePlanUseCase).execute(who, world.ratePlanId, {
            expectedVersion: 1,
            baseAmountMinor: 1_00,
          }),
        ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      }
    });
  });

  describe('the publish gate (PROP-018)', () => {
    it('publishes a short stay only once its unit has an active plan and a date open to sell', async () => {
      const block = await use(CreatePropertyUseCase).execute(owner, world.ownerOrganization, {
        ...DWELLING,
        type: PropertyType.ApartmentBlock,
        address: { ...DWELLING.address, houseNumber: '24' },
      });
      await approve(
        harness,
        world.officer,
        await submittedCase(
          harness,
          world.owner,
          world.ownerOrganization,
          VerificationSubjectType.PropertyAuthority,
          block.id,
        ),
      );
      const room = await use(CreateUnitUseCase).execute(owner, block.id, {
        reference: 'Room 1',
        type: UnitType.Room,
        maxOccupancy: 2,
        capacity: 1,
      });
      const listingId = await readyListing(harness, world, world.moderator, 'owner', {
        ...shortStayListing(room.id, { title: 'A room in the Liberation Road block' }),
        propertyId: asUuid(block.id),
      });
      const unbookable = {
        code: ErrorCode.PUBLISH_GATE_FAILED,
        unmetConditions: [PublishCondition.ShortStayBookable],
      };

      await expect(publish(harness, world.owner, listingId)).rejects.toMatchObject(unbookable);
      await use(CreateRatePlanUseCase).execute(
        owner,
        room.id,
        planRequest(harness, world.policyId),
      );
      await expect(publish(harness, world.owner, listingId)).rejects.toMatchObject(unbookable);
      await calendar(owner, room.id, 0, 30, { open: false });
      await expect(publish(harness, world.owner, listingId)).rejects.toMatchObject(unbookable);

      await openNights(harness, world.owner, room.id, day(0), day(30));
      await publish(harness, world.owner, listingId);
    });
  });
});
