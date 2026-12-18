import type { Type } from '@nestjs/common';
import {
  ChargeBasis,
  ListingIntent,
  ModeratedContentType,
  RatePlanStatus,
  TaxBase,
  TaxMode,
  asIsoDate,
  type ListingSearchResult,
  type UpdateAvailabilityRequest,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  GetPublicAvailabilityUseCase,
  UpdateAvailabilityUseCase,
} from '../../src/modules/rates/application/availability.use-cases';
import {
  CreateRatePlanUseCase,
  RatePlans,
  UpdateRatePlanUseCase,
} from '../../src/modules/rates/application/rate-plan.use-cases';
import { StayUnits } from '../../src/modules/rates/application/rate-support';
import { StayCheck } from '../../src/modules/rates/application/stay-pricer';
import { StaySearch } from '../../src/modules/rates/application/stay-search';
import { CreateTaxRuleUseCase } from '../../src/modules/rates/application/tax-rule.use-cases';
import { ListingMapUseCase } from '../../src/modules/search/application/listing-map.use-case';
import { SavedListings } from '../../src/modules/search/application/saved-listings.use-cases';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { criteriaFrom, type RawSearchInput } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import { approvedPhoto, takenDown } from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  acceptedStay,
  financeOf,
  holdStay,
  localDay,
  planRequest,
  poolWorld,
  quoteStay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

/**
 * SEA-005: a dated short-stay search returns only what can be had for the
 * whole range, with the stay's total, and says how many are left when few
 * are. `day(n)` is the property's calendar date n days after today.
 */
