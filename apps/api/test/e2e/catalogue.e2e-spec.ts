import {
  AddressDisplayPolicy,
  ErrorCode,
  ListingIntent,
  ListingStatus,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  PublishCondition,
  VerificationSubjectType,
  type ListingReviewQueueItem,
  type ListingView,
  type MediaUploadIntent,
  type MediaView,
  type OrganizationView,
  type PropertyView,
  type PublicListing,
} from '@officialjwise/property-booking-contracts';
import { DWELLING } from '../support/catalogue-flows';
import { jpegWithLocation, pdf, pngWithText } from '../support/evidence-files';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import {
  approveOverHttp,
  signedUpOverHttp,
  staffOverHttp,
  submittedCaseOverHttp,
} from '../support/http-trust-flows';

/** A JPEG whose image data carries `marker`, which stripping keeps. */
function jpegCarrying(marker: string): Buffer {
  const jpeg = jpegWithLocation();
  const end = jpeg.length - 2;
  return Buffer.concat([jpeg.subarray(0, end), Buffer.from(marker, 'latin1'), jpeg.subarray(end)]);
}

/**
 * The phase 3 journey over HTTP: create a property and its unit, list it,
 * submit, fail the gate, fix, publish, and appear in a public read at the
 * precision its policy allows. No route but the gate reaches `published`.
 * Media refuses a corrupted, an oversized, a mislabelled and an unscanned
 * file.
 */
