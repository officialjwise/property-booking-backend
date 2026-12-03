import type { TestingModule } from '@nestjs/testing';
import {
  AddressDisplayPolicy,
  ErrorCode,
  PlatformRole,
  SearchPlacement,
  type ListingMap,
  type ListingSearchPage,
  type SearchPromotionView,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, FixedClock, type Clock } from '../../src/common/clock/clock';
import { APP_CONFIG } from '../../src/config/app-config';
import { ListingDirectory } from '../../src/modules/listings/application/listing-directory';
import { UpdateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import { staffOverHttp } from '../support/http-trust-flows';
import type { ApplicationHarness } from '../support/identity-harness';
import { seedSearchDocuments } from '../support/search-volume';

/** The secrets of the fixture dwelling: its true point, house number, street and code. */
const SECRETS = ['5.603717', '0.186964', '"14"', 'Liberation', 'GA-183-8164'];

/**
 * Search and the map over HTTP. SEA-001, SEA-009, SEA-014, SEA-019,
 * SEA-021, SEA-023, SEA-028, INV-D7: what a response body carries, and what
 * it refuses.
 */
describe('search over HTTP (SEA-001 to SEA-029)', () => {
  let harness: HttpHarness;
  let application: ApplicationHarness;
  let world: CatalogueWorld;
  let listing: string;

  const http = () => harness.http();
  const search = (query: string) => http().get(api(`/published-listings?${query}`));
  const map = (query: string) => http().get(api(`/published-listing-clusters?${query}`));

  beforeAll(async () => {
    harness = await bootHttp();
    // The catalogue flows drive use-cases, and step a clock to make fresh
    // one-time codes: give them this application, on one fixed clock that
    // every component of it reads.
    const clock = new FixedClock(new Date().toISOString());
    const system = harness.app.get<Clock>(CLOCK);
    vi.spyOn(system, 'now').mockImplementation(() => clock.now());
    vi.spyOn(system, 'nowMs').mockImplementation(() => clock.nowMs());
    application = {
      moduleRef: harness.app as unknown as TestingModule,
      clock,
      dataSource: harness.app.get(DataSource),
      config: harness.app.get(APP_CONFIG),
      mail: harness.mail,
      deliverOutbox: () => harness.deliverOutbox(),
      close: () => harness.close(),
    };
    await harness.reset();
    world = await catalogueWorld(application);
    const moderator = await moderatorOf(application);
    listing = await readyListing(application, world, moderator, 'owner');
    await publish(application, world.owner, listing);
    await harness.deliverOutbox();
  });

  afterAll(async () => {
    await harness.close();
  });

  const policy = async (addressDisplayPolicy: AddressDisplayPolicy): Promise<void> => {
    await harness.app
      .get(UpdateListingUseCase)
      .execute(await world.owner.subject(), listing, { addressDisplayPolicy });
    await harness.deliverOutbox();
  };

  it('is public, and the same with or without a session (SEA-001, SEA-023)', async () => {
    const anonymous = await search('intent=long_term_rent').expect(200);
    const signedIn = await search('intent=long_term_rent')
      .set('Authorization', `Bearer ${world.owner.accessToken}`)
      .expect(200);
    expect(anonymous.body).toEqual(signedIn.body);
    expect((anonymous.body as ListingSearchPage).items.map((item) => item.listingId)).toEqual([
      listing,
    ]);
    expect(anonymous.headers['x-correlation-id']).toBeDefined();
  });

  it.each([
    [AddressDisplayPolicy.ApproximateArea, SECRETS],
    [AddressDisplayPolicy.StreetOnly, SECRETS],
    [AddressDisplayPolicy.FullAddress, ['"14"', 'Liberation', 'GA-183-8164']],
  ])(
    'gives %s only its precision, in the list and on the map (SEA-014, SEA-028, INV-D7)',
    async (displayPolicy, secrets) => {
      await policy(displayPolicy);
      const found = await search('intent=long_term_rent').expect(200);
      const points = await map(
        'intent=long_term_rent&zoom=16&bbox=5.600,-0.190,5.606,-0.184',
      ).expect(200);
      const clusters = await map('intent=long_term_rent&zoom=9&bbox=5.0,-1.0,6.0,0.5').expect(200);
      for (const body of [found.text, points.text, clusters.text]) {
        for (const secret of secrets) {
          expect(body).not.toContain(secret);
        }
        for (const field of [
          'organizationId',
          'titleReference',
          'email',
          'evidence',
          'propertyId',
        ]) {
          expect(body).not.toContain(field);
        }
      }
      const [result] = (found.body as ListingSearchPage).items;
      const [point] = (points.body as ListingMap).points;
      if (displayPolicy === AddressDisplayPolicy.FullAddress) {
        expect(result!.location).toMatchObject({
          coordinates: { latitude: 5.603717, longitude: -0.186964 },
        });
        expect(point!.location).toMatchObject({
          coordinates: { latitude: 5.603717, longitude: -0.186964 },
        });
      } else {
        expect(result!.location).toEqual({
          precision: displayPolicy,
          locality: 'Airport Residential Area',
          administrativeArea: 'Greater Accra',
          country: 'GH',
          area: { latitude: 5.605, longitude: -0.185, radiusMetres: 800 },
        });
        expect(point!.location).toEqual(result!.location);
      }
      // A cluster sits at its grid cell's centre, never at the listing.
      expect((clusters.body as ListingMap).mode).toBe('clusters');
      for (const cluster of (clusters.body as ListingMap).clusters) {
        expect([cluster.latitude, cluster.longitude]).not.toContain(5.603717);
      }
    },
  );

  it('rejects an unknown, malformed or contradictory parameter, never ignoring it (SEA-003, SEA-009)', async () => {
    const refused = async (query: string, field: string): Promise<void> => {
      const response = await search(query).expect(422);
      const { error } = response.body as {
        error: { code: string; details: Array<{ field: string }> };
      };
      expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(error.details).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    };
    await refused('intent=long_term_rent&colour=red', 'colour');
    await refused('q=house', 'intent');
    await refused('intent=sale&intent=long_term_rent', 'intent');
    await refused('intent=long_term_rent&near=north', 'near');
    await refused('intent=long_term_rent&minPrice=100', 'currency');
    await refused('intent=long_term_rent&guests=2', 'guests');
    await refused('intent=long_term_rent&sort=cheapest', 'sort');
    await refused('intent=long_term_rent&cursor=bm90LWEtY3Vyc29y', 'cursor');
    await map('intent=long_term_rent&bbox=4,-3,7,1&zoom=14').expect(422);
    await map('intent=long_term_rent&zoom=12').expect(422);
  });

  it('labels a promoted result in the body, and only platform administrators sell one (SEA-021, SEA-022)', async () => {
    const admin = await staffOverHttp(
      harness,
      'promotions@platform.test',
      PlatformRole.Administrator,
    );
    const period = {
      listingId: listing,
      startsAt: new Date(application.clock.nowMs() - 60_000).toISOString(),
      endsAt: new Date(application.clock.nowMs() + 7 * 86_400_000).toISOString(),
      reason: 'Order 2026-0002.',
    };
    await http()
      .post(api('/admin/search-promotions'))
      .set('Authorization', `Bearer ${world.owner.accessToken}`)
      .send(period)
      .expect(403);
    const created = await http()
      .post(api('/admin/search-promotions'))
      .set('Authorization', admin)
      .send(period)
      .expect(201);
    const promotion = created.body as SearchPromotionView;
    // Nobody else reads or ends one: an organization administrator, even the
    // listing's own, is refused (NFR-026).
    const owner = `Bearer ${world.owner.accessToken}`;
    await http().get(api('/admin/search-promotions')).set('Authorization', owner).expect(403);
    await http()
      .delete(api(`/admin/search-promotions/${promotion.id}`))
      .set('Authorization', owner)
      .expect(403);
    await http().get(api('/admin/search-promotions')).expect(401);
    const listed = await http()
      .get(api('/admin/search-promotions'))
      .set('Authorization', admin)
      .expect(200);
    expect((listed.body as { items: SearchPromotionView[] }).items.map((item) => item.id)).toEqual([
      promotion.id,
    ]);

    const page = await search('intent=long_term_rent&limit=5').expect(200);
    expect(page.text).toContain('"placement":"promoted"');
    expect((page.body as ListingSearchPage).items.map((item) => item.placement)).toEqual([
      SearchPlacement.Promoted,
      SearchPlacement.Organic,
    ]);

    await http()
      .delete(api(`/admin/search-promotions/${promotion.id}`))
      .set('Authorization', admin)
      .expect(204);
    const after = await search('intent=long_term_rent&limit=5').expect(200);
    expect(after.text).not.toContain('"placement":"promoted"');
  });

  it('caps the page size and the reachable depth (SEA-019, SEA-029)', async () => {
    await search('intent=long_term_rent&limit=51').expect(422);
    await search('intent=long_term_rent&limit=50').expect(200);

    // Rows with no listing behind them: let them through the per-listing check.
    const directory = harness.app.get(ListingDirectory);
    const check = vi
      .spyOn(directory, 'publicAmong')
      .mockImplementation((_manager, listingIds) => Promise.resolve(new Set(listingIds)));
    try {
      await seedSearchDocuments(application.dataSource, 1_030, { intent: 'commercial_lease' });
      let reached = 0;
      let cursor: string | null = null;
      let pages = 0;
      do {
        const response = await search(
          `intent=commercial_lease&limit=50${cursor ? `&cursor=${cursor}` : ''}`,
        ).expect(200);
        const body = response.body as ListingSearchPage;
        reached += body.items.length;
        cursor = body.pageInfo.nextCursor;
        pages += 1;
      } while (cursor && pages < 40);
      expect(reached).toBe(1_000);
      expect(cursor).toBeNull();
    } finally {
      check.mockRestore();
    }
  });
});
