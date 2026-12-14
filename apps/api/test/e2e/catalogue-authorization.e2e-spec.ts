import {
  ListingIntent,
  OrganizationRole,
  OrganizationType,
  PropertyType,
  UnitType,
  type InvitationView,
  type ListingView,
  type OrganizationView,
  type PropertyView,
  type UnitView,
} from '@officialjwise/property-booking-contracts';
import type { Test } from 'supertest';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { getTestDataSource } from '../database-harness';
import { jpegWithLocation } from '../support/evidence-files';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import { signedUpOverHttp } from '../support/http-trust-flows';

/**
 * NFR-026 and the phase 3 prompt: cross-organization denial on every
 * identifier-bearing route this phase adds. "Every" is mechanical: the routes
 * come from the generated OpenAPI document, so a new route without a case
 * here fails the first test. Each case is made by the administrator of a
 * rival organization, with real identifiers belonging to the victim, and is
 * answered as if the resource did not exist.
 */
describe('cross-organization denial on every phase 3 identifier route (NFR-026, e2e)', () => {
  let harness: HttpHarness;
  let world: World;

  interface World {
    readonly victim: OrganizationView;
    readonly victimAdmin: string;
    readonly rivalAdmin: string;
    readonly property: PropertyView;
    readonly unit: UnitView;
    readonly listing: ListingView;
    readonly linkId: string;
    readonly uploadToken: string;
    readonly reviewId: string;
    readonly imageId: string;
  }

  /** Path prefixes of the routes this phase adds. */
  const PHASE_3 = [
    /^\/api\/v1\/organizations\/\{organizationId\}\/(properties|listings)\b/,
    /^\/api\/v1\/properties\//,
    /^\/api\/v1\/units\//,
    /^\/api\/v1\/listings\//,
    /^\/api\/v1\/media\//,
    /^\/api\/v1\/media-uploads\//,
    /^\/api\/v1\/listing-reviews\//,
    /^\/api\/v1\/published-listings\//,
    /^\/api\/v1\/property-images\//,
  ];

  /**
   * Routes under a phase 3 prefix that a later phase added, each proven by
   * prefix in that phase's own cross-organization test.
   */
  const LATER_PHASES = [
    // Phase 6: stays-authorization.e2e-spec.ts. The public calendar is open to
    // anyone and is policed by the no-session sweep instead.
    /^\/api\/v1\/units\/\{unitId\}\/(rate-plans|availability)\b/,
    /^\/api\/v1\/published-listings\/\{listingId\}\/availability\b/,
    // Phase 7, listing fees: listing-fees.e2e-spec.ts refuses another
    // organization's administrator and a mandated agency on both.
    /^\/api\/v1\/listings\/\{listingId\}\/fee-invoices\b/,
    // Phase 7 slice 6: listing-fee-operations.e2e-spec.ts hides a listing's
    // fee standing from a mandated agency and another organization's administrator.
    /^\/api\/v1\/listings\/\{listingId\}\/fee-standing\b/,
  ];

  type Case = (w: World, as: string) => Test;

  const http = () => harness.http();

  const PROPERTY_BODY = {
    type: PropertyType.ApartmentBlock,
    address: { locality: 'Osu', administrativeArea: 'Greater Accra', country: 'GH' },
    coordinates: { latitude: 5.556, longitude: -0.1769 },
    timeZone: 'Africa/Accra',
  };

  /** One or more requests per route, each expected to be refused. */
  const CASES: Record<string, { readonly status: number; readonly requests: readonly Case[] }> = {
    'GET /api/v1/organizations/{organizationId}/properties': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/organizations/${w.victim.id}/properties`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/organizations/{organizationId}/properties': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/organizations/${w.victim.id}/properties`))
            .set('Authorization', as)
            .send(PROPERTY_BODY),
      ],
    },
    'GET /api/v1/properties/{propertyId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/properties/${w.property.id}`))
            .set('Authorization', as),
      ],
    },
    'PATCH /api/v1/properties/{propertyId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .patch(api(`/properties/${w.property.id}`))
            .set('Authorization', as)
            .send({ timeZone: 'Africa/Lagos' }),
      ],
    },
    'DELETE /api/v1/properties/{propertyId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/properties/${w.property.id}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/properties/{propertyId}/units': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/properties/${w.property.id}/units`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/properties/{propertyId}/units': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/properties/${w.property.id}/units`))
            .set('Authorization', as)
            .send({ reference: 'Intruder', type: UnitType.Room }),
      ],
    },
    'GET /api/v1/units/{unitId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/units/${w.unit.id}`))
            .set('Authorization', as),
      ],
    },
    'PATCH /api/v1/units/{unitId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .patch(api(`/units/${w.unit.id}`))
            .set('Authorization', as)
            .send({ capacity: 99 }),
      ],
    },
    'DELETE /api/v1/units/{unitId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/units/${w.unit.id}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/listings': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/organizations/${w.victim.id}/listings`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/organizations/{organizationId}/listings': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/organizations/${w.victim.id}/listings`))
            .set('Authorization', as)
            .send({
              propertyId: w.property.id,
              intent: ListingIntent.Sale,
              title: 'Intruder listing',
            }),
      ],
    },
    'GET /api/v1/listings/{listingId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/listings/${w.listing.id}`))
            .set('Authorization', as),
      ],
    },
    'PATCH /api/v1/listings/{listingId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .patch(api(`/listings/${w.listing.id}`))
            .set('Authorization', as)
            .send({ title: 'Tampered title' }),
      ],
    },
    'DELETE /api/v1/listings/{listingId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/listings/${w.listing.id}`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/submissions': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/submissions`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/pauses': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/pauses`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/withdrawals': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/withdrawals`))
            .set('Authorization', as)
            .send({ reason: 'Not yours to withdraw' }),
      ],
    },
    'POST /api/v1/listings/{listingId}/completions': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/completions`))
            .set('Authorization', as)
            .send({ outcome: 'sold' }),
      ],
    },
    'GET /api/v1/listings/{listingId}/revisions': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/listings/${w.listing.id}/revisions`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/publications': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/publications`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/media': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/media`))
            .send({ contentType: 'image/jpeg', byteSize: 100, rightsConfirmed: true })
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/listings/{listingId}/media': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/listings/${w.listing.id}/media`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/properties/{propertyId}/images': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/properties/${w.property.id}/images`))
            .set('Authorization', as)
            .attach('file', jpegWithLocation(), 'rival.jpg'),
      ],
    },
    'GET /api/v1/properties/{propertyId}/images': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/properties/${w.property.id}/images`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/units/{unitId}/images': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/units/${w.unit.id}/images`))
            .set('Authorization', as)
            .attach('file', jpegWithLocation(), 'rival.jpg'),
      ],
    },
    'GET /api/v1/units/{unitId}/images': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/units/${w.unit.id}/images`))
            .set('Authorization', as),
      ],
    },
    // The victim's gallery holds a photo, so a 404 means hidden, not absent.
    'GET /api/v1/property-images/{imageId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/property-images/${w.imageId}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/property-images/{imageId}/content': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/property-images/${w.imageId}/content`))
            .set('Authorization', as),
      ],
    },
    'DELETE /api/v1/property-images/{imageId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/property-images/${w.imageId}`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listings/{listingId}/gallery-photos': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/gallery-photos`))
            .set('Authorization', as)
            .send({ propertyImageId: w.imageId }),
      ],
    },
    'POST /api/v1/listings/{listingId}/media-links': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listings/${w.listing.id}/media-links`))
            .send({ kind: 'video_link', url: 'https://vimeo.com/1', rightsConfirmed: true })
            .set('Authorization', as),
      ],
    },
    'DELETE /api/v1/media/{mediaId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/media/${w.linkId}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/media/{mediaId}/variants/{name}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/media/${w.linkId}/variants/display`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/media-uploads/{token}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .post(api(`/media-uploads/${w.uploadToken}`))
            .attach('file', jpegWithLocation(), {
              filename: 'photo.jpg',
              contentType: 'image/jpeg',
            })
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/published-listings/{listingId}': {
      status: 404,
      requests: [
        (w, as) =>
          http()
            .get(api(`/published-listings/${w.listing.id}`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/published-listings/{listingId}/address-releases': {
      status: 403,
      requests: [
        (w, as) =>
          http()
            .post(api(`/published-listings/${w.listing.id}/address-releases`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listing-reviews/{reviewId}/claims': {
      status: 403,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listing-reviews/${w.reviewId}/claims`))
            .set('Authorization', as),
      ],
    },
    'DELETE /api/v1/listing-reviews/{reviewId}/claims/current': {
      status: 403,
      requests: [
        (w, as) =>
          http()
            .delete(api(`/listing-reviews/${w.reviewId}/claims/current`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/listing-reviews/{reviewId}/decisions': {
      status: 403,
      requests: [
        (w, as) =>
          http()
            .post(api(`/listing-reviews/${w.reviewId}/decisions`))
            .send({ outcome: 'approved' })
            .set('Authorization', as),
      ],
    },
  };

  function identifierRoutes(): string[] {
    const document = buildOpenApiDocument(harness.app);
    const keys: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      if (
        !path.includes('{') ||
        !PHASE_3.some((prefix) => prefix.test(path)) ||
        LATER_PHASES.some((later) => later.test(path))
      ) {
        continue;
      }
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        if (item[method]) {
          keys.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    return keys.sort();
  }

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    const victimAdmin = await signedUpOverHttp(harness, 'victim.admin@example.test');
    const victimAgent = await signedUpOverHttp(harness, 'victim.agent@example.test');
    const rivalAdmin = await signedUpOverHttp(harness, 'rival.admin@example.test');
    const organizationOf = async (as: string, displayName: string) =>
      (
        await http()
          .post(api('/organizations'))
          .set('Authorization', as)
          .send({
            type: OrganizationType.Agency,
            legalName: `${displayName} Limited`,
            displayName,
            countryCode: 'GH',
          })
          .expect(201)
      ).body as OrganizationView;
    const victim = await organizationOf(victimAdmin, 'Victim Homes');
    await organizationOf(rivalAdmin, 'Rival Homes');

    const invitation = (
      await http()
        .post(api(`/organizations/${victim.id}/invitations`))
        .set('Authorization', victimAdmin)
        .send({ email: 'victim.agent@example.test', role: OrganizationRole.Agent })
        .expect(201)
    ).body as InvitationView;
    await http()
      .post(api(`/organization-invitations/${invitation.id}/acceptances`))
      .set('Authorization', victimAgent)
      .expect(201);

    const property = (
      await http()
        .post(api(`/organizations/${victim.id}/properties`))
        .set('Authorization', victimAgent)
        .send(PROPERTY_BODY)
        .expect(201)
    ).body as PropertyView;
    const unit = (
      await http()
        .post(api(`/properties/${property.id}/units`))
        .set('Authorization', victimAgent)
        .send({ reference: 'Flat 1', type: UnitType.Apartment, capacity: 1 })
        .expect(201)
    ).body as UnitView;

    const listing = (
      await http()
        .post(api(`/organizations/${victim.id}/listings`))
        .set('Authorization', victimAgent)
        .send({
          propertyId: property.id,
          unitId: unit.id,
          intent: ListingIntent.LongTermRent,
          title: 'Two-bedroom flat in Osu',
          price: { amount: { amountMinor: 8_500_00, currency: 'GHS' }, basis: 'per_month' },
        })
        .expect(201)
    ).body as ListingView;

    const link = (
      await http()
        .post(api(`/listings/${listing.id}/media-links`))
        .set('Authorization', victimAgent)
        .send({ kind: 'video_link', url: 'https://vimeo.com/123', rightsConfirmed: true })
        .expect(201)
    ).body as { id: string };
    const intent = (
      await http()
        .post(api(`/listings/${listing.id}/media`))
        .set('Authorization', victimAgent)
        .send({ contentType: 'image/jpeg', byteSize: 4096, rightsConfirmed: true })
        .expect(201)
    ).body as { upload: { url: string } };
    await http()
      .post(api(`/listings/${listing.id}/submissions`))
      .set('Authorization', victimAgent)
      .expect(201);
    const [review] = await (
      await getTestDataSource()
    ).query<Array<{ id: string }>>(
      `SELECT id FROM listing_reviews WHERE listing_id = $1 AND status = 'pending'`,
      [listing.id],
    );
    const submitted = (
      await http()
        .get(api(`/listings/${listing.id}`))
        .set('Authorization', victimAdmin)
        .expect(200)
    ).body as ListingView;

    const image = (
      await http()
        .post(api(`/properties/${property.id}/images`))
        .set('Authorization', victimAdmin)
        .attach('file', jpegWithLocation(), 'front.jpg')
        .expect(201)
    ).body as { id: string };

    world = {
      victim,
      victimAdmin,
      rivalAdmin,
      property,
      unit,
      listing: submitted,
      linkId: link.id,
      uploadToken: intent.upload.url.split('/').pop()!,
      reviewId: review!.id,
      imageId: image.id,
    };
  });

  afterAll(async () => {
    await harness.close();
  });

  it('has a case for every identifier-bearing route of this phase', () => {
    expect(Object.keys(CASES).sort()).toEqual(identifierRoutes());
  });

  it.each(Object.keys(CASES))('%s refuses another organization’s administrator', async (key) => {
    const { status, requests } = CASES[key]!;
    for (const request of requests) {
      const response = await request(world, world.rivalAdmin);
      expect({ key, status: response.status }).toEqual({ key, status });
    }
  });

  it('left the victim exactly as it was', async () => {
    const property = (
      await http()
        .get(api(`/properties/${world.property.id}`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as PropertyView;
    expect(property).toEqual(world.property);
    const unit = (
      await http()
        .get(api(`/units/${world.unit.id}`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as UnitView;
    expect(unit).toEqual(world.unit);
    const properties = (
      await http()
        .get(api(`/organizations/${world.victim.id}/properties`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as { items: PropertyView[] };
    expect(properties.items).toHaveLength(1);
    const listing = (
      await http()
        .get(api(`/listings/${world.listing.id}`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as ListingView;
    expect(listing).toEqual(world.listing);
  });
});
