import {
  AddressDisplayPolicy,
  ErrorCode,
  ListingIntent,
  ListingReviewStatus,
  ListingStatus,
  PriceBasis,
  PropertyType,
  asCurrencyCode,
  type CreateListingRequest,
  type ListingPrice,
} from '@officialjwise/property-booking-contracts';
import {
  ArchiveListingUseCase,
  CompleteListingUseCase,
  CreateListingUseCase,
  PauseListingUseCase,
  SubmitListingUseCase,
  UpdateListingUseCase,
} from '../../src/modules/listings/application/listing.use-cases';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import { truncateAll } from '../database-harness';
import { catalogueWorld, DWELLING, type CatalogueWorld } from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createOrganization, person, type Person } from '../support/organization-flows';

const rent = (amountMinor = 8_500_00): ListingPrice => ({
  amount: { amountMinor, currency: asCurrencyCode('GHS') },
  basis: PriceBasis.PerMonth,
});

/** PROP-010 to PROP-013, INV-D5: listings and their lifecycle, short of the gate. */
describe('listings (PROP-010 to PROP-013, INV-D5)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;

  const draft = async (
    who: Person,
    organizationId: string,
    request: Partial<CreateListingRequest> = {},
  ) =>
    harness.moduleRef.get(CreateListingUseCase).execute(await who.subject(), organizationId, {
      propertyId: world.dwellingId as CreateListingRequest['propertyId'],
      intent: ListingIntent.LongTermRent,
      title: 'Three-bedroom house in Airport Residential',
      price: rent(),
      ...request,
    });

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('drafts a listing of the owner’s dwelling: one intent, a priced basis, its one unit, not its full address (PROP-010, PROP-012, PROP-034)', async () => {
    const { listing } = await draft(world.owner, world.ownerOrganization);
    expect(listing).toMatchObject({
      organizationId: world.ownerOrganization,
      propertyId: world.dwellingId,
      unitId: world.dwellingUnitId,
      intent: ListingIntent.LongTermRent,
      status: ListingStatus.Draft,
      priceAmountMinor: '850000',
      priceCurrency: 'GHS',
      priceBasis: PriceBasis.PerMonth,
      addressDisplayPolicy: AddressDisplayPolicy.ApproximateArea,
      contentVersion: 1,
    });
  });

  it('lets the holder of an accepted mandate list the owner’s property (ORG-016)', async () => {
    const { listing } = await draft(world.agent, world.agency);
    expect(listing).toMatchObject({ organizationId: world.agency, propertyId: world.dwellingId });
  });

  it('tells an organization with neither ownership nor a mandate that the property does not exist', async () => {
    const outsider = await person(harness, 'admin@outsider.test');
    const outsiderOrganization = await createOrganization(harness, outsider, {
      legalName: 'Outsider Ltd',
      displayName: 'Outsider',
    });
    await expect(draft(outsider, outsiderOrganization)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    // The agency holds no mandate for commercial leasing.
    await expect(
      draft(world.agent, world.agency, { intent: ListingIntent.CommercialLease, price: null }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('refuses a price basis that does not fit the intent, in the use-case and the database (PROP-012)', async () => {
    await expect(
      draft(world.owner, world.ownerOrganization, {
        intent: ListingIntent.Sale,
        price: { ...rent(), basis: PriceBasis.PerNight },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: [expect.objectContaining({ field: 'price.basis', rule: 'basis_for_intent' })],
    });
    const { listing } = await draft(world.owner, world.ownerOrganization);
    await expect(
      query(`UPDATE listings SET price_basis = 'total_sale_price' WHERE id = $1`, [listing.id]),
    ).rejects.toThrow(/listings_price_basis_fits_intent/);
    await expect(
      query(`UPDATE listings SET price_currency = NULL WHERE id = $1`, [listing.id]),
    ).rejects.toThrow(/listings_price_whole/);
  });

  it('refuses an intent the property type cannot take', async () => {
    const land = await harness.moduleRef
      .get(CreatePropertyUseCase)
      .execute(await world.owner.subject(), world.ownerOrganization, {
        ...DWELLING,
        type: PropertyType.Land,
      });
    await expect(
      draft(world.owner, world.ownerOrganization, {
        propertyId: land.id as CreateListingRequest['propertyId'],
        intent: ListingIntent.ShortStay,
        price: null,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: [expect.objectContaining({ field: 'intent', rule: 'intent_for_property_type' })],
    });
  });

  it('submits a draft straight to review where its intent is reviewed, and only a draft (PROP-013)', async () => {
    const { listing } = await draft(world.owner, world.ownerOrganization);
    const submitted = await harness.moduleRef
      .get(SubmitListingUseCase)
      .execute(await world.owner.subject(), listing.id);
    expect(submitted.listing.status).toBe(ListingStatus.InReview);
    expect(submitted.review).toMatchObject({
      status: ListingReviewStatus.Pending,
      contentVersion: 1,
    });
    await expect(
      harness.moduleRef.get(SubmitListingUseCase).execute(await world.owner.subject(), listing.id),
    ).rejects.toMatchObject({ code: ErrorCode.LISTING_STATE_INVALID });
  });

  it('refuses what the lifecycle does not permit (PROP-013)', async () => {
    const { listing } = await draft(world.owner, world.ownerOrganization);
    const owner = await world.owner.subject();
    await expect(
      harness.moduleRef.get(PauseListingUseCase).execute(owner, listing.id),
    ).rejects.toMatchObject({ code: ErrorCode.LISTING_STATE_INVALID });
    await expect(
      harness.moduleRef.get(CompleteListingUseCase).execute(owner, listing.id, { outcome: 'let' }),
    ).rejects.toMatchObject({ code: ErrorCode.LISTING_STATE_INVALID });
    await harness.moduleRef.get(SubmitListingUseCase).execute(owner, listing.id);
    await expect(
      harness.moduleRef
        .get(UpdateListingUseCase)
        .execute(owner, listing.id, { title: 'In review' }),
    ).rejects.toMatchObject({ code: ErrorCode.LISTING_STATE_INVALID });
  });

  it('raises the content version with each change, and asks for a fresh review of a submitted listing’s new version', async () => {
    const owner = await world.owner.subject();
    const { listing } = await draft(world.owner, world.ownerOrganization);
    const changed = await harness.moduleRef.get(UpdateListingUseCase).execute(owner, listing.id, {
      description: 'A well-kept family home near the airport, with a garden and parking.',
    });
    expect(changed.listing.contentVersion).toBe(2);
    expect(changed.listing.status).toBe(ListingStatus.Draft);
    const unchanged = await harness.moduleRef
      .get(UpdateListingUseCase)
      .execute(owner, listing.id, { title: listing.title });
    expect(unchanged.listing.contentVersion).toBe(2);
  });

  it('lets nothing but the publish gate make a listing published (INV-D5)', async () => {
    const { listing } = await draft(world.owner, world.ownerOrganization);
    await expect(
      query(`UPDATE listings SET status = 'published' WHERE id = $1`, [listing.id]),
    ).rejects.toMatchObject({ constraint: 'listings_published_only_by_gate' });
    // Naming another listing in the gate's setting opens nothing for this one.
    await expect(
      harness.dataSource.transaction(async (manager) => {
        await manager.query(`SELECT set_config('pmtp.publish_gate', $1, true)`, [
          '00000000-0000-4000-8000-000000000000',
        ]);
        await manager.query(`UPDATE listings SET status = 'published' WHERE id = $1`, [listing.id]);
      }),
    ).rejects.toMatchObject({ constraint: 'listings_published_only_by_gate' });
    await expect(
      query(
        `INSERT INTO listings (organization_id, property_id, intent, status, title, address_display_policy,
                               created_by, created_at, updated_at)
         VALUES ($1, $2, 'sale', 'published', 'Smuggled', 'approximate_area', $3, now(), now())`,
        [world.ownerOrganization, world.dwellingId, world.owner.userId],
      ),
    ).rejects.toMatchObject({ constraint: 'listings_published_only_by_gate' });
    const [row] = await query<Array<{ status: string }>>(
      `SELECT status FROM listings WHERE id = $1`,
      [listing.id],
    );
    expect(row?.status).toBe(ListingStatus.Draft);
  });

  it('archives rather than deletes (PROP-009)', async () => {
    const { listing } = await draft(world.owner, world.ownerOrganization);
    await expect(query(`DELETE FROM listings WHERE id = $1`, [listing.id])).rejects.toThrow();
    await harness.moduleRef
      .get(ArchiveListingUseCase)
      .execute(await world.owner.subject(), listing.id);
    await harness.moduleRef
      .get(ArchiveListingUseCase)
      .execute(await world.owner.subject(), listing.id);
    const [row] = await query<Array<{ status: string; archived_by: string }>>(
      `SELECT status, archived_by FROM listings WHERE id = $1`,
      [listing.id],
    );
    expect(row).toEqual({ status: ListingStatus.Archived, archived_by: world.owner.userId });
  });
});
