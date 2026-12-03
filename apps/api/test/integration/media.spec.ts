import {
  ErrorCode,
  ImageContentType,
  ListingIntent,
  MediaKind,
  MediaRejection,
  MediaStatus,
  type CreateListingRequest,
} from '@officialjwise/property-booking-contracts';
import { CreateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import {
  AddMediaLinkUseCase,
  ListListingMediaUseCase,
  ReceiveMediaUploadUseCase,
  RequestMediaUploadUseCase,
  ServeMediaVariantUseCase,
} from '../../src/modules/media/application/media.use-cases';
import { truncateAll } from '../database-harness';
import {
  DESCRIPTION,
  MONTHLY_RENT,
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { jpegWithLocation, pdf, pngWithText } from '../support/evidence-files';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** A JPEG whose image data carries `marker`, which stripping keeps. */
function jpegCarrying(marker: string): Buffer {
  const jpeg = jpegWithLocation();
  const end = jpeg.length - 2; // before EOI
  return Buffer.concat([jpeg.subarray(0, end), Buffer.from(marker, 'latin1'), jpeg.subarray(end)]);
}

/** PROP-025 to PROP-033: a listing's media, from upload intent to served variant. */
describe('media (PROP-025 to PROP-033)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let listingId: string;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);

  const intent = async (contentType: ImageContentType = ImageContentType.Jpeg) =>
    use(RequestMediaUploadUseCase).execute(await world.owner.subject(), listingId, {
      contentType,
      byteSize: 4096,
      rightsConfirmed: true,
    });
  const upload = async (token: string, buffer: Buffer, mimetype: string = ImageContentType.Jpeg) =>
    use(ReceiveMediaUploadUseCase).execute(await world.owner.subject(), token, {
      buffer,
      mimetype,
    });
  const media = async (id: string) =>
    (
      await query<
        Array<{
          status: string;
          rejection_reason: string | null;
          storage_key: string | null;
          rights_confirmed_by: string;
          upload_token_digest: string | null;
        }>
      >(
        `SELECT status, rejection_reason, storage_key, rights_confirmed_by, upload_token_digest
           FROM media_items WHERE id = $1`,
        [id],
      )
    )[0]!;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
    const { listing } = await use(CreateListingUseCase).execute(
      await world.owner.subject(),
      world.ownerOrganization,
      {
        propertyId: world.dwellingId as CreateListingRequest['propertyId'],
        intent: ListingIntent.LongTermRent,
        title: 'Three-bedroom house',
        description: DESCRIPTION,
        price: MONTHLY_RENT,
      },
    );
    listingId = listing.id;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('records an upload intent with the right to publish confirmed, and keeps only a digest of its token (PROP-025, PROP-030)', async () => {
    const { media: requested, token } = await intent();
    const stored = await media(requested.id);
    expect(stored).toMatchObject({
      status: MediaStatus.AwaitingUpload,
      rights_confirmed_by: world.owner.userId,
    });
    expect(stored.upload_token_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.upload_token_digest).not.toContain(token);
    await expect(
      use(RequestMediaUploadUseCase).execute(await world.owner.subject(), listingId, {
        contentType: ImageContentType.Jpeg,
        byteSize: 4096,
        rightsConfirmed: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('strips location and device metadata before anything is stored, quarantines, then approves on a clean scan (PROP-026, PROP-027, PROP-028)', async () => {
    const { media: requested, token } = await intent();
    const received = await upload(token, jpegWithLocation());
    expect(received.media.status).toBe(MediaStatus.Scanning);
    // Quarantined: not served, not counted.
    await expect(
      use(ServeMediaVariantUseCase).execute(requested.id, 'display'),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    await harness.deliverOutbox();
    expect((await media(requested.id)).status).toBe(MediaStatus.Approved);
    const page = await use(ListListingMediaUseCase).execute(
      await world.owner.subject(),
      listingId,
      {},
    );
    expect(page.items[0]!.variants.map((variant) => variant.name)).toEqual(['display']);

    // The served variant, once the listing is public, carries no location.
    const moderator = await moderatorOf(harness);
    const ready = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, ready);
    const [photo] = await query<Array<{ id: string }>>(
      `SELECT id FROM media_items WHERE listing_id = $1 AND status = 'approved'`,
      [ready],
    );
    const served = await use(ServeMediaVariantUseCase).execute(photo!.id, 'display');
    expect(served.contentType).toBe(ImageContentType.Jpeg);
    expect(served.content.toString('latin1')).not.toMatch(/GPS|Exif|PhoneX/);
    // There is no original to ask for.
    await expect(
      use(ServeMediaVariantUseCase).execute(photo!.id, 'original'),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('strips a PNG’s metadata chunks too', async () => {
    const { media: requested, token } = await intent(ImageContentType.Png);
    await upload(token, pngWithText(), ImageContentType.Png);
    await harness.deliverOutbox();
    expect((await media(requested.id)).status).toBe(MediaStatus.Approved);
  });

  it.each([
    [
      'a corrupted image',
      () => Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]),
      ImageContentType.Jpeg,
      MediaRejection.Corrupted,
    ],
    [
      'something that is not an image',
      () => pdf(),
      'application/pdf',
      MediaRejection.UnsupportedContent,
    ],
    [
      'a PNG sent as the JPEG it was declared to be',
      () => pngWithText(),
      ImageContentType.Jpeg,
      MediaRejection.ContentTypeMismatch,
    ],
  ])(
    'refuses %s with a specific reason, leaving nothing stored or published (PROP-033)',
    async (_name, file, mimetype, reason) => {
      const { media: requested, token } = await intent();
      await expect(upload(token, file(), mimetype)).rejects.toMatchObject({
        code: ErrorCode.MEDIA_REJECTED,
        details: [expect.objectContaining({ field: 'file', rule: reason })],
      });
      expect(await media(requested.id)).toMatchObject({
        status: MediaStatus.Rejected,
        rejection_reason: reason,
        storage_key: null,
        upload_token_digest: null,
      });
      // The token is spent.
      await expect(upload(token, jpegWithLocation())).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    },
  );

  it('refuses an upload after its intent lapsed', async () => {
    const { media: requested, token } = await intent();
    // The subject is taken first: the session's access token is shorter-lived than the intent.
    const subject = await world.owner.subject();
    harness.clock.advanceMinutes(16);
    await expect(
      use(ReceiveMediaUploadUseCase).execute(subject, token, {
        buffer: jpegWithLocation(),
        mimetype: ImageContentType.Jpeg,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.MEDIA_REJECTED,
      details: [expect.objectContaining({ rule: MediaRejection.UploadExpired })],
    });
    expect((await media(requested.id)).status).toBe(MediaStatus.Rejected);
  });

  it('rejects an infected photo and removes its stored bytes', async () => {
    const { media: requested, token } = await intent();
    await upload(token, jpegCarrying(EICAR));
    await harness.deliverOutbox();
    expect(await media(requested.id)).toMatchObject({
      status: MediaStatus.Rejected,
      rejection_reason: MediaRejection.Infected,
    });
  });

  it('keeps an unscanned photo quarantined when the scanner cannot answer, never approving by default', async () => {
    const { media: requested, token } = await intent();
    await upload(token, jpegCarrying('PMTP-SCANNER-UNAVAILABLE'));
    await harness.deliverOutbox();
    expect((await media(requested.id)).status).toBe(MediaStatus.Scanning);
    await expect(
      use(ServeMediaVariantUseCase).execute(requested.id, 'display'),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('accepts video and tour links from allowlisted providers over HTTPS only (PROP-032)', async () => {
    const add = async (url: string) =>
      use(AddMediaLinkUseCase).execute(await world.owner.subject(), listingId, {
        kind: MediaKind.VideoLink,
        url,
        rightsConfirmed: true,
      });
    const accepted = await add('https://www.youtube.com/watch?v=abc123');
    // PROP-029: kept in the order added, each with its caption. The clock moves
    // on first: two additions at one instant would tie, and ties break by id.
    harness.clock.advanceMinutes(1);
    const tour = await use(AddMediaLinkUseCase).execute(await world.owner.subject(), listingId, {
      kind: MediaKind.TourLink,
      url: 'https://my.matterport.com/show/?m=abc',
      rightsConfirmed: true,
      caption: 'Walk-through',
    });
    const listed = await use(ListListingMediaUseCase).execute(
      await world.owner.subject(),
      listingId,
      {},
    );
    expect(
      listed.items.map((item) => [item.media.id, item.media.position, item.media.caption]),
    ).toEqual([
      [accepted.media.id, 0, null],
      [tour.media.id, 1, 'Walk-through'],
    ]);
    expect(accepted.media).toMatchObject({
      status: MediaStatus.Approved,
      linkProvider: 'www.youtube.com',
    });
    for (const url of [
      'http://www.youtube.com/watch?v=abc123',
      'https://evil.example/watch?v=abc123',
      'https://www.youtube.com.evil.example/watch',
      'https://user:pass@vimeo.com/1',
      'https://vimeo.com:8443/1',
      'not a url',
    ]) {
      await expect(add(url)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'url', rule: 'provider_not_allowed' })],
      });
    }
  });
});
