import { ListingIntent, SearchSort } from '@officialjwise/property-booking-contracts';
import { OrganizationScope } from '../../src/modules/authorization/public';
import {
  GreatCircleGeoStrategy,
  PostgisGeoStrategy,
  type GeoStrategy,
} from '../../src/modules/search/application/geo-strategies';
import {
  D,
  applyCriteria,
  orderBy,
  sortKeys,
} from '../../src/modules/search/application/search-query';
import { haversineMetres } from '../../src/modules/search/domain/geo';
import { criteriaFrom } from '../../src/modules/search/domain/search-criteria';
import { SearchTables } from '../../src/modules/search/infrastructure/search-tables';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { seedSearchDocuments } from '../support/search-volume';

/**
 * SEA-013, ADR-0005: the two geo strategies return the same rows, in the
 * same order, for the same fixture, and both agree with a great-circle
 * distance computed here. Without this, the fallback is a second
 * implementation nobody checks.
 */
describe('search: geo strategy parity (SEA-013)', () => {
  let harness: ApplicationHarness;
  let postgis: boolean;
  let points: Array<{ id: string; latitude: number; longitude: number }>;

  const strategies = (): GeoStrategy[] => [
    new GreatCircleGeoStrategy(),
    ...(postgis ? [new PostgisGeoStrategy()] : []),
  ];

  async function within(strategy: GeoStrategy, near: string, radiusKm: number): Promise<string[]> {
    const criteria = criteriaFrom({
      intent: ListingIntent.LongTermRent,
      near,
      radiusKm,
      sort: SearchSort.Distance,
    });
    const builder = applyCriteria(
      SearchTables.documents.createQueryBuilder(
        harness.dataSource.manager,
        OrganizationScope.forSystem('search-index'),
        D,
      ),
      criteria,
      strategy,
      null,
    );
    const rows = await orderBy(builder, sortKeys(criteria, strategy)).getMany();
    return rows.map((row) => row.listingId);
  }

  beforeAll(async () => {
    harness = await bootApplication();
    await truncateAll(harness.dataSource);
    const [found] = await harness.dataSource.query<Array<{ present: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS present`,
    );
    postgis = found?.present === true;
    await seedSearchDocuments(harness.dataSource, 400, { intent: ListingIntent.LongTermRent });
    points = (
      await harness.dataSource.query<
        Array<{ listing_id: string; display_latitude: string; display_longitude: string }>
      >(`SELECT listing_id, display_latitude, display_longitude FROM search_documents`)
    ).map((row) => ({
      id: row.listing_id,
      latitude: Number(row.display_latitude),
      longitude: Number(row.display_longitude),
    }));
  });

  afterAll(async () => {
    await truncateAll(harness.dataSource);
    await harness.close();
  });

  it('runs against PostGIS wherever CI runs', () => {
    // CI's database image carries PostGIS; a developer's may not. Where it is
    // absent locally, the fallback is still checked against the oracle below.
    if (process.env.CI === 'true') {
      expect(postgis).toBe(true);
    }
  });

  it.each([
    ['5.6000,-0.2000', 1],
    ['5.6000,-0.2000', 3.5],
    ['5.6512,-0.1234', 2],
    ['5.5500,-0.2900', 6],
    ['5.6050,-0.1850', 1.5],
    ['5.6200,-0.1800', 25],
  ])('returns the same rows in the same order around %s within %s km', async (near, radiusKm) => {
    const [latitude, longitude] = near.split(',').map(Number) as [number, number];
    const metres = radiusKm * 1000;
    // The oracle: every fixture point within the radius, nearest first.
    const expected = points
      .map((point) => ({ ...point, distance: haversineMetres({ latitude, longitude }, point) }))
      // Points within a centimetre of the edge would test float noise, not the strategies.
      .filter((point) => Math.abs(point.distance - metres) > 0.01)
      .filter((point) => point.distance <= metres)
      .sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1))
      .map((point) => point.id);
    expect(expected.length).toBeGreaterThan(0);
    const distanceOf = new Map(
      points.map((point) => [point.id, haversineMetres({ latitude, longitude }, point)]),
    );
    for (const strategy of strategies()) {
      const found = (await within(strategy, near, radiusKm)).filter(
        (id) => Math.abs(distanceOf.get(id)! - metres) > 0.01,
      );
      // The same rows, exactly.
      expect({ strategy: strategy.name, ids: [...found].sort() }).toEqual({
        strategy: strategy.name,
        ids: [...expected].sort(),
      });
      // In the same order: nearest first, never going back by more than a
      // millimetre. Points the grid places at mathematically equal distances
      // differ only in floating-point noise, and may fall either way.
      for (let index = 1; index < found.length; index += 1) {
        expect(distanceOf.get(found[index]!)!).toBeGreaterThanOrEqual(
          distanceOf.get(found[index - 1]!)! - 0.001,
        );
      }
    }
  });
});
