import {
  AddressDisplayPolicy,
  ListingIntent,
  ListingOutcome,
  ModeratedContentType,
  PlatformRole,
  SearchPlacement,
  SearchSort,
  type ListingSearchPage,
} from '@officialjwise/property-booking-contracts';
import {
  CompleteListingUseCase,
  PauseListingUseCase,
  UpdateListingUseCase,
  WithdrawListingUseCase,
} from '../../src/modules/listings/application/listing.use-cases';
import { ListingDirectory } from '../../src/modules/listings/application/listing-directory';
import { ListingExpiryJob } from '../../src/modules/listings/application/listing-jobs';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { ListingMapUseCase } from '../../src/modules/search/application/listing-map.use-case';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { CreateSearchPromotionUseCase } from '../../src/modules/search/application/search-promotions.use-cases';
import { criteriaFrom, type RawSearchInput } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  takenDown,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person, staffPerson, type Person } from '../support/organization-flows';
import { seedSearchDocuments } from '../support/search-volume';

/**
 * SEA-018, SEA-021, SEA-022, SEA-025 to SEA-028, NFR-007, INV-D4: what the
 * index holds, when it changes, and how it pages.
 */
describe('search: the index and its integrity (SEA-025 to SEA-028, INV-D4)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let visitor: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const search = (input: Partial<RawSearchInput> = {}, cursor?: string, limit?: number) =>
    use(SearchListingsUseCase).execute(
      criteriaFrom({ intent: ListingIntent.LongTermRent, ...input }),
      { cursor, limit },
    );
  const ids = (page: ListingSearchPage): string[] => page.items.map((item) => item.listingId);
  const indexed = async (): Promise<string[]> =>
    (
      await harness.dataSource.query<Array<{ listing_id: string }>>(
        `SELECT listing_id FROM search_documents ORDER BY listing_id`,
      )
    ).map((row) => row.listing_id);
  const live = async (): Promise<string> => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    await harness.deliverOutbox();
    return listing;
  };

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
    visitor = await person(harness, 'visitor@example.test');
  });

  afterAll(async () => {
    await harness.close();
  });

  it('indexes a listing when publication is delivered, and not before (SEA-026, NFR-007)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    expect(await indexed()).toEqual([]);
    await publish(harness, world.owner, listing);
    // Published, but the event has not been delivered: search has not seen it yet.
    expect(ids(await search())).toEqual([]);
    await harness.deliverOutbox();
    const page = await search();
    expect(ids(page)).toEqual([listing]);
    expect(page.items[0]).toMatchObject({
      placement: SearchPlacement.Organic,
      intent: ListingIntent.LongTermRent,
      stayTotal: null,
      location: {
        precision: AddressDisplayPolicy.ApproximateArea,
        locality: 'Airport Residential Area',
        area: { latitude: 5.605, longitude: -0.185 },
      },
    });
    // The index holds the display point, never the true one (SEA-015, SEA-028).
    const [row] = await harness.dataSource.query<Array<Record<string, string>>>(
      `SELECT display_latitude, display_longitude FROM search_documents`,
    );
    expect(row).toEqual({ display_latitude: '5.605000', display_longitude: '-0.185000' });
    const shown = JSON.stringify(page);
    for (const secret of [
      '5.603717',
      '0.186964',
      'Liberation',
      '"14"',
      'GA-183-8164',
      world.owner.email,
    ]) {
      expect(shown).not.toContain(secret);
    }
  });

  it('finds by full text and by a misspelt locality (SEA-002, SEA-010)', async () => {
    const listing = await live();
    expect(ids(await search({ q: 'house' }))).toEqual([listing]);
    expect(ids(await search({ q: 'bedroom houses' }))).toEqual([listing]);
    expect(ids(await search({ q: 'warehouse' }))).toEqual([]);
    expect(ids(await search({ locality: 'Airprt Residential Aera' }))).toEqual([listing]);
    expect(ids(await search({ locality: 'Tamale' }))).toEqual([]);
    expect(ids(await search({ administrativeArea: 'greater accra', country: 'GH' }))).toEqual([
      listing,
    ]);
  });

  it('follows a revision of a published listing (SEA-026)', async () => {
    const listing = await live();
    await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
      addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
    });
    await harness.deliverOutbox();
    expect((await search()).items[0]?.location).toEqual({
      precision: AddressDisplayPolicy.FullAddress,
      locality: 'Airport Residential Area',
      administrativeArea: 'Greater Accra',
      country: 'GH',
      coordinates: { latitude: 5.603717, longitude: -0.186964 },
    });
  });

  it.each([
    [
      'paused',
      (subject: Awaited<ReturnType<Person['subject']>>, id: string) =>
        harness.moduleRef.get(PauseListingUseCase).execute(subject, id),
    ],
    [
      'withdrawn',
      (subject: Awaited<ReturnType<Person['subject']>>, id: string) =>
        harness.moduleRef
          .get(WithdrawListingUseCase)
          .execute(subject, id, { reason: 'Owner changed plans.' }),
    ],
    [
      'let',
      (subject: Awaited<ReturnType<Person['subject']>>, id: string) =>
        harness.moduleRef
          .get(CompleteListingUseCase)
          .execute(subject, id, { outcome: ListingOutcome.Let }),
    ],
  ])(
    'never returns a listing once it is %s, even before the index hears (SEA-025)',
    async (_state, move) => {
      const listing = await live();
      expect(ids(await search())).toEqual([listing]);
      await move(await world.owner.subject(), listing);
      // The event is still in the outbox and the document still indexed, but
      // the page is checked against the listing's standing as it is served.
      expect(await indexed()).toEqual([listing]);
      expect(ids(await search())).toEqual([]);
      await harness.deliverOutbox();
      expect(await indexed()).toEqual([]);
    },
  );

  it('drops an expired listing (SEA-025)', async () => {
    const listing = await live();
    harness.clock.advanceDays(91);
    await use(ListingExpiryJob).run();
    expect(ids(await search())).toEqual([]);
    await harness.deliverOutbox();
    expect(await indexed()).not.toContain(listing);
  });

  it('purges a listing taken down in the take-down’s own transaction, not on the event cadence (SEA-027)', async () => {
    const listing = await live();
    await takenDown(harness, visitor, moderator, ModeratedContentType.Listing, listing);
    // Nothing delivered: the purge committed with the take-down.
    expect(await indexed()).toEqual([]);
    expect(ids(await search())).toEqual([]);
  });

  it('removes a suspended organization’s listings with the suspension itself (INV-D4)', async () => {
    const listing = await live();
    const staff = await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator]);
    await use(SuspendOrganizationUseCase).execute(
      await staff.subject(),
      world.ownerOrganization,
      'Fraud investigation.',
    );
    expect(await indexed()).toEqual([]);
    expect(ids(await search())).toEqual([]);
    // Redelivered publication events change nothing: the listing is not public.
    await harness.deliverOutbox();
    expect(await indexed()).toEqual([]);
    expect(listing).toBeDefined();
  });

  it('labels a promoted result, caps the share, and leaves organic order alone (SEA-021, SEA-022)', async () => {
    const listing = await live();
    const staff = await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator]);
    const organicBefore = ids(await search());
    await use(CreateSearchPromotionUseCase).execute(await staff.subject(), {
      listingId: listing,
      startsAt: harness.clock.now(),
      endsAt: new Date(harness.clock.now().getTime() + 7 * 86_400_000),
      reason: 'Order 2026-0001.',
    });
    const page = await search({}, undefined, 5);
    expect(page.items.map((item) => [item.listingId, item.placement])).toEqual([
      [listing, SearchPlacement.Promoted],
      [listing, SearchPlacement.Organic],
    ]);
    expect(
      page.items
        .filter((item) => item.placement === SearchPlacement.Organic)
        .map((item) => item.listingId),
    ).toEqual(organicBefore);
    // At most 20% of a page: a page of four has no promoted slot.
    expect((await search({}, undefined, 4)).items.map((item) => item.placement)).toEqual([
      SearchPlacement.Organic,
    ]);
    // A promotion only shows where the listing matches the query.
    expect((await search({ minBedrooms: 5 }, undefined, 5)).items).toEqual([]);
  });

  describe('over the index alone', () => {
    // Synthetic rows have no listing behind them: let every one through the
    // per-listing check, which is not what these cases test.
    beforeEach(() => {
      vi.spyOn(use(ListingDirectory), 'publicAmong').mockImplementation((_manager, listingIds) =>
        Promise.resolve(new Set(listingIds)),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const walk = async (
      input: Partial<RawSearchInput>,
      limit: number,
      midway?: () => Promise<unknown>,
    ): Promise<string[]> => {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await search(input, cursor, limit);
        seen.push(...ids(page));
        cursor = page.pageInfo.nextCursor ?? undefined;
        pages += 1;
        if (pages === 2 && midway) {
          await midway();
        }
      } while (cursor && pages < 100);
      return seen;
    };

    it.each([
      ['relevance', {}],
      ['relevance with text', { q: 'garden' }],
      ['newest', { sort: SearchSort.Newest }],
      ['price ascending', { sort: SearchSort.PriceAscending, currency: 'GHS' }],
      ['price descending', { sort: SearchSort.PriceDescending, currency: 'GHS' }],
      ['distance', { sort: SearchSort.Distance, near: '5.6,-0.2' }],
    ] as const)(
      'pages by %s without repeating or skipping while rows arrive mid-walk (SEA-018)',
      async (_name, input) => {
        await seedSearchDocuments(harness.dataSource, 60, { intent: ListingIntent.LongTermRent });
        // Everything the query matches before anything arrives.
        const before = await walk(input, 7);
        expect(before.length).toBeGreaterThan(14);
        expect(new Set(before).size).toBe(before.length);

        const during = await walk(input, 7, () =>
          seedSearchDocuments(harness.dataSource, 25, {
            intent: ListingIntent.LongTermRent,
            offset: 5_000,
          }),
        );
        // Rows arriving mid-walk may or may not be seen, depending on where
        // they fall; nothing is seen twice, and nothing there all along is missed.
        expect(new Set(during).size).toBe(during.length);
        expect(during).toEqual(expect.arrayContaining(before));
      },
    );

    it.each([
      ['minBedrooms', { minBedrooms: 4 }, 'bedrooms >= 4'],
      ['minBathrooms', { minBathrooms: 3 }, 'bathrooms >= 3'],
      [
        'price in a currency',
        { currency: 'GHS', minPrice: 1_100_00, maxPrice: 1_200_00 },
        "price_currency = 'GHS' AND price_amount_minor BETWEEN 110000 AND 120000",
      ],
      ['property type', { propertyType: ['apartment_block'] }, "property_type = 'apartment_block'"],
      [
        'floor area',
        { minFloorAreaSqm: 100, maxFloorAreaSqm: 200 },
        'floor_area_sqm BETWEEN 100 AND 200',
      ],
      ['administrative area', { administrativeArea: 'ashanti' }, "administrative_area = 'Ashanti'"],
      [
        'viewport',
        { bbox: '5.55,-0.25,5.62,-0.15' },
        'display_latitude BETWEEN 5.55 AND 5.62 AND display_longitude BETWEEN -0.25 AND -0.15',
      ],
    ] as const)(
      'applies the %s filter, exactly (SEA-004, SEA-006, SEA-010)',
      async (_name, input, predicate) => {
        await seedSearchDocuments(harness.dataSource, 300, { intent: ListingIntent.LongTermRent });
        const [row] = await harness.dataSource.query<Array<{ count: string }>>(
          `SELECT count(*)::text AS count FROM search_documents WHERE intent = 'long_term_rent' AND ${predicate}`,
        );
        expect(Number(row!.count)).toBeGreaterThan(0);
        expect(new Set(await walk(input, 50)).size).toBe(Number(row!.count));
      },
    );

    it('applies the land filters, exactly (SEA-007)', async () => {
      await seedSearchDocuments(harness.dataSource, 400, { intent: ListingIntent.Sale });
      const [row] = await harness.dataSource.query<Array<{ count: string }>>(
        `SELECT count(*)::text AS count FROM search_documents
          WHERE property_type = 'land' AND land_parcel_sqm >= 500 AND land_tenure IN ('freehold','customary')`,
      );
      expect(Number(row!.count)).toBeGreaterThan(0);
      const found = await use(SearchListingsUseCase).execute(
        criteriaFrom({
          intent: ListingIntent.Sale,
          minParcelSqm: 500,
          tenure: ['freehold', 'customary'],
        }),
        { limit: 50 },
      );
      expect(found.items).toHaveLength(Number(row!.count));
      expect(found.items.every((item) => item.land !== null && item.bedrooms === null)).toBe(true);
    });

    it('counts on the map exactly what the list returns (SEA-017)', async () => {
      await seedSearchDocuments(harness.dataSource, 300, { intent: ListingIntent.LongTermRent });
      const filters = { minBedrooms: 2, bbox: '5.50,-0.30,5.70,-0.05' };
      const listed = await walk(filters, 50);
      for (const zoom of [8, 11, 13, 14]) {
        const shown = await use(ListingMapUseCase).execute(
          criteriaFrom({ intent: ListingIntent.LongTermRent, ...filters }),
          zoom,
        );
        expect(shown.mode).toBe('clusters');
        expect(shown.clusters.reduce((sum, cluster) => sum + cluster.count, 0)).toBe(listed.length);
      }
    });

    it('reaches no deeper than the cap, however the cursor is passed back (SEA-019, SEA-029)', async () => {
      await seedSearchDocuments(harness.dataSource, 1_030, { intent: ListingIntent.LongTermRent });
      const seen = await walk({}, 50);
      expect(seen).toHaveLength(1_000);
      expect(new Set(seen).size).toBe(1_000);
    });
  });
});
