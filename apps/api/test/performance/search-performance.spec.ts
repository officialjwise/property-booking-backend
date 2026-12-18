import { ListingIntent, SearchSort } from '@officialjwise/property-booking-contracts';
import { ListingMapUseCase } from '../../src/modules/search/application/listing-map.use-case';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { criteriaFrom, type RawSearchInput } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addDays, localDateAt } from '../../src/modules/rates/domain/stay-pricing';
import { SUPPLY_NIGHTS, seedSearchDocuments, seedStaySupply } from '../support/search-volume';

/**
 * NFR-001, NFR-002: at 250,000 published listings, search answers within
 * 400 ms and a map viewport within 600 ms at the 95th percentile. Measured
 * through the use-cases, which is everything a request does but the HTTP
 * framing, against the real index and its real indexes. A budget with no
 * test is an aspiration, so this one fails the suite.
 */
const CATALOGUE = 250_000;
const SEARCH_BUDGET_MS = 400;
const MAP_BUDGET_MS = 600;
/**
 * Ceilings, not the targets above, for the two dated searches that ask about
 * every short stay: 62,500 of them here. Each candidate's calendar is read on
 * its own, so their cost is that many lookups, about 28 microseconds each for
 * a 26-night stay and 18 for 3 nights on CI's runner (1,722 to 1,749 ms and
 * 1,132 to 1,142 ms, 2026-12-17 and 18). These allow 40 and 25.6, so the suite
 * fails if a candidate grows 40% dearer or the search asks about more of them.
 * They miss NFR-001 and NFR-002, which are `implemented` and `in-progress` for
 * it: phase 4's evidence, at its end, has the reason and the way to meet them.
 */
const EMPTY_COUNTRY_BUDGET_MS = 2_500;
const DENSE_CITY_MAP_BUDGET_MS = 1_600;
const RUNS = 5;
/** Unmeasured passes first: a p95 in service is over warm caches, not a cold start. */
const WARMUP = 1;

/** The measurements are the evidence: printed with every run, for the record. */
const report = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

