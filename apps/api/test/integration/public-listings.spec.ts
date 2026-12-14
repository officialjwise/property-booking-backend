import {
  AddressDisplayPolicy,
  ErrorCode,
  LandTenure,
  ListingIntent,
  ListingStatus,
  ListingWithdrawalCause,
  ModeratedContentType,
  PlatformRole,
  PriceBasis,
  PropertyType,
  PublishCondition,
  VerificationSubjectType,
  asCurrencyCode,
  type PublicListing,
} from '@officialjwise/property-booking-contracts';
import { UpdateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import { AddressReleaseGrounds } from '../../src/modules/listings/application/publication-conditions';
import {
  GetPublishedListingUseCase,
  ReleasePreciseAddressUseCase,
} from '../../src/modules/listings/application/public-listings';
import { ListingReviewQueueUseCase } from '../../src/modules/listings/application/review.use-cases';
import { ServeMediaVariantUseCase } from '../../src/modules/media/application/media.use-cases';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import { presentPublicStorefront } from '../../src/modules/storefronts/api/presenters';
import {
  GetPublicStorefrontUseCase,
  ListStorefrontListingsUseCase,
} from '../../src/modules/storefronts/application/public-storefront.use-cases';
import { truncateAll } from '../database-harness';
import {
  DWELLING,
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  takenDown,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire } from '../support/lead-flows';
import { person, staffPerson, type Person } from '../support/organization-flows';
import { liveStorefront } from '../support/storefront-flows';
import { approve, submittedCase } from '../support/verification-flows';

/** PROP-034 to PROP-037, INV-D4, INV-D7, TRU-029: what the public sees of a listing, and when. */
describe('published listings: address privacy and visibility (PROP-034 to PROP-037, INV-D4, INV-D7)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let visitor: Person;
  const released = new Set<string>();

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const read = (listingId: string): Promise<PublicListing> =>
    use(GetPublishedListingUseCase).execute(listingId);
  const status = async (listingId: string) =>
    (
      await query<Array<{ status: string; withdrawal_cause: string | null }>>(
        `SELECT status, withdrawal_cause FROM listings WHERE id = $1`,
        [listingId],
      )
    )[0]!;

  beforeAll(async () => {
    harness = await bootApplication();
    // A stand-in for phase 5's accepted viewings: grants only what a test adds.
    use(AddressReleaseGrounds).provide((_manager, request) =>
      Promise.resolve(
        released.has(`${request.listingId}:${request.userId}`)
          ? { type: 'accepted_viewing' as const, id: '7d1f2b9e-0b43-4b8e-9a52-5f8f2b9c1a11' }
          : null,
      ),
    );
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    released.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
    visitor = await person(harness, 'visitor@example.test');
  });

  afterAll(async () => {
    await harness.close();
  });

  it('gives each display policy only its precision, in what is serialised (PROP-034, PROP-035)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);

    // Residential supply defaults to the approximate area.
    const approximate = await read(listing);
    expect(approximate.location.precision).toBe(AddressDisplayPolicy.ApproximateArea);
    const shown = JSON.stringify(approximate);
    for (const secret of ['5.603717', '0.186964', 'Liberation', '"14"', 'GA-183-8164']) {
      expect(shown).not.toContain(secret);
    }
    expect(approximate.location).toMatchObject({
      locality: 'Airport Residential Area',
      area: { latitude: 5.605, longitude: -0.185 },
    });

    await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
      addressDisplayPolicy: AddressDisplayPolicy.StreetOnly,
    });
    const street = await read(listing);
    const streetShown = JSON.stringify(street);
    expect(street.location).toMatchObject({
      precision: 'street_only',
      streetLine: 'Liberation Road',
    });
    for (const secret of ['5.603717', '0.186964', '"14"', 'GA-183-8164']) {
      expect(streetShown).not.toContain(secret);
    }

    await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
      addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
    });
    expect((await read(listing)).location).toMatchObject({
      precision: 'full_address',
      address: { houseNumber: '14', streetLine: 'Liberation Road' },
      coordinates: { latitude: 5.603717, longitude: -0.186964 },
    });
  });

  it('never shows a land title reference publicly (PROP-008, INV-D7)', async () => {
    const land = await use(CreatePropertyUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        ...DWELLING,
        type: PropertyType.Land,
        land: {
          parcelSizeSqm: 650,
          tenure: LandTenure.Leasehold,
          titleReference: 'GA-T-2019/4421',
        },
      },
    );
    const ownership = await submittedCase(
      harness,
      world.owner,
      world.ownerOrganization,
      VerificationSubjectType.PropertyAuthority,
      land.id,
    );
    await approve(harness, world.officer, ownership);
    const listing = await readyListing(harness, world, moderator, 'owner', {
      propertyId: land.id as never,
      intent: ListingIntent.Sale,
      unitId: null,
      price: {
        amount: { amountMinor: 95_000_000_00, currency: asCurrencyCode('GHS') },
        basis: PriceBasis.TotalSalePrice,
      },
      addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
    });
    await publish(harness, world.owner, listing);
    const shown = JSON.stringify(await read(listing));
    expect(shown).not.toContain('GA-T-2019/4421');
    expect(shown).not.toContain('titleReference');
    // PROP-008 keeps the title reference private, and only it: parcel size
    // and tenure are what a land listing shows (phase 4, SEA-007). The land
    // block holds exactly those two fields.
    expect((await read(listing)).land).toEqual({ parcelSizeSqm: 650, tenure: 'leasehold' });
  });

  it('lets a storefront show its listings only as the listings themselves are shown, and nothing private (ADS-001, PROP-008, INV-D7)', async () => {
    // A storefront is a public surface: the same address precision, no
    // title reference, no evidence, no one's personal data.
    const land = await use(CreatePropertyUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        ...DWELLING,
        type: PropertyType.Land,
        land: {
          parcelSizeSqm: 650,
          tenure: LandTenure.Leasehold,
          titleReference: 'GA-T-2019/4421',
        },
      },
    );
    const ownership = await submittedCase(
      harness,
      world.owner,
      world.ownerOrganization,
      VerificationSubjectType.PropertyAuthority,
      land.id,
    );
    await approve(harness, world.officer, ownership);
    const landListing = await readyListing(harness, world, moderator, 'owner', {
      propertyId: land.id as never,
      intent: ListingIntent.Sale,
      unitId: null,
      price: {
        amount: { amountMinor: 95_000_000_00, currency: asCurrencyCode('GHS') },
        basis: PriceBasis.TotalSalePrice,
      },
      addressDisplayPolicy: AddressDisplayPolicy.ApproximateArea,
    });
    await publish(harness, world.owner, landListing);
    const rent = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, rent);
    await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
    const seeker = await person(harness, 'seeker@public.test');
    await enquire(harness, seeker, rent, 'Could I see it on Saturday? Call me on 024 555 0199.');

    const page = await use(ListStorefrontListingsUseCase).execute('mensah', {});
    expect(page.items.map((listing) => listing.id).sort()).toEqual([landListing, rent].sort());
    for (const listing of page.items) {
      // Exactly what the listing's own public read gives, at its precision.
      expect(listing).toEqual(await read(listing.id));
      expect(listing.location.precision).toBe(AddressDisplayPolicy.ApproximateArea);
    }
    const evidence = await query<Array<{ id: string; storage_key: string }>>(
      `SELECT id, storage_key FROM verification_evidence`,
    );
    const shown = JSON.stringify([
      presentPublicStorefront(await use(GetPublicStorefrontUseCase).execute('mensah')),
      page,
    ]);
    for (const secret of [
      // Precise location.
      '5.603717',
      '0.186964',
      'Liberation',
      '"14"',
      'GA-183-8164',
      // Title documents.
      'GA-T-2019/4421',
      'titleReference',
      // Identity and verification evidence.
      'Certificate of incorporation',
      ...evidence.flatMap((row) => [row.id, row.storage_key]),
      // A seeker's personal data.
      seeker.userId,
      seeker.email,
      '024 555 0199',
      world.owner.email,
    ]) {
      expect(shown).not.toContain(secret);
    }
    expect(evidence.length).toBeGreaterThan(0);
  });

  it('hides a listing and its photos the moment its organization is suspended, before any reaction (INV-D4)', async () => {
    const listing = await readyListing(harness, world, moderator, 'agency');
    await publish(harness, world.agent, listing);
    const [photo] = await query<Array<{ id: string }>>(
      `SELECT id FROM media_items WHERE listing_id = $1`,
      [listing],
    );
    await expect(read(listing)).resolves.toMatchObject({ id: listing });
    await expect(
      use(ServeMediaVariantUseCase).execute(photo!.id, 'display'),
    ).resolves.toBeDefined();

    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    await use(SuspendOrganizationUseCase).execute(
      await support.subject(),
      world.agency,
      'Investigation',
    );
    // Nothing delivered yet: hidden by the read itself.
    expect((await status(listing)).status).toBe(ListingStatus.Published);
    await expect(read(listing)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(use(ServeMediaVariantUseCase).execute(photo!.id, 'display')).rejects.toMatchObject(
      {
        code: ErrorCode.NOT_FOUND,
      },
    );
    await harness.deliverOutbox();
    expect((await status(listing)).status).toBe(ListingStatus.Withdrawn);
  });

  it('takes a reported listing down at once, withdraws it with the reason, and keeps it out of the gate while down (TRU-029)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    await takenDown(harness, visitor, moderator, ModeratedContentType.Listing, listing);
    await expect(read(listing)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await harness.deliverOutbox();
    expect(await status(listing)).toEqual({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.Moderation,
    });
    await expect(publish(harness, world.owner, listing)).rejects.toMatchObject({
      code: ErrorCode.PUBLISH_GATE_FAILED,
      unmetConditions: [PublishCondition.NotTakenDown],
    });
  });

  it('takes a reported photo down, and its listing out of publication when it was the last (TRU-029)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    const [photo] = await query<Array<{ id: string }>>(
      `SELECT id FROM media_items WHERE listing_id = $1`,
      [listing],
    );
    await takenDown(harness, visitor, moderator, ModeratedContentType.Media, photo!.id);
    await expect(use(ServeMediaVariantUseCase).execute(photo!.id, 'display')).rejects.toMatchObject(
      {
        code: ErrorCode.NOT_FOUND,
      },
    );
    await harness.deliverOutbox();
    expect(await status(listing)).toEqual({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.GateFailure,
    });
  });

  it('releases the precise address only on grounds, and logs every release it makes (PROP-037)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    await expect(
      use(ReleasePreciseAddressUseCase).execute(await visitor.subject(), listing),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(await query<unknown[]>(`SELECT id FROM listing_address_releases`)).toHaveLength(0);

    released.add(`${listing}:${visitor.userId}`);
    const release = await use(ReleasePreciseAddressUseCase).execute(
      await visitor.subject(),
      listing,
    );
    expect(release).toMatchObject({
      address: { houseNumber: '14', streetLine: 'Liberation Road' },
      coordinates: { latitude: 5.603717, longitude: -0.186964 },
      ground: { type: 'accepted_viewing' },
    });
    const [logged] = await query<Array<{ released_to: string; ground_type: string }>>(
      `SELECT released_to, ground_type FROM listing_address_releases WHERE listing_id = $1`,
      [listing],
    );
    expect(logged).toEqual({ released_to: visitor.userId, ground_type: 'accepted_viewing' });
    const [audit] = await query<Array<{ metadata: unknown }>>(
      `SELECT metadata FROM audit_events WHERE action = 'listing.address_released'`,
    );
    expect(JSON.stringify(audit)).not.toMatch(/Liberation|5\.6037/);
  });

  it('shows a moderator the area a listing is in, never its street or coordinates (SRS 3.1)', async () => {
    await readyListing(harness, world, moderator, 'owner', {
      addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
    });
    // A second listing, left waiting in the queue.
    const { CreateListingUseCase, SubmitListingUseCase } =
      await import('../../src/modules/listings/application/listing.use-cases');
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.Sale,
        title: 'Waiting for review',
        addressDisplayPolicy: AddressDisplayPolicy.FullAddress,
      },
    );
    await use(SubmitListingUseCase).execute(await world.owner.subject(), listing.id);
    const page = await use(ListingReviewQueueUseCase).execute(await moderator.subject(), {});
    const item = page.items.find((entry) => entry.listing.id === listing.id)!;
    expect(item.property).toMatchObject({ locality: 'Airport Residential Area' });
    const { presentReviewItem } = await import('../../src/modules/listings/api/presenters');
    const shown = JSON.stringify(presentReviewItem(item));
    for (const secret of ['5.603717', '0.186964', 'Liberation', '"14"', 'GA-183-8164']) {
      expect(shown).not.toContain(secret);
    }
  });
});
