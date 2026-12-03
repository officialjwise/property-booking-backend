import {
  ErrorCode,
  ListingIntent,
  MediaKind,
  MediaStatus,
  PropertyImageStatus,
} from '@officialjwise/property-booking-contracts';
import { CreateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import {
  AddGalleryPhotoUseCase,
  AddMediaLinkUseCase,
  RequestMediaUploadUseCase,
} from '../../src/modules/media/application/media.use-cases';
import {
  AddPropertyImageUseCase,
  ListPropertyImagesUseCase,
  RemovePropertyImageUseCase,
  ServePropertyImageUseCase,
} from '../../src/modules/properties/application/property-image.use-cases';
import { ProfileImageFiles } from '../../src/modules/identity/public';
import { truncateAll } from '../database-harness';
import {
  DESCRIPTION,
  MONTHLY_RENT,
  catalogueWorld,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
  chunk('tEXt', Buffer.from('Location\0East Legon, Accra', 'latin1')),
  chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
  chunk('IEND', Buffer.alloc(0)),
]);

/** A PNG whose image data carries the marker the test scanner cannot clear. */
const UNSCANNABLE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
  chunk('IDAT', Buffer.from('PMTP-SCANNER-UNAVAILABLE', 'latin1')),
  chunk('IEND', Buffer.alloc(0)),
]);

async function refusal(work: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await work;
  } catch (error) {
    const e = error as {
      code?: string;
      constraint?: string;
      driverError?: { constraint?: string };
    };
    return { code: e.code, constraint: e.constraint ?? e.driverError?.constraint };
  }
  throw new Error('expected a refusal');
}

/**
 * Private galleries of properties and units: scanned uploads, at most 50 live
 * photos each and 50 media items per listing (kept by the database), and a
 * listing copying a gallery photo.
 */