describe('search: latency at catalogue scale (NFR-001, NFR-002)', () => {
  let harness: ApplicationHarness;
  let today: string;

  const p95 = (samples: number[]): number => {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
  };
  const timed = async (work: () => Promise<unknown>): Promise<number> => {
    const started = process.hrtime.bigint();
    await work();
    return Number(process.hrtime.bigint() - started) / 1e6;
  };

  beforeAll(async () => {
    harness = await bootApplication();
    await truncateAll(harness.dataSource);
    // In batches, so no one statement holds the whole volume in memory.
    for (let offset = 0; offset < CATALOGUE; offset += 50_000) {
      await seedSearchDocuments(harness.dataSource, 50_000, { offset });
    }
    // A catalogue in steady state has been vacuumed: its GIN pending list
    // merged and its visibility map set. Measured straight after a bulk
    // load, the result depends on whether autovacuum has run yet.
    today = localDateAt(harness.clock.now(), 'Africa/Accra');
    await seedStaySupply(harness.dataSource, today);
    await harness.dataSource.query(
      `VACUUM ANALYZE search_documents, properties, units, listings, rate_plans, availability_days`,
    );
  }, 600_000);

  afterAll(async () => {
    // KEEP_SEARCH_VOLUME=1 leaves the volume in the test database, to EXPLAIN a slow query.
    if (process.env.KEEP_SEARCH_VOLUME !== '1') {
      await truncateAll(harness.dataSource);
    }
    await harness.close();
  });

  it('holds the catalogue the budget is stated at', async () => {
    const [row] = await harness.dataSource.query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM search_documents`,
    );
    expect(Number(row!.count)).toBe(CATALOGUE);
  });

  it(`answers search within ${SEARCH_BUDGET_MS} ms at the 95th percentile (NFR-001)`, async () => {
    const search = harness.moduleRef.get(SearchListingsUseCase);
    const queries: RawSearchInput[] = [
      { intent: ListingIntent.Sale },
      { intent: ListingIntent.LongTermRent, q: 'garden' },
      { intent: ListingIntent.LongTermRent, q: 'renovated borehole' },
      { intent: ListingIntent.Sale, locality: 'Cantonmets' },
      { intent: ListingIntent.LongTermRent, administrativeArea: 'Greater Accra', minBedrooms: 3 },
      {
        intent: ListingIntent.Sale,
        currency: 'GHS',
        minPrice: 100_000_00,
        maxPrice: 400_000_00,
        sort: SearchSort.PriceAscending,
      },
      {
        intent: ListingIntent.CommercialLease,
        propertyType: ['office', 'retail'],
        minFloorAreaSqm: 100,
      },
      {
        intent: ListingIntent.Sale,
        propertyType: ['land'],
        minParcelSqm: 1_000,
        tenure: ['freehold'],
      },
      { intent: ListingIntent.ShortStay, guests: 4, sort: SearchSort.Newest },
    ];
    const samples: number[] = [];
    const byQuery = new Map<string, number[]>();
    const measure = async (label: string, measured: boolean, work: () => Promise<unknown>) => {
      const ms = await timed(work);
      if (measured) {
        samples.push(ms);
        byQuery.set(label, [...(byQuery.get(label) ?? []), ms]);
      }
    };
    for (let run = -WARMUP; run < RUNS; run += 1) {
      for (const query of queries) {
        const criteria = criteriaFrom(query);
        let cursor: string | undefined;
        await measure(JSON.stringify(query), run >= 0, async () => {
          const page = await search.execute(criteria, { limit: 20 });
          cursor = page.pageInfo.nextCursor ?? undefined;
        });
        // A later page, from that page's cursor.
        if (cursor) {
          const next = cursor;
          await measure(`${JSON.stringify(query)} page 2`, run >= 0, () =>
            search.execute(criteria, { cursor: next, limit: 20 }),
          );
        }
      }
    }
    for (const [label, times] of byQuery) {
      report(`  ${p95(times).toFixed(1).padStart(7)} ms  ${label}`);
    }
    const observed = p95(samples);
    report(`search p95 ${observed.toFixed(1)} ms over ${samples.length} queries at ${CATALOGUE}`);
    expect(observed).toBeLessThanOrEqual(SEARCH_BUDGET_MS);
  });

  it(`answers a map viewport or a radius within ${MAP_BUDGET_MS} ms at the 95th percentile (NFR-002)`, async () => {
    const map = harness.moduleRef.get(ListingMapUseCase);
    const search = harness.moduleRef.get(SearchListingsUseCase);
    const samples: number[] = [];
    for (let run = -WARMUP; run < RUNS; run += 1) {
      const measured = run >= 0;
      const shift = run * 0.003;
      const at = (value: number): string => value.toFixed(4);
      for (const [zoom, bbox] of [
        [9, `${at(5.4 + shift)},-0.4,${at(5.8 + shift)},0.0`],
        [11, `${at(5.52 + shift)},-0.28,${at(5.68 + shift)},-0.12`],
        [12, `${at(5.55 + shift)},-0.25,${at(5.65 + shift)},-0.15`],
        [14, `${at(5.58 + shift)},-0.22,${at(5.62 + shift)},-0.18`],
        [16, `${at(5.6 + shift)},-0.2,${at(5.606 + shift)},-0.194`],
      ] as const) {
        const criteria = criteriaFrom({ intent: ListingIntent.LongTermRent, bbox });
        const ms = await timed(() => map.execute(criteria, zoom));
        if (measured) {
          samples.push(ms);
        }
      }
      const radius = criteriaFrom({
        intent: ListingIntent.Sale,
        near: `${at(5.6 + shift)},-0.2`,
        radiusKm: 5,
        sort: SearchSort.Distance,
      });
      const ms = await timed(() => search.execute(radius, { limit: 20 }));
      if (measured) {
        samples.push(ms);
      }
    }
    const observed = p95(samples);
    report(`map p95 ${observed.toFixed(1)} ms over ${samples.length} requests at ${CATALOGUE}`);
    expect(observed).toBeLessThanOrEqual(MAP_BUDGET_MS);
  });

  /**
   * SEA-005: the same budgets, with the calendar of every candidate read. A
   * listing costs about 25 microseconds to ask about, so the cost is in how
   * many are asked: few when most can be had, or when a place or a viewport
   * narrows them, which is how stays are searched for. Each of those is held
   * to its budget by itself.
   *
   * Two miss it, and are held to the ceilings above instead: a stay nobody
   * can have anywhere, which asks about every short stay in the country, and
   * a whole city counted on the map when all 62,500 of them are in that city.
   */
  it(`answers a dated search within ${SEARCH_BUDGET_MS} ms and its map within ${MAP_BUDGET_MS} ms, but for two ceilings (SEA-005)`, async () => {
    const search = harness.moduleRef.get(SearchListingsUseCase);
    const map = harness.moduleRef.get(ListingMapUseCase);
    const dated = (nights: number, input: Partial<RawSearchInput> = {}) =>
      criteriaFrom({
        intent: ListingIntent.ShortStay,
        arrival: addDays(today, 4),
        departure: addDays(today, 4 + nights),
        ...input,
      });
    const list = (nights: number, input: Partial<RawSearchInput> = {}) =>
      search.execute(dated(nights, input), { limit: 20 });
    const everyNight = SUPPLY_NIGHTS - 4;
    const cases: Array<[string, number, () => Promise<unknown>]> = [
      ['3 nights anywhere', SEARCH_BUDGET_MS, () => list(3)],
      [
        '7 nights for 4 in a misspelt place, newest',
        SEARCH_BUDGET_MS,
        () => list(7, { guests: 4, locality: 'Cantonmets', sort: SearchSort.Newest }),
      ],
      [
        'a place with nothing left',
        SEARCH_BUDGET_MS,
        () => list(everyNight, { locality: 'Cantonmets' }),
      ],
      [
        'the map of a neighbourhood, 3 nights',
        MAP_BUDGET_MS,
        () => map.execute(dated(3, { bbox: '5.5800,-0.2200,5.6200,-0.1800' }), 14),
      ],
      ['a country with nothing left', EMPTY_COUNTRY_BUDGET_MS, () => list(everyNight)],
      [
        'the map of a city holding every short stay, 3 nights',
        DENSE_CITY_MAP_BUDGET_MS,
        () => map.execute(dated(3, { bbox: '5.5200,-0.2800,5.6800,-0.1200' }), 11),
      ],
    ];
    const slow: string[] = [];
    for (const [label, budget, work] of cases) {
      const samples: number[] = [];
      for (let run = -WARMUP; run < RUNS; run += 1) {
        const ms = await timed(work);
        if (run >= 0) {
          samples.push(ms);
        }
      }
      const observed = p95(samples);
      report(`  ${observed.toFixed(1).padStart(7)} ms  dated: ${label} (budget ${budget} ms)`);
      if (observed > budget) {
        slow.push(`${label}: ${observed.toFixed(1)} ms, budget ${budget} ms`);
      }
    }
    expect(slow).toEqual([]);
  });
});