describe('the catalogue over HTTP (PROP-001 to PROP-037, INV-D1, INV-D5)', () => {
  let harness: HttpHarness;
  let owner: string;
  let moderator: string;
  let property: PropertyView;
  let listing: ListingView;

  const http = () => harness.http();

  const approveReview = async (listingId: string): Promise<void> => {
    const queue = (
      await http().get(api('/listing-reviews')).set('Authorization', moderator).expect(200)
    ).body as { items: ListingReviewQueueItem[] };
    const item = queue.items.find((entry) => entry.listingId === listingId)!;
    await http()
      .post(api(`/listing-reviews/${item.reviewId}/claims`))
      .set('Authorization', moderator)
      .expect(201);
    await http()
      .post(api(`/listing-reviews/${item.reviewId}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: 'approved' })
      .expect(201);
  };

  const photo = async (
    listingId: string,
    file: Buffer,
    declared: 'image/jpeg' | 'image/png' = 'image/jpeg',
    sentAs: string = declared,
  ) => {
    const intent = (
      await http()
        .post(api(`/listings/${listingId}/media`))
        .set('Authorization', owner)
        .send({ contentType: declared, byteSize: Math.max(file.length, 1), rightsConfirmed: true })
        .expect(201)
    ).body as MediaUploadIntent;
    const response = await http()
      .post(intent.upload.url)
      .set('Authorization', owner)
      .attach('file', file, { filename: 'photo', contentType: sentAs });
    return { intent, response };
  };

  const listingStatus = async (id: string) =>
    (
      (
        await http()
          .get(api(`/listings/${id}`))
          .set('Authorization', owner)
          .expect(200)
      ).body as ListingView
    ).status;

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    owner = await signedUpOverHttp(harness, 'owner@mensah.test');
    const officer = await staffOverHttp(
      harness,
      'officer@platform.test',
      PlatformRole.VerificationOfficer,
    );
    moderator = await staffOverHttp(harness, 'moderator@platform.test', PlatformRole.Moderator);
    const organization = (
      await http()
        .post(api('/organizations'))
        .set('Authorization', owner)
        .send({
          type: OrganizationType.Owner,
          ownerKind: OwnerKind.Individual,
          legalName: 'Mensah Family',
          displayName: 'Mensah Family',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    const evidence = { kind: 'other' as const, file: pdf(), contentType: 'application/pdf' };
    const legal = await submittedCaseOverHttp(
      harness,
      owner,
      organization.id,
      VerificationSubjectType.OrganizationLegal,
      organization.id,
      evidence,
    );
    await approveOverHttp(harness, officer, legal.caseId);

    property = (
      await http()
        .post(api(`/organizations/${organization.id}/properties`))
        .set('Authorization', owner)
        .send(DWELLING)
        .expect(201)
    ).body as PropertyView;
    const ownership = await submittedCaseOverHttp(
      harness,
      owner,
      organization.id,
      VerificationSubjectType.PropertyAuthority,
      property.id,
      evidence,
    );
    await approveOverHttp(harness, officer, ownership.caseId);

    listing = (
      await http()
        .post(api(`/organizations/${organization.id}/listings`))
        .set('Authorization', owner)
        .send({
          propertyId: property.id,
          intent: ListingIntent.LongTermRent,
          title: 'Three-bedroom house in Airport Residential',
          description:
            'A bright, well-kept three-bedroom home on a quiet street, close to schools and the airport.',
          price: { amount: { amountMinor: 8_500_00, currency: 'GHS' }, basis: 'per_month' },
        })
        .expect(201)
    ).body as ListingView;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('makes the dwelling with its one unit, and drafts a listing of it', async () => {
    const units = (
      await http()
        .get(api(`/properties/${property.id}/units`))
        .set('Authorization', owner)
        .expect(200)
    ).body as { items: Array<{ id: string }> };
    expect(units.items).toHaveLength(1);
    expect(listing).toMatchObject({
      status: ListingStatus.Draft,
      unitId: units.items[0]!.id,
      addressDisplayPolicy: AddressDisplayPolicy.ApproximateArea,
    });
  });

  it('submits, fails the gate with every unmet condition, is fixed, and publishes (INV-D1)', async () => {
    await http()
      .post(api(`/listings/${listing.id}/submissions`))
      .set('Authorization', owner)
      .expect(201);
    await approveReview(listing.id);

    const refused = await http()
      .post(api(`/listings/${listing.id}/publications`))
      .set('Authorization', owner)
      .expect(422);
    expect(refused.body.error).toMatchObject({
      code: ErrorCode.PUBLISH_GATE_FAILED,
      unmetConditions: [PublishCondition.MediaApproved],
    });

    const { response } = await photo(listing.id, jpegWithLocation());
    expect(response.status).toBe(201);
    await harness.deliverOutbox();
    // A new photo is new content: the moderator sees this version too.
    expect(await listingStatus(listing.id)).toBe(ListingStatus.InReview);
    await approveReview(listing.id);

    const published = (
      await http()
        .post(api(`/listings/${listing.id}/publications`))
        .set('Authorization', owner)
        .expect(201)
    ).body as ListingView;
    expect(published.status).toBe(ListingStatus.Published);
  });

  it('appears in a public read at each policy’s precision only, asserted on what is sent (PROP-035)', async () => {
    const read = async () => {
      const response = await http()
        .get(api(`/published-listings/${listing.id}`))
        .expect(200);
      return { body: response.body as PublicListing, text: response.text };
    };

    const approximate = await read();
    expect(approximate.body.location.precision).toBe(AddressDisplayPolicy.ApproximateArea);
    for (const secret of ['5.603717', '0.186964', 'Liberation', '"14"', 'GA-183-8164']) {
      expect(approximate.text).not.toContain(secret);
    }

    await http()
      .patch(api(`/listings/${listing.id}`))
      .set('Authorization', owner)
      .send({ addressDisplayPolicy: AddressDisplayPolicy.StreetOnly })
      .expect(200);
    const street = await read();
    expect(street.body.location).toMatchObject({
      precision: 'street_only',
      streetLine: 'Liberation Road',
    });
    for (const secret of ['5.603717', '0.186964', '"14"', 'GA-183-8164']) {
      expect(street.text).not.toContain(secret);
    }

    await http()
      .patch(api(`/listings/${listing.id}`))
      .set('Authorization', owner)
      .send({ addressDisplayPolicy: AddressDisplayPolicy.FullAddress })
      .expect(200);
    const full = await read();
    expect(full.text).toContain('5.603717');

    // The photo is served as its variant, without its location metadata.
    const url = full.body.media[0]!.url;
    const image = await http().get(url).expect(200);
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect(image.headers['cache-control']).toBe('no-store');
    expect((image.body as Buffer).toString('latin1')).not.toMatch(/GPS|PhoneX/);
  });

  it('reaches published by no other route (INV-D5)', async () => {
    await http()
      .post(api(`/listings/${listing.id}/pauses`))
      .set('Authorization', owner)
      .expect(201);
    expect(await listingStatus(listing.id)).toBe(ListingStatus.Paused);

    const attempts = [
      http()
        .patch(api(`/listings/${listing.id}`))
        .send({ status: 'published' }),
      http()
        .patch(api(`/listings/${listing.id}`))
        .send({ title: 'Changed title here', status: 'published' }),
      http()
        .post(api(`/listings/${listing.id}/submissions`))
        .send({ status: 'published' }),
      http()
        .post(api(`/listings/${listing.id}/pauses`))
        .send({ status: 'published' }),
      http()
        .post(api(`/listings/${listing.id}/withdrawals`))
        .send({ reason: 'x', status: 'published' }),
      http()
        .post(api(`/listings/${listing.id}/completions`))
        .send({ outcome: 'let', status: 'published' }),
      http()
        .post(api(`/organizations/${property.organizationId}/listings`))
        .send({
          propertyId: property.id,
          intent: 'sale',
          title: 'Smuggled listing',
          status: 'published',
        }),
    ];
    for (const attempt of attempts) {
      const response = await attempt.set('Authorization', owner);
      expect([409, 422]).toContain(response.status);
    }
    expect(await listingStatus(listing.id)).toBe(ListingStatus.Paused);

    // The gate itself restores it.
    await http()
      .post(api(`/listings/${listing.id}/publications`))
      .set('Authorization', owner)
      .expect(201);
    expect(await listingStatus(listing.id)).toBe(ListingStatus.Published);
  });

  describe('media refusals (PROP-026, PROP-033)', () => {
    it('refuses a corrupted file with its reason', async () => {
      const { response } = await photo(listing.id, Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x13]));
      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: ErrorCode.MEDIA_REJECTED,
        details: [expect.objectContaining({ rule: 'corrupted' })],
      });
    });

    it('refuses an oversized file: declared at the intent, or sent at the upload', async () => {
      await http()
        .post(api(`/listings/${listing.id}/media`))
        .set('Authorization', owner)
        .send({ contentType: 'image/jpeg', byteSize: 1024 * 1024 + 1, rightsConfirmed: true })
        .expect(422);
      const intent = (
        await http()
          .post(api(`/listings/${listing.id}/media`))
          .set('Authorization', owner)
          .send({ contentType: 'image/jpeg', byteSize: 2048, rightsConfirmed: true })
          .expect(201)
      ).body as MediaUploadIntent;
      const big = Buffer.concat([jpegWithLocation(), Buffer.alloc(1024 * 1024 + 1)]);
      const response = await http()
        .post(intent.upload.url)
        .set('Authorization', owner)
        .attach('file', big, { filename: 'photo', contentType: 'image/jpeg' });
      expect(response.status).toBe(413);
      expect(response.body.error.code).toBe(ErrorCode.PAYLOAD_TOO_LARGE);
    });

    it('refuses a mislabelled content type', async () => {
      const { response } = await photo(listing.id, pngWithText(), 'image/jpeg', 'image/jpeg');
      expect(response.status).toBe(422);
      expect(response.body.error.details[0]).toMatchObject({ rule: 'content_type_mismatch' });
    });

    it('keeps an unscanned file quarantined and unserved', async () => {
      const { intent, response } = await photo(
        listing.id,
        jpegCarrying('PMTP-SCANNER-UNAVAILABLE'),
      );
      expect(response.status).toBe(201);
      await harness.deliverOutbox();
      const media = (
        await http()
          .get(api(`/listings/${listing.id}/media`))
          .set('Authorization', owner)
          .expect(200)
      ).body as { items: MediaView[] };
      expect(media.items.find((item) => item.id === intent.media.id)?.status).toBe('scanning');
      await http()
        .get(api(`/media/${intent.media.id}/variants/display`))
        .expect(404);
    });
  });
});
