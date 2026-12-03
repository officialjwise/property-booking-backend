import {
  ErrorCode,
  MediaStatus,
  OrganizationRole,
  OrganizationType,
  PlatformRole,
  PropertyImageStatus,
  PropertyType,
  UnitType,
  type ListingView,
  type MediaView,
  type OrganizationView,
  type PropertyImageView,
  type PropertyView,
  type UnitView,
} from '@officialjwise/property-booking-contracts';
import { jpegWithLocation } from '../support/evidence-files';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import { signedUpOverHttp, staffOverHttp } from '../support/http-trust-flows';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** A JPEG whose image data carries `marker`, which stripping keeps. */
function jpegCarrying(marker: string): Buffer {
  const jpeg = jpegWithLocation();
  const end = jpeg.length - 2;
  return Buffer.concat([jpeg.subarray(0, end), Buffer.from(marker, 'latin1'), jpeg.subarray(end)]);
}

/**
 * Private property and unit galleries over HTTP: who may add, see and remove
 * photos, the checks every file passes, and a listing using a gallery photo.
 */
describe('property and unit galleries over HTTP', () => {
  let harness: HttpHarness;
  let admin: string;
  let agent: string;
  let readOnly: string;
  let rival: string;
  let support: string;
  let organization: OrganizationView;
  let property: PropertyView;
  let unit: UnitView;
  let photo: PropertyImageView;

  const http = () => harness.http();
  const upload = (as: string, path: string, file: Buffer, caption?: string) => {
    const request = http()
      .post(api(path))
      .set('Authorization', as)
      .attach('file', file, 'photo.jpg');
    return caption === undefined ? request : request.field('caption', caption);
  };

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    admin = await signedUpOverHttp(harness, 'gallery.admin@example.test');
    agent = await signedUpOverHttp(harness, 'gallery.agent@example.test');
    readOnly = await signedUpOverHttp(harness, 'gallery.reader@example.test');
    rival = await signedUpOverHttp(harness, 'gallery.rival@example.test');
    support = await staffOverHttp(
      harness,
      'gallery.support@example.test',
      PlatformRole.SupportAgent,
    );
    organization = (
      await http()
        .post(api('/organizations'))
        .set('Authorization', admin)
        .send({
          type: OrganizationType.Agency,
          legalName: 'Gallery Homes Limited',
          displayName: 'Gallery Homes',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    for (const [token, email, role] of [
      [agent, 'gallery.agent@example.test', OrganizationRole.Agent],
      [readOnly, 'gallery.reader@example.test', OrganizationRole.ReadOnly],
    ] as const) {
      const invitation = (
        await http()
          .post(api(`/organizations/${organization.id}/invitations`))
          .set('Authorization', admin)
          .send({ email, role })
          .expect(201)
      ).body as { id: string };
      await http()
        .post(api(`/organization-invitations/${invitation.id}/acceptances`))
        .set('Authorization', token)
        .expect(201);
    }
    property = (
      await http()
        .post(api(`/organizations/${organization.id}/properties`))
        .set('Authorization', agent)
        .send({
          type: PropertyType.ApartmentBlock,
          address: { locality: 'Osu', administrativeArea: 'Greater Accra', country: 'GH' },
          coordinates: { latitude: 5.556, longitude: -0.1769 },
          timeZone: 'Africa/Accra',
        })
        .expect(201)
    ).body as PropertyView;
    unit = (
      await http()
        .post(api(`/properties/${property.id}/units`))
        .set('Authorization', agent)
        .send({ reference: 'Flat 1', type: UnitType.Apartment, capacity: 1 })
        .expect(201)
    ).body as UnitView;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('adds a photo to the property gallery: checked, stripped, scanned and approved', async () => {
    photo = (
      await upload(
        agent,
        `/properties/${property.id}/images`,
        jpegWithLocation(),
        'Entrance',
      ).expect(201)
    ).body as PropertyImageView;
    expect(photo).toMatchObject({
      propertyId: property.id,
      unitId: null,
      status: PropertyImageStatus.Approved,
      contentType: 'image/jpeg',
      caption: 'Entrance',
      url: `/property-images/${photo.id}/content`,
    });
    const image = await http()
      .get(api(`/property-images/${photo.id}/content`))
      .set('Authorization', readOnly)
      .expect(200);
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.from(image.body as Buffer).toString('latin1')).not.toContain('GPSLatitude');
  });

  it('lets members read the gallery and only editors add to it', async () => {
    const page = (
      await http()
        .get(api(`/properties/${property.id}/images`))
        .set('Authorization', readOnly)
        .expect(200)
    ).body as { items: PropertyImageView[] };
    expect(page.items.map((item) => item.id)).toEqual([photo.id]);
    await upload(readOnly, `/properties/${property.id}/images`, jpegWithLocation()).expect(403);
  });

  it('keeps each unit its own gallery', async () => {
    const unitPhoto = (
      await upload(agent, `/units/${unit.id}/images`, jpegWithLocation()).expect(201)
    ).body as PropertyImageView;
    expect(unitPhoto.unitId).toBe(unit.id);
    const unitPage = (
      await http()
        .get(api(`/units/${unit.id}/images`))
        .set('Authorization', agent)
        .expect(200)
    ).body as { items: PropertyImageView[] };
    expect(unitPage.items.map((item) => item.id)).toEqual([unitPhoto.id]);
  });

  it('refuses an infected file, anything not a JPEG or PNG, and an over-long caption', async () => {
    const rule = async (file: Buffer, expected: string) => {
      const response = await upload(agent, `/properties/${property.id}/images`, file).expect(422);
      const { error } = response.body as {
        error: { code: string; details: Array<{ rule: string }> };
      };
      expect(error.code).toBe(ErrorCode.MEDIA_REJECTED);
      expect(error.details[0]!.rule).toBe(expected);
    };
    await rule(jpegCarrying(EICAR), 'infected');
    await rule(Buffer.from('%PDF-1.4\n%%EOF\n'), 'unsupported_content');
    await upload(
      agent,
      `/properties/${property.id}/images`,
      jpegWithLocation(),
      'x'.repeat(301),
    ).expect(422);
  });

  it('hides the gallery from other organizations, and shows it to support staff', async () => {
    await http()
      .get(api(`/property-images/${photo.id}/content`))
      .set('Authorization', rival)
      .expect(404);
    await http()
      .get(api(`/properties/${property.id}/images`))
      .set('Authorization', rival)
      .expect(404);
    await http()
      .get(api(`/property-images/${photo.id}/content`))
      .set('Authorization', support)
      .expect(200);
    await http()
      .get(api(`/property-images/${photo.id}/content`))
      .expect(401);
  });

  it('lets a listing use a gallery photo, as one of its own approved photos', async () => {
    const listing = (
      await http()
        .post(api(`/organizations/${organization.id}/listings`))
        .set('Authorization', agent)
        .send({
          propertyId: property.id,
          intent: 'long_term_rent',
          title: 'Two-bedroom flat in Osu',
        })
        .expect(201)
    ).body as ListingView;
    const media = (
      await http()
        .post(api(`/listings/${listing.id}/gallery-photos`))
        .set('Authorization', agent)
        .send({ propertyImageId: photo.id, caption: 'Entrance' })
        .expect(201)
    ).body as MediaView;
    expect(media).toMatchObject({
      kind: 'image',
      status: MediaStatus.Approved,
      caption: 'Entrance',
      variants: ['display'],
    });
    await http()
      .post(api(`/listings/${listing.id}/gallery-photos`))
      .set('Authorization', readOnly)
      .send({ propertyImageId: photo.id })
      .expect(403);
  });

  it('removes a photo: only editors, the file goes, the record stays', async () => {
    await http()
      .delete(api(`/property-images/${photo.id}`))
      .set('Authorization', readOnly)
      .expect(403);
    await http()
      .delete(api(`/property-images/${photo.id}`))
      .set('Authorization', agent)
      .expect(204);
    await http()
      .get(api(`/property-images/${photo.id}/content`))
      .set('Authorization', agent)
      .expect(404);
    const record = (
      await http()
        .get(api(`/property-images/${photo.id}`))
        .set('Authorization', agent)
        .expect(200)
    ).body as PropertyImageView;
    expect(record).toMatchObject({ status: PropertyImageStatus.Removed, url: null });
    expect(record.removedAt).not.toBeNull();
  });
});
