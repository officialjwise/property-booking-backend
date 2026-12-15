import {
  AddressDisplayPolicy,
  ErrorCode,
  ListingIntent,
  ModeratedContentType,
  PartnerFeedChangeKind,
  PartnerFeedField,
  PlatformRole,
  PriceBasis,
  asCurrencyCode,
  type CreateListingRequest,
  type PartnerFeedChange,
  type PartnerFeedListing,
  type PublicListing,
} from '@officialjwise/property-booking-contracts';
import type { EntitySubscriberInterface } from 'typeorm';
import { viewer } from '../support/advertising-flows';
import { ListingFeeLapseJob } from '../../src/modules/fees/application/fee-publication';
import { OrganizationEntitlements } from '../../src/modules/fees/application/subscriptions/entitlements';
import {
  CreateListingUseCase,
  SubmitListingUseCase,
  WithdrawListingUseCase,
} from '../../src/modules/listings/application/listing.use-cases';
import {
  ClaimListingReviewUseCase,
  DecideListingReviewUseCase,
} from '../../src/modules/listings/application/review.use-cases';
import { PublishedListingReader } from '../../src/modules/listings/application/public-listings';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { encodeFeedCursor } from '../../src/modules/partners/application/partner-feed.use-cases';
import { SandboxPaymentGateway } from '../../src/modules/payments/public';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { criteriaFrom } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import {
  DESCRIPTION,
  approvedPhoto,
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  takenDown,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { feeAdministrator, scheduleFee } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire } from '../support/lead-flows';
import { person, staffPerson, type Person } from '../support/organization-flows';
import {
  ALL_FIELDS,
  contractedPartner,
  partnerProfile,
  readFeed,
  syncFeeds,
  wholeFeed,
} from '../support/partner-flows';
import { entitled } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';

type Upsert = Extract<PartnerFeedChange, { change: 'upsert' }>;

/** The dwelling for sale: a sale is priced in total. */
const SALE: Partial<CreateListingRequest> = {
  intent: ListingIntent.Sale,
  price: {
    amount: { amountMinor: 1_500_000_00, currency: asCurrencyCode('GHS') },
    basis: PriceBasis.TotalSalePrice,
  },
};

/** Each change as `[listing, change]`, in the order served. */
const changesOf = (items: readonly PartnerFeedChange[]) =>
  items.map((item) => [item.listingId, item.change]);

const listingsOf = (items: readonly PartnerFeedChange[]): PartnerFeedListing[] =>
  items
    .filter((item): item is Upsert => item.change === PartnerFeedChangeKind.Upsert)
    .map((item) => item.listing);

/**
 * Phase 8 slice 4: the partner feed (PRT-008 to PRT-013; INV-E1 to INV-E3,
 * INV-D4, PROP-035). The registry, credentials and access are proven in
 * `partners.spec.ts`; the switch off, and the channel adapter, in
 * `partner-feed-off.spec.ts`.
 *
 * Every test reads through the use-case the controller calls, so what is
 * asserted is what a partner is served; `partners.e2e-spec.ts` reads the
 * same over HTTP.
 */