describe('a dated short-stay search (SEA-005, RATE-018)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let owner: UserSubject;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const day = (days: number) => localDay(harness, days);
  const dated = (from: number, until: number, input: Partial<RawSearchInput> = {}) =>
    criteriaFrom({
      intent: ListingIntent.ShortStay,
      arrival: day(from),
      departure: day(until),
      ...input,
    });
  const search = async (
    from: number,
    until: number,
    input: Partial<RawSearchInput> = {},
  ): Promise<readonly ListingSearchResult[]> =>
    (await use(SearchListingsUseCase).execute(dated(from, until, input), {})).items;
  const found = async (from: number, until: number) =>
    (await search(from, until)).map((item) => item.listingId);
  const calendar = (
    unitId: string,
    from: number,
    until: number,
    changes: Partial<UpdateAvailabilityRequest>,
  ) =>
    use(UpdateAvailabilityUseCase).execute(owner, unitId, {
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
    await harness.deliverOutbox();
    guest = await world.guest.subject();
    owner = await world.owner.subject();
  });

  it('returns a stay only when every night of it can be had, whoever took the night', async () => {
    expect(await found(10, 13)).toEqual([world.listingId]);
    await acceptedStay(
      harness,
      guest,
      await world.agent.subject(),
      world.listingId,
      day(10),
      day(13),
    );
    // Any overlap is out; leaving on the arrival date, and arriving on the
    // departure date, are not overlaps.
    expect(await found(10, 13)).toEqual([]);
    expect(await found(8, 11)).toEqual([]);
    expect(await found(12, 15)).toEqual([]);
    expect(await found(7, 10)).toEqual([world.listingId]);
    expect(await found(13, 15)).toEqual([world.listingId]);
    // A hold takes its nights too, and so does the host.
    await holdStay(harness, guest, world.listingId, day(20), day(22));
    expect(await found(21, 23)).toEqual([]);
    await calendar(world.dwellingUnitId, 30, 31, { open: false });
    expect(await found(29, 32)).toEqual([]);
    // Without dates nothing is asked of the calendar, and nothing is said of it.
    const undated = await use(SearchListingsUseCase).execute(
      criteriaFrom({ intent: ListingIntent.ShortStay }),
      {},
    );
    expect(undated.items).toEqual([
      expect.objectContaining({ listingId: world.listingId, stayTotal: null, unitsLeft: null }),
    ]);
  });

  it('counts the same stays on the map (SEA-017)', async () => {
    const points = async (from: number, until: number, zoom: number) => {
      const map = await use(ListingMapUseCase).execute(
        dated(from, until, { bbox: '5.60,-0.19,5.61,-0.18' }),
        zoom,
      );
      return map.mode === 'points'
        ? map.points.length
        : map.clusters.reduce((sum, cluster) => sum + cluster.count, 0);
    };
    await calendar(world.dwellingUnitId, 30, 31, { open: false });
    for (const zoom of [10, 16]) {
      expect(await points(10, 13, zoom)).toBe(1);
      expect(await points(29, 32, zoom)).toBe(0);
    }
  });

  it('shows the total a quote would, charges and taxes included, for the guests asked about', async () => {
    const finance = await (await financeOf(harness)).subject();
    await use(CreateTaxRuleUseCase).execute(finance, {
      countryCode: 'GH',
      name: 'Tourism levy',
      basisPoints: 100,
      mode: TaxMode.Additive,
      base: TaxBase.AccommodationAndCharges,
      activeFrom: asIsoDate(day(0)),
      activeUntil: null,
    });
    const [three] = await search(10, 13);
    expect(three!.stayTotal).toEqual({
      amountMinor: Math.round((NIGHTLY * 3 + CLEANING) * 1.01),
      currency: 'GHS',
    });
    for (const guests of [1, 4]) {
      const [result] = await search(10, 14, { guests });
      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(14), guests);
      expect(result!.stayTotal).toEqual(quote.snapshot.total);
    }
    // The nightly price stands beside it, unchanged.
    expect(three!.price.amount.amountMinor).toBe(NIGHTLY);
  });

  it('says how many of a pool are left once few are, and nothing of a single unit', async () => {
    const pool = await poolWorld(harness, world, 7);
    await harness.deliverOutbox();
    const left = async (from: number, until: number) =>
      new Map(
        (await search(from, until)).map((item) => [item.listingId as string, item.unitsLeft]),
      );
    const publicDay = async (days: number) =>
      (
        await use(GetPublicAvailabilityUseCase).execute(pool.listingId, {
          from: day(days),
          until: day(days + 1),
        })
      ).days[0];
    // Seven left is plenty: the number is not given away.
    expect(await left(10, 12)).toEqual(
      new Map([
        [world.listingId, null],
        [pool.listingId, null],
      ]),
    );
    expect(await publicDay(10)).toEqual({ date: day(10), available: true, unitsLeft: null });
    for (let taken = 0; taken < 2; taken += 1) {
      await requestStay(harness, guest, pool.listingId, day(10), day(11));
    }
    expect((await left(10, 12)).get(pool.listingId)).toBe(5);
    for (let taken = 0; taken < 4; taken += 1) {
      await requestStay(harness, guest, pool.listingId, day(11), day(12));
    }
    // The fewest over the range decides: three on the second night.
    expect((await left(10, 12)).get(pool.listingId)).toBe(3);
    expect((await left(10, 11)).get(pool.listingId)).toBe(5);
    for (let taken = 0; taken < 2; taken += 1) {
      await requestStay(harness, guest, pool.listingId, day(11), day(12));
    }
    expect((await left(10, 12)).get(pool.listingId)).toBe(1);
    expect(await publicDay(11)).toEqual({ date: day(11), available: true, unitsLeft: 1 });
    await requestStay(harness, guest, pool.listingId, day(11), day(12));
    // Sold out: gone from the search, and the date reads as a blocked one does.
    expect((await left(10, 12)).has(pool.listingId)).toBe(false);
    await calendar(pool.unitId, 40, 41, { open: false });
    const sold = await publicDay(11);
    const blocked = await publicDay(40);
    expect(sold).toEqual({ date: day(11), available: false, unitsLeft: null });
    expect(blocked).toEqual({ date: day(40), available: false, unitsLeft: null });
  });

  it('agrees with the rules a quote is refused by, over every stay of a difficult calendar', async () => {
    const unitId = world.dwellingUnitId;
    await calendar(unitId, 2, 3, { open: false });
    await calendar(unitId, 5, 6, { minStay: 3 });
    await calendar(unitId, 6, 7, { maxStay: 2 });
    await calendar(unitId, 8, 9, { closedToArrival: true });
    await calendar(unitId, 10, 11, { closedToDeparture: true });
    await calendar(unitId, 12, 13, { minStay: 2, maxStay: 3, closedToDeparture: true });
    await holdStay(harness, guest, world.listingId, day(14), day(15));
    // The plan ends inside the calendar, and another begins where it does.
    await use(UpdateRatePlanUseCase).execute(owner, world.ratePlanId, {
      expectedVersion: 1,
      status: RatePlanStatus.Retired,
    });
    await use(CreateRatePlanUseCase).execute(
      owner,
      unitId,
      planRequest(harness, world.policyId, {
        name: 'Until the eighteenth',
        activeUntil: asIsoDate(day(18)),
      }),
    );
    await use(CreateRatePlanUseCase).execute(
      owner,
      unitId,
      planRequest(harness, world.policyId, {
        name: 'From the eighteenth',
        activeFrom: asIsoDate(day(18)),
        charges: [
          {
            code: 'service',
            label: 'Service',
            basis: ChargeBasis.PerNight,
            amountMinor: 1_00,
            basisPoints: null,
          },
        ],
      }),
    );

    const manager = harness.dataSource.manager;
    const unit = use(StayUnits).sellable(await use(StayUnits).get(manager, unitId));
    const now = harness.clock.now();
    const answers = { yes: 0, no: 0 };
    // From yesterday, through every case above, and off the end of the calendar.
    const arrivals = [...Array.from({ length: 22 }, (_, index) => index - 1), 117, 118, 119, 120];
    for (const from of arrivals) {
      for (let nights = 1; nights <= 5; nights += 1) {
        const stay = { arrival: day(from), departure: day(from + nights) };
        const expected =
          stay.arrival >= day(0) &&
          (await use(StayCheck).problems(manager, unit, stay, now, true)).length === 0 &&
          (await use(RatePlans).covering(manager, unit, stay)) !== null;
        const offers = await use(StaySearch).offers(manager, [world.listingId], {
          ...stay,
          guests: 1,
        });
        expect([from, nights, offers.has(world.listingId)]).toEqual([from, nights, expected]);
        answers[expected ? 'yes' : 'no'] += 1;
      }
    }
    // Neither answer was the only one.
    expect(answers.yes).toBeGreaterThan(20);
    expect(answers.no).toBeGreaterThan(20);
  });

  it('keeps the horizon on the property’s clock, not the server’s (RATE-023)', async () => {
    const offered = async (zone: string, at: string, from: string, until: string) => {
      await harness.dataSource.query(`UPDATE properties SET time_zone = $1 WHERE id = $2`, [
        zone,
        world.dwellingId,
      ]);
      harness.clock.set(at);
      return (
        await use(StaySearch).offers(harness.dataSource.manager, [world.listingId], {
          arrival: from,
          departure: until,
          guests: 1,
        })
      ).has(world.listingId);
    };
    // Half past eleven at night in Accra is already tomorrow in Nairobi.
    const late = '2027-03-01T23:30:00.000Z';
    expect(await offered('Africa/Accra', late, '2027-03-01', '2027-03-02')).toBe(true);
    expect(await offered('Africa/Nairobi', late, '2027-03-01', '2027-03-02')).toBe(false);
    expect(await offered('Africa/Nairobi', late, '2027-03-02', '2027-03-03')).toBe(true);
    // The last night anyone may stay is 730 days ahead of today there.
    await harness.dataSource.query(
      `INSERT INTO availability_days (unit_id, date, organization_id, capacity, available_count,
                                      closed, closed_to_arrival, closed_to_departure, updated_at)
       SELECT unit_id, '2029-02-28'::date + n, organization_id, 1, 1, false, false, false, now()
         FROM availability_days, generate_series(0, 1) AS n
        WHERE date = '2027-03-01'`,
    );
    expect(await offered('Africa/Accra', late, '2029-02-28', '2029-03-01')).toBe(true);
    expect(await offered('Africa/Accra', late, '2029-03-01', '2029-03-02')).toBe(false);
    expect(await offered('Africa/Nairobi', late, '2029-03-01', '2029-03-02')).toBe(true);
  });

  it('shows each result by its first approved photograph, and never one taken down', async () => {
    const covers = async () => ({
      searched: (await search(10, 13))[0]!.coverPhotoUrl,
      saved: (await use(SavedListings).list(guest, {})).items[0]!.listing!.coverPhotoUrl,
    });
    await use(SavedListings).save(guest, world.listingId);
    const path = (id: string) => `/api/v1/media/${id}/variants/display`;
    const photos = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM media_items WHERE listing_id = $1 AND status = 'approved'
        ORDER BY position, created_at, id`,
      [world.listingId],
    );
    expect(await covers()).toEqual({ searched: path(photos[0]!.id), saved: path(photos[0]!.id) });
    const second = await approvedPhoto(harness, world.agent, world.listingId);
    expect((await covers()).searched).toBe(path(photos[0]!.id));
    await takenDown(
      harness,
      world.guest,
      world.moderator,
      ModeratedContentType.Media,
      photos[0]!.id,
    );
    // Before the take-down's event has removed it from the listing.
    expect((await covers()).searched).toBe(path(second));
  });
});
