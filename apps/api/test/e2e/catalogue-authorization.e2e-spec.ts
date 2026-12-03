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
  }

  /** Path prefixes of the routes this phase adds. */
  const PHASE_3 = [
    /^\/api\/v1\/organizations\/\{organizationId\}\/(properties|listings)\b/,
    /^\/api\/v1\/properties\//,
    /^\/api\/v1\/units\//,
    /^\/api\/v1\/listings\//,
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
  };

  function identifierRoutes(): string[] {
    const document = buildOpenApiDocument(harness.app);
    const keys: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      if (!path.includes('{') || !PHASE_3.some((prefix) => prefix.test(path))) {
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

    world = { victim, victimAdmin, rivalAdmin, property, unit, listing };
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