describe('the partner feed (PRT-008 to PRT-013, INV-E1 to INV-E3, INV-D4)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld & { readonly moderator: Person; readonly listingId: string };

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const publicView = (listingId = world.listingId) =>
    use(PublishedListingReader).read(harness.dataSource.manager, listingId);
  const feedAccess = async (organizationId = world.ownerOrganization) =>
    (await use(OrganizationEntitlements).of(null, organizationId)).entitlements.feedAccess;
  const changeRows = (partnerId: string) =>
    query<Array<{ listing_id: string; change: string }>>(
      `SELECT listing_id, change FROM partner_feed_changes WHERE partner_id = $1 ORDER BY sequence`,
      [partnerId],
    );
  const publishedListing = async (
    as: 'owner' | 'agency',
    overrides: Parameters<typeof readyListing>[4] = {},
  ): Promise<string> => {
    const listingId = await readyListing(harness, world, world.moderator, as, overrides);
    await publish(harness, as === 'owner' ? world.owner : world.agent, listingId);
    await harness.deliverOutbox();
    return listingId;
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    use(SandboxPaymentGateway).resetSettlement();
    harness.clock.set(START);
    const base = await catalogueWorld(harness);
    const moderator = await moderatorOf(harness);
    const listingId = await readyListing(harness, base, moderator, 'owner');
    await publish(harness, base.owner, listingId);
    await harness.deliverOutbox();
    // The owner's plan grants feed access; the agency's grants nothing.
    await entitled(harness, base.owner, base.ownerOrganization);
    world = { ...base, moderator, listingId };
  });

  /* ===================================================== what is offered */

  describe('what a partner is offered (PRT-008, PRT-011)', () => {
    it('offers only published, gate-passing listings of organizations whose plan grants feed access, within the partner’s intents', async () => {
      // A draft of the owner’s; a sale the partner has no intent for; the agency’s, whose plan grants no feed.
      await readyListing(harness, world, world.moderator, 'owner', SALE);
      const sale = await publishedListing('owner', SALE);
      const agencys = await publishedListing('agency');
      expect(await feedAccess(world.agency)).toBe(false);
      expect(await publicView(agencys)).not.toBeNull();

      const partner = await contractedPartner(harness, { intents: [ListingIntent.LongTermRent] });
      await syncFeeds(harness);
      expect(changesOf(await wholeFeed(harness, partner.key))).toEqual([
        [world.listingId, 'upsert'],
      ]);
      expect((await changeRows(partner.id)).map((row) => row.listing_id)).toEqual([
        world.listingId,
      ]);

      // A partner whose scope names sales is offered the sale, and nothing of the agency’s.
      const second = await contractedPartner(harness, {
        intents: [ListingIntent.Sale, ListingIntent.LongTermRent],
      });
      await syncFeeds(harness);
      expect(
        changesOf(await wholeFeed(harness, second.key))
          .map(([listingId]) => listingId)
          .sort(),
      ).toEqual([world.listingId, sale].sort());
    });

    it('serves a withdrawal as a delete at the next read, and writes it to the feed at the next sync, once (PRT-011, PRT-012)', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      const first = await readFeed(harness, partner.key);
      expect(changesOf(first.items)).toEqual([[world.listingId, 'upsert']]);

      await use(WithdrawListingUseCase).execute(await world.owner.subject(), world.listingId, {
        reason: 'Let privately.',
      });
      // No job has run: the upsert is read again now, and served as a delete.
      expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
        [world.listingId, 'delete'],
      ]);
      expect(
        (await readFeed(harness, partner.key, { cursor: first.pageInfo.nextCursor })).items,
      ).toEqual([]);

      // The sync writes the delete, explicitly, after the upsert.
      await syncFeeds(harness);
      const after = await readFeed(harness, partner.key, { cursor: first.pageInfo.nextCursor });
      expect(changesOf(after.items)).toEqual([[world.listingId, 'delete']]);
      expect((await changeRows(partner.id)).map((row) => row.change)).toEqual(['upsert', 'delete']);

      // A second run has nothing to add.
      await syncFeeds(harness);
      expect(
        (await readFeed(harness, partner.key, { cursor: after.pageInfo.nextCursor })).items,
      ).toEqual([]);
      expect(await changeRows(partner.id)).toHaveLength(2);
    });

    it('serves a listing taken down by moderation as a delete (PRT-011)', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      const reporter = await person(harness, 'reporter@partners.test');
      await takenDown(
        harness,
        reporter,
        world.moderator,
        ModeratedContentType.Listing,
        world.listingId,
      );
      expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
        [world.listingId, 'delete'],
      ]);
      await syncFeeds(harness);
      expect((await changeRows(partner.id)).map((row) => row.change)).toEqual(['upsert', 'delete']);
    });

    it('serves a listing lapsed for an unpaid listing fee as a delete, before and after the lapse job, while its plan still grants feed access (PRT-011, FEE-012)', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      // The first fee: the published listing has a month to pay.
      await scheduleFee(harness, await feeAdministrator(harness), 150_00);
      await syncFeeds(harness);
      expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
        [world.listingId, 'upsert'],
      ]);

      // The window ends unpaid. The plan’s feed access is untouched; the gate is not.
      harness.clock.set('2027-06-05T09:00:00.000Z');
      expect(await feedAccess()).toBe(true);
      expect(await publicView()).toBeNull();
      expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
        [world.listingId, 'delete'],
      ]);

      await use(ListingFeeLapseJob).run();
      expect(
        await query(`SELECT status, withdrawal_cause FROM listings WHERE id = $1`, [
          world.listingId,
        ]),
      ).toEqual([{ status: 'withdrawn', withdrawal_cause: 'fee_lapsed' }]);
      await syncFeeds(harness);
      expect((await changeRows(partner.id)).map((row) => row.change)).toEqual(['upsert', 'delete']);
    });

    it('stops offering an organization’s listings when its plan’s feed access ends, and the listings stay published, public and in search (ADS-020, CR-001)', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      expect(changesOf(await wholeFeed(harness, partner.key))).toEqual([
        [world.listingId, 'upsert'],
      ]);

      // Nothing renews the plan: its cover and the 14 days of dunning after it end.
      harness.clock.set('2027-07-01T09:00:00.000Z');
      expect(await feedAccess()).toBe(false);
      expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
        [world.listingId, 'delete'],
      ]);
      await syncFeeds(harness);
      expect((await changeRows(partner.id)).map((row) => row.change)).toEqual(['upsert', 'delete']);

      // The listing itself is untouched: a capability ended, not its visibility.
      expect(await query(`SELECT status FROM listings WHERE id = $1`, [world.listingId])).toEqual([
        { status: 'published' },
      ]);
      expect(await publicView()).not.toBeNull();
      const found = await use(SearchListingsUseCase).execute(
        criteriaFrom({ intent: ListingIntent.LongTermRent }),
        { limit: 50 },
        viewer(1),
      );
      expect(found.items.map((item) => item.listingId)).toContain(world.listingId);
    });
  });

  /* ============================================== INV-D4: suspension */

  it('removes a suspended organization’s listings from the feed at the next read, and writes the delete at the next sync (INV-D4)', async () => {
    const partner = await contractedPartner(harness);
    await syncFeeds(harness);
    expect(changesOf(await wholeFeed(harness, partner.key))).toEqual([[world.listingId, 'upsert']]);

    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    await use(SuspendOrganizationUseCase).execute(
      await support.subject(),
      world.ownerOrganization,
      'Suspended for the test',
    );
    // At the read, before any reaction or job: gone from the feed, as from the direct link.
    expect(changesOf((await readFeed(harness, partner.key)).items)).toEqual([
      [world.listingId, 'delete'],
    ]);
    expect(await publicView()).toBeNull();

    await harness.deliverOutbox();
    await syncFeeds(harness);
    expect((await changeRows(partner.id)).map((row) => row.change)).toEqual(['upsert', 'delete']);
    expect(changesOf(await wholeFeed(harness, partner.key))).toEqual([
      [world.listingId, 'delete'],
      [world.listingId, 'delete'],
    ]);
  });

  /* ========================================= PRT-012: the change cursor */

  it('reads incrementally by an opaque cursor, oldest first, resumable from any page, and polls from the end (PRT-012)', async () => {
    const partner = await contractedPartner(harness);
    // Five recorded changes of one listing, in order; each upsert is read again at the read.
    await query(
      `INSERT INTO partner_feed_changes (partner_id, listing_id, change, recorded_at)
       SELECT $1, $2, kind, $3 FROM unnest(ARRAY['upsert', 'delete', 'upsert', 'delete', 'upsert']) AS kind`,
      [partner.id, world.listingId, harness.clock.now()],
    );
    const first = await readFeed(harness, partner.key, { limit: 2 });
    const second = await readFeed(harness, partner.key, {
      limit: 2,
      cursor: first.pageInfo.nextCursor,
    });
    const third = await readFeed(harness, partner.key, {
      limit: 2,
      cursor: second.pageInfo.nextCursor,
    });
    expect([first, second, third].map((page) => page.items.map((item) => item.change))).toEqual([
      ['upsert', 'delete'],
      ['upsert', 'delete'],
      ['upsert'],
    ]);
    expect([first, second, third].map((page) => page.pageInfo.hasNextPage)).toEqual([
      true,
      true,
      false,
    ]);
    const sequences = [first, second, third].flatMap((page) =>
      page.items.map((item) => BigInt(item.sequence)),
    );
    expect(sequences).toEqual([...sequences].sort((a, b) => (a < b ? -1 : 1)));
    expect(new Set(sequences).size).toBe(5);

    // Resumable: the same cursor gives the same page.
    expect(
      await readFeed(harness, partner.key, { limit: 2, cursor: first.pageInfo.nextCursor }),
    ).toEqual(second);
    // At the end, the cursor stays where it is, to poll from.
    const end = await readFeed(harness, partner.key, { cursor: third.pageInfo.nextCursor });
    expect(end).toEqual({
      items: [],
      pageInfo: { nextCursor: third.pageInfo.nextCursor, hasNextPage: false, limit: 20 },
    });
    // A cursor this API did not issue is refused, not read from the start.
    for (const cursor of [
      'not-a-cursor',
      encodeFeedCursor('-1'),
      Buffer.from('{"s":1}').toString('base64url'),
    ]) {
      await expect(readFeed(harness, partner.key, { cursor })).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
  });

  /* ============================================ INV-E1: field-level scope */

  describe('builds every item through the allowlist, from the scope alone (INV-E1, PRT-008, PRT-010)', () => {
    const keys = (value: object | null | undefined) => Object.keys(value ?? {}).sort();

    it('gives exactly the listing id and the scope’s fields, each as the public view has it, at every depth', async () => {
      const full = await contractedPartner(harness);
      const narrow = await contractedPartner(harness, {
        fields: [PartnerFeedField.Title, PartnerFeedField.Price],
      });
      await syncFeeds(harness);
      const view = (await publicView())!;

      const [item] = listingsOf(await wholeFeed(harness, full.key));
      expect(keys(item)).toEqual(['listingId', ...ALL_FIELDS].sort());
      expect(item!.listingId).toBe(world.listingId);
      for (const field of ALL_FIELDS) {
        expect({ field, value: item![field] }).toEqual({ field, value: view[field] });
      }
      expect(keys(item!.price)).toEqual(['amount', 'basis']);
      expect(keys(item!.price!.amount)).toEqual(['amountMinor', 'currency']);
      expect(keys(item!.unit)).toEqual(keys(view.unit));
      expect(keys(item!.location)).toEqual(keys(view.location));
      expect(item!.media!.map(keys)).toEqual(view.media.map(keys));
      // What the view carries beside the catalogue, the organization, is not given.
      expect(JSON.stringify(item)).not.toContain(world.ownerOrganization);

      expect(listingsOf(await wholeFeed(harness, narrow.key))).toEqual([
        { listingId: world.listingId, title: view.title, price: view.price },
      ]);
      // The partner’s own profile names what it holds, and no more.
      expect(await partnerProfile(harness, narrow.key)).toMatchObject({
        partnerId: narrow.id,
        fields: [PartnerFeedField.Title, PartnerFeedField.Price],
      });
    });

    it('gives no column added to a listing, its property, unit, media, organization or a user', async () => {
      const partner = await contractedPartner(harness);
      const tables = [
        'listings',
        'properties',
        'units',
        'media_items',
        'media_variants',
        'organizations',
        'users',
      ];
      try {
        for (const table of tables) {
          await query(
            `ALTER TABLE ${table} ADD COLUMN inv_e1_canary text NOT NULL DEFAULT 'inv-e1-column-${table}'`,
          );
        }
        await syncFeeds(harness);
        const served = await wholeFeed(harness, partner.key);
        expect(changesOf(served)).toEqual([[world.listingId, 'upsert']]);
        expect(JSON.stringify(served)).not.toContain('inv-e1-column');
        expect(keys(listingsOf(served)[0])).toEqual(['listingId', ...ALL_FIELDS].sort());
      } finally {
        for (const table of tables) {
          await query(`ALTER TABLE ${table} DROP COLUMN IF EXISTS inv_e1_canary`);
        }
      }
    });

    it('gives no property added to an entity as it loads', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      // Every entity TypeORM loads gains fields no reviewed code knows of.
      const canary: EntitySubscriberInterface = {
        afterLoad(entity: object) {
          Object.assign(entity, {
            inv_e1_entity: 'inv-e1-entity',
            internalNote: 'inv-e1-entity-note',
            ownerEmail: 'inv-e1-entity@owner.test',
          });
        },
      };
      harness.dataSource.subscribers.push(canary);
      try {
        const served = await wholeFeed(harness, partner.key);
        expect(listingsOf(served)).toHaveLength(1);
        expect(JSON.stringify(served)).not.toContain('inv-e1-entity');
        expect(keys(listingsOf(served)[0])).toEqual(['listingId', ...ALL_FIELDS].sort());
      } finally {
        harness.dataSource.subscribers.splice(harness.dataSource.subscribers.indexOf(canary), 1);
      }
    });

    it('gives no field added to the public view, at any depth', async () => {
      const partner = await contractedPartner(harness);
      await syncFeeds(harness);
      // The one reader every consumer is given: spied on where it lives.
      const reader = use(PublishedListingReader);
      const original = reader.read.bind(reader);
      const spy = vi.spyOn(reader, 'read').mockImplementation(async (manager, listingId) => {
        const view = await original(manager, listingId);
        return view === null ? null : withCanaries(view);
      });
      try {
        const served = await wholeFeed(harness, partner.key);
        expect(spy).toHaveBeenCalled();
        expect(listingsOf(served)).toHaveLength(1);
        expect(JSON.stringify(served)).not.toContain('inv-e1-view');
        expect(keys(listingsOf(served)[0])).toEqual(['listingId', ...ALL_FIELDS].sort());
      } finally {
        spy.mockRestore();
      }
    });
  });

  /* ================================= INV-E2: one partner, its own feed */

  it('keeps each partner to its own changes and its own scope, whatever position it sends (INV-E2, PRT-014)', async () => {
    const sale = await publishedListing('owner', SALE);
    const rents = await contractedPartner(harness, {
      legalName: 'Rentals Portal Ltd',
      intents: [ListingIntent.LongTermRent],
      fields: [PartnerFeedField.Title],
    });
    const sales = await contractedPartner(harness, {
      legalName: 'Sales Portal Ltd',
      intents: [ListingIntent.Sale],
    });
    await syncFeeds(harness);
    expect(changesOf(await wholeFeed(harness, rents.key))).toEqual([[world.listingId, 'upsert']]);
    expect(changesOf(await wholeFeed(harness, sales.key))).toEqual([[sale, 'upsert']]);

    // Every position in the shared numbering, the other partner’s included.
    const positions = await query<Array<{ sequence: string }>>(
      `SELECT sequence::text AS sequence FROM partner_feed_changes ORDER BY sequence`,
    );
    expect(positions.length).toBeGreaterThanOrEqual(2);
    for (const { sequence } of [{ sequence: '0' }, ...positions]) {
      const cursor = encodeFeedCursor(sequence);
      const theirs = await readFeed(harness, rents.key, { cursor });
      for (const item of theirs.items) {
        expect(item.listingId).toBe(world.listingId);
        if (item.change === 'upsert') expect(keys(item.listing)).toEqual(['listingId', 'title']);
      }
      for (const item of (await readFeed(harness, sales.key, { cursor })).items) {
        expect(item.listingId).toBe(sale);
      }
    }
    // Each read was logged against the partner that made it, and no other.
    expect(
      await query(
        `SELECT p.legal_name, count(*)::int AS reads FROM partner_access_log l
           JOIN partners p ON p.id = l.partner_id GROUP BY p.legal_name ORDER BY p.legal_name`,
      ),
    ).toEqual([
      { legal_name: 'Rentals Portal Ltd', reads: positions.length + 2 },
      { legal_name: 'Sales Portal Ltd', reads: positions.length + 2 },
    ]);
    expect(await partnerProfile(harness, rents.key)).toMatchObject({
      partnerId: rents.id,
      legalName: 'Rentals Portal Ltd',
      intents: [ListingIntent.LongTermRent],
    });

    function keys(value: object) {
      return Object.keys(value).sort();
    }
  });

  /* ============================== INV-E3, PRT-009: no personal data */

  it('carries no personal data of a seeker, owner or agent, no lead data or internal note, and no identifier of a person or organization (INV-E3, PRT-009)', async () => {
    const seeker = await person(harness, 'seeker.inv-e3@partners.test');
    await enquire(
      harness,
      seeker,
      world.listingId,
      'Partner canary: is it still free? Call me on +233 20 555 0142.',
    );
    await harness.deliverOutbox();
    // A sale approved with a moderator's note: an internal note about a listing the partner is offered.
    const { listing: noted } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as CreateListingRequest['propertyId'],
        title: 'Three-bedroom house for sale in Airport Residential',
        description: DESCRIPTION,
        ...SALE,
      } as CreateListingRequest,
    );
    await approvedPhoto(harness, world.owner, noted.id);
    await use(SubmitListingUseCase).execute(await world.owner.subject(), noted.id);
    const [review] = await query<Array<{ id: string }>>(
      `SELECT id FROM listing_reviews WHERE listing_id = $1 AND status = 'pending'`,
      [noted.id],
    );
    await use(ClaimListingReviewUseCase).execute(await world.moderator.subject(), review!.id);
    await use(DecideListingReviewUseCase).execute(await world.moderator.subject(), review!.id, {
      outcome: 'approved',
      reason: 'Partner canary: internal note, the seller wants a quick sale.',
    });
    await publish(harness, world.owner, noted.id);
    await harness.deliverOutbox();

    const partner = await contractedPartner(harness);
    await syncFeeds(harness);
    const served = JSON.stringify(await wholeFeed(harness, partner.key));
    expect(served).toContain(world.listingId);
    expect(served).toContain(noted.id);

    const personal = await query<Array<{ value: string }>>(
      `SELECT value FROM (
         SELECT id::text AS value FROM users
         UNION SELECT email FROM users
         UNION SELECT display_name FROM users
         UNION SELECT phone FROM users WHERE phone IS NOT NULL
         UNION SELECT licence_number FROM agent_profiles WHERE licence_number IS NOT NULL
         UNION SELECT id::text FROM organizations
         UNION SELECT message FROM enquiries
         UNION SELECT reason FROM listing_reviews WHERE reason IS NOT NULL
       ) personal WHERE length(value) >= 6`,
    );
    expect(personal.map((row) => row.value)).toEqual(
      expect.arrayContaining([
        seeker.email,
        world.owner.email,
        world.agent.email,
        'Partner canary: internal note, the seller wants a quick sale.',
      ]),
    );
    expect(personal.filter(({ value }) => served.includes(value))).toEqual([]);
    expect(served).not.toContain('+233 20 555 0142');
    expect(served).not.toContain('Partner canary');
  });

  /* ======================= PRT-009, PROP-035: the policy’s precision */

  it('gives each listing’s location at the precision its policy allows, and never the true point where the policy withholds it (PRT-009, PROP-035)', async () => {
    await entitled(harness, world.agent, world.agency);
    const street = await publishedListing('owner', {
      ...SALE,
      addressDisplayPolicy: AddressDisplayPolicy.StreetOnly,
    });
    const full = await publishedListing('agency', {
      addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
    });
    const partner = await contractedPartner(harness);
    await syncFeeds(harness);
    const served = listingsOf(await wholeFeed(harness, partner.key));
    const byId = new Map<string, (typeof served)[number]>(
      served.map((item) => [item.listingId, item]),
    );
    expect([...byId.keys()].sort()).toEqual([world.listingId, street, full].sort());

    const approximate = byId.get(world.listingId)!;
    expect(approximate.location!.precision).toBe(AddressDisplayPolicy.ApproximateArea);
    expect(byId.get(street)!.location!.precision).toBe(AddressDisplayPolicy.StreetOnly);
    expect(byId.get(full)!.location!.precision).toBe(AddressDisplayPolicy.FullAddress);
    for (const withheld of [approximate, byId.get(street)!]) {
      const text = JSON.stringify(withheld);
      expect(text).not.toContain('5.603717');
      expect(text).not.toContain('-0.186964');
      expect(text).not.toContain('GA-183-8164');
      expect(Object.keys(withheld.location!)).not.toContain('coordinates');
      expect(Object.keys(withheld.location!)).not.toContain('address');
      // Each item is what the public view gives, no more.
      expect(withheld.location).toEqual((await publicView(withheld.listingId))!.location);
    }
    expect(JSON.stringify(byId.get(full))).toContain('5.603717');
  });
});

/** The public view with a field added at every depth: what a careless change to it might add. */
function withCanaries(view: PublicListing): PublicListing {
  const tag = (value: object) => ({
    ...value,
    inv_e1_view: 'inv-e1-view',
    secret: 'inv-e1-view-secret',
  });
  const location = view.location;
  const taggedLocation =
    'area' in location
      ? { ...tag(location), area: tag(location.area) }
      : {
          ...tag(location),
          address: tag(location.address),
          coordinates: tag(location.coordinates),
        };
  return {
    ...tag(view),
    price: { ...tag(view.price), amount: tag(view.price.amount) },
    unit:
      view.unit === null
        ? null
        : {
            ...tag(view.unit),
            floorArea: view.unit.floorArea === null ? null : tag(view.unit.floorArea),
          },
    land: view.land === null ? null : tag(view.land),
    location: taggedLocation,
    media: view.media.map(tag),
    ownerEmail: 'inv-e1-view@owner.test',
  } as unknown as PublicListing;
}