describe('property and unit galleries', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const property = () => ({ kind: 'property' as const, propertyId: world.dwellingId });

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

  /** `count` live gallery rows inserted directly, as the cap counts them. */
  async function fill(count: number, unitId: string | null = null): Promise<void> {
    await harness.dataSource.query(
      `INSERT INTO property_images (id, organization_id, property_id, unit_id, status, content_type, byte_size,
                                    storage_key, uploaded_by, uploaded_at, scanned_at)
       SELECT gen_random_uuid(), p.organization_id, p.id, $2, 'approved', 'image/png', 10,
              'property-images/fill/' || gen_random_uuid(), $3, now(), now()
         FROM properties p, generate_series(1, $4)
        WHERE p.id = $1`,
      [world.dwellingId, unitId, (await world.owner.subject()).userId, count],
    );
  }

  it('adds a photo, checked and stripped, lists it, serves it to members, and removes it', async () => {
    const image = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      property(),
      PNG,
      'Front',
    );
    expect(image).toMatchObject({
      status: PropertyImageStatus.Approved,
      caption: 'Front',
      unitId: null,
    });
    const page = await use(ListPropertyImagesUseCase).execute(
      await world.owner.subject(),
      property(),
      {},
    );
    expect(page.items.map((item) => item.id)).toEqual([image.id]);
    const served = await use(ServePropertyImageUseCase).execute(
      await world.owner.subject(),
      image.id,
    );
    expect(served.content.toString('latin1')).not.toContain('East Legon');

    const stranger = await person(harness, 'gallery-stranger@example.test');
    expect(
      (await refusal(use(ServePropertyImageUseCase).execute(await stranger.subject(), image.id)))
        .code,
    ).toBe(ErrorCode.NOT_FOUND);

    await use(RemovePropertyImageUseCase).execute(await world.owner.subject(), image.id);
    const [row] = await harness.dataSource.query<
      Array<{ status: string; storage_key: string | null }>
    >(`SELECT status, storage_key FROM property_images WHERE id = $1`, [image.id]);
    expect(row).toEqual({ status: 'removed', storage_key: null });
    expect(await use(ProfileImageFiles).get(image.storageKey!)).toBeNull();
    expect(
      (await use(ListPropertyImagesUseCase).execute(await world.owner.subject(), property(), {}))
        .items,
    ).toEqual([]);
  });

  it('keeps unit galleries apart from the property gallery', async () => {
    const unit = { kind: 'unit' as const, unitId: world.dwellingUnitId };
    const image = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      unit,
      PNG,
      null,
    );
    expect(image.unitId).toBe(world.dwellingUnitId);
    expect(
      (await use(ListPropertyImagesUseCase).execute(await world.owner.subject(), unit, {})).items,
    ).toHaveLength(1);
    expect(
      (await use(ListPropertyImagesUseCase).execute(await world.owner.subject(), property(), {}))
        .items,
    ).toHaveLength(0);
  });

  it('holds at most 50 live photos per gallery; a removed one frees its place', async () => {
    await fill(49);
    const fiftieth = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      property(),
      PNG,
      null,
    );
    expect(
      (
        await refusal(
          use(AddPropertyImageUseCase).execute(await world.owner.subject(), property(), PNG, null),
        )
      ).code,
    ).toBe(ErrorCode.MEDIA_LIMIT_REACHED);
    // The unit's gallery is its own, with its own 50.
    await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      { kind: 'unit', unitId: world.dwellingUnitId },
      PNG,
      null,
    );
    await use(RemovePropertyImageUseCase).execute(await world.owner.subject(), fiftieth.id);
    await use(AddPropertyImageUseCase).execute(await world.owner.subject(), property(), PNG, null);
  });

  it('enforces the gallery cap and the finality of removal in the database itself', async () => {
    await fill(50);
    expect((await refusal(fill(1))).constraint).toBe('property_images_gallery_limit');
    const [one] = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM property_images LIMIT 1`,
    );
    await harness.dataSource.query(
      `UPDATE property_images SET status = 'removed', storage_key = NULL, removed_at = now(), removed_by = uploaded_by WHERE id = $1`,
      [one!.id],
    );
    expect(
      (
        await refusal(
          harness.dataSource.query(
            `UPDATE property_images SET status = 'approved', storage_key = 'x/y', removed_at = NULL, removed_by = NULL WHERE id = $1`,
            [one!.id],
          ),
        )
      ).constraint,
    ).toBe('property_images_removal_final');
  });

  it('copies an approved gallery photo into the owner listing, as an approved photo with its variant', async () => {
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.LongTermRent,
        title: 'Three-bedroom house in Airport Residential',
        description: DESCRIPTION,
        price: MONTHLY_RENT,
      },
    );
    const image = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      property(),
      PNG,
      null,
    );
    const copied = await use(AddGalleryPhotoUseCase).execute(
      await world.owner.subject(),
      listing.id,
      {
        propertyImageId: image.id,
        caption: 'Front of the house',
      },
    );
    expect(copied.media).toMatchObject({
      kind: MediaKind.Image,
      status: MediaStatus.Approved,
      caption: 'Front of the house',
    });
    expect(copied.variants.map((variant) => variant.name)).toEqual(['display']);
    // The copy is independent of the gallery.
    await use(RemovePropertyImageUseCase).execute(await world.owner.subject(), image.id);
    const [media] = await harness.dataSource.query<Array<{ status: string }>>(
      `SELECT status FROM media_items WHERE id = $1`,
      [copied.media.id],
    );
    expect(media!.status).toBe('approved');
    // The agency lists with its own photos, not the owner's gallery.
    const { listing: agencyListing } = await use(CreateListingUseCase).execute(
      await world.agent.subject(),
      world.agency,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.Sale,
        title: 'Three-bedroom house for sale',
        description: DESCRIPTION,
      },
    );
    const another = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      property(),
      PNG,
      null,
    );
    expect(
      (
        await refusal(
          use(AddGalleryPhotoUseCase).execute(await world.agent.subject(), agencyListing.id, {
            propertyImageId: another.id,
          }),
        )
      ).code,
    ).toBe(ErrorCode.NOT_FOUND);
  });

  it('holds at most 50 media items per listing, in the use-case and in the database', async () => {
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.LongTermRent,
        title: 'Three-bedroom house in Airport Residential',
        description: DESCRIPTION,
        price: MONTHLY_RENT,
      },
    );
    for (let i = 0; i < 50; i += 1) {
      await use(AddMediaLinkUseCase).execute(await world.owner.subject(), listing.id, {
        kind: MediaKind.VideoLink,
        url: `https://vimeo.com/${100000 + i}`,
        rightsConfirmed: true,
      });
    }
    expect(
      (
        await refusal(
          use(AddMediaLinkUseCase).execute(await world.owner.subject(), listing.id, {
            kind: MediaKind.VideoLink,
            url: 'https://vimeo.com/999999',
            rightsConfirmed: true,
          }),
        )
      ).code,
    ).toBe(ErrorCode.MEDIA_LIMIT_REACHED);
    // Past the application, the trigger still refuses the fifty-first.
    expect(
      (
        await refusal(
          harness.dataSource.query(
            `INSERT INTO media_items SELECT (jsonb_populate_record(m, jsonb_build_object('id', gen_random_uuid()))).* FROM media_items m WHERE listing_id = $1 LIMIT 1`,
            [listing.id],
          ),
        )
      ).constraint,
    ).toBe('media_items_listing_limit');
  });
  it('admits exactly one of several uploads racing for the last place', async () => {
    await fill(49);
    const owner = await world.owner.subject();
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        use(AddPropertyImageUseCase).execute(owner, property(), PNG, null),
      ),
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect((outcome.reason as { code?: string }).code).toBe(ErrorCode.MEDIA_LIMIT_REACHED);
      }
    }
    const [row] = await harness.dataSource.query<Array<{ live: number }>>(
      `SELECT count(*)::int AS live FROM property_images WHERE status <> 'removed'`,
    );
    expect(row?.live).toBe(50);
  });

  it('keeps a photo no scanner could clear out of sight and out of listings', async () => {
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.LongTermRent,
        title: 'Three-bedroom house in Airport Residential',
        description: DESCRIPTION,
        price: MONTHLY_RENT,
      },
    );
    const image = await use(AddPropertyImageUseCase).execute(
      await world.owner.subject(),
      property(),
      UNSCANNABLE,
      null,
    );
    expect(image.status).toBe(PropertyImageStatus.Quarantined);
    expect(
      (await refusal(use(ServePropertyImageUseCase).execute(await world.owner.subject(), image.id)))
        .code,
    ).toBe(ErrorCode.NOT_FOUND);
    expect(
      (
        await refusal(
          use(AddGalleryPhotoUseCase).execute(await world.owner.subject(), listing.id, {
            propertyImageId: image.id,
          }),
        )
      ).code,
    ).toBe(ErrorCode.NOT_FOUND);
  });

  it('counts a pending upload against the listing cap until it expires', async () => {
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as never,
        intent: ListingIntent.LongTermRent,
        title: 'Three-bedroom house in Airport Residential',
        description: DESCRIPTION,
        price: MONTHLY_RENT,
      },
    );
    for (let i = 0; i < 49; i += 1) {
      await use(AddMediaLinkUseCase).execute(await world.owner.subject(), listing.id, {
        kind: MediaKind.VideoLink,
        url: `https://vimeo.com/${200000 + i}`,
        rightsConfirmed: true,
      });
    }
    await use(RequestMediaUploadUseCase).execute(await world.owner.subject(), listing.id, {
      contentType: 'image/png',
      byteSize: PNG.length,
      rightsConfirmed: true,
    });
    // The cap judges expiry by the database's own time; the test clock is fixed in the past.
    await harness.dataSource.query(
      `UPDATE media_items SET upload_expires_at = now() + interval '15 minutes'
        WHERE listing_id = $1 AND status = 'awaiting_upload'`,
      [listing.id],
    );
    expect(
      (
        await refusal(
          use(AddMediaLinkUseCase).execute(await world.owner.subject(), listing.id, {
            kind: MediaKind.VideoLink,
            url: 'https://vimeo.com/299999',
            rightsConfirmed: true,
          }),
        )
      ).code,
    ).toBe(ErrorCode.MEDIA_LIMIT_REACHED);
    await harness.dataSource.query(
      `UPDATE media_items SET upload_expires_at = now() - interval '1 minute'
        WHERE listing_id = $1 AND status = 'awaiting_upload'`,
      [listing.id],
    );
    await use(AddMediaLinkUseCase).execute(await world.owner.subject(), listing.id, {
      kind: MediaKind.VideoLink,
      url: 'https://vimeo.com/299999',
      rightsConfirmed: true,
    });
  });
});
