import {
  ChannelAdapterStatus,
  ErrorCode,
  ListingIntent,
  PartnerAccessRefusal,
  PartnerFeedField,
  PlatformRole,
  type IssuedPartnerCredential,
  type PartnerFeedPage,
  type PartnerView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { feeAdministrator } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { staffPerson } from '../support/organization-flows';
import { contractedPartner, syncFeeds, type Partner } from '../support/partner-flows';
import { entitled } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/**
 * Partners over HTTP (PRT-001 to PRT-014, PRT-024; INV-E1, INV-E2, INV-E4).
 * The partner surface answers a partner's own key and nothing else, a
 * partner key answers nowhere else, and partner administration is a
 * platform administrator's, freshly re-authenticated. Each is driven off
 * the generated API document, so a route added later is covered.
 */
describe('partners over HTTP (PRT-001 to PRT-014, INV-E2)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld & { readonly listingId: string };
  let admin: string;

  const http = () => harness.http();
  const operations = () => {
    const document = buildOpenApiDocument(harness.app);
    return Object.entries(document.paths).flatMap(([path, item]) =>
      (['get', 'post', 'put', 'patch', 'delete'] as const)
        .filter((method) => item[method])
        .map((method) => ({ method, path, key: `${method.toUpperCase()} ${path}` })),
    );
  };
  const concrete = (path: string, partnerId = '00000000-0000-4000-8000-000000000000') =>
    path
      .replace('{partnerId}', partnerId)
      .replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000000');
  const send = (method: Method, url: string, headers: Record<string, string>) => {
    let request = http()[method](url);
    for (const [name, value] of Object.entries(headers)) request = request.set(name, value);
    return method === 'get' || method === 'delete' ? request : request.send({});
  };
  /** Every row of every table, summarised: a refused request changes none. */
  const fingerprint = async () => {
    const tables = await harness.dataSource.query<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const prints: Record<string, string> = {};
    for (const { tablename } of tables) {
      const [row] = await harness.dataSource.query<Array<{ print: string }>>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS print FROM "${tablename}" t`,
      );
      prints[tablename] = row!.print;
    }
    return prints;
  };

  beforeAll(async () => {
    harness = await bootHttpApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    const base = await catalogueWorld(harness);
    const listingId = await readyListing(harness, base, await moderatorOf(harness), 'owner');
    await publish(harness, base.owner, listingId);
    await harness.deliverOutbox();
    await entitled(harness, base.owner, base.ownerOrganization);
    world = { ...base, listingId };
    admin = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
  });

  it('registers a partner, records its contract and scope, issues its key once, and serves exactly that scope to that key (PRT-001 to PRT-008)', async () => {
    const created = await http()
      .post(api('/admin/partners'))
      .set('Authorization', admin)
      .send({
        legalName: 'Coastal Homes Portal Ltd',
        type: 'distribution',
        contactName: 'Partner Desk',
        contactEmail: 'feeds@partner.test',
        rateLimitPerMinute: 60,
        dailyItemVolume: 1_000,
      })
      .expect(201);
    const partner = created.body as PartnerView;
    expect(partner).toMatchObject({ scope: null, accessRefusal: PartnerAccessRefusal.NoContract });

    const contracted = await http()
      .patch(api(`/admin/partners/${partner.id}`))
      .set('Authorization', admin)
      .send({
        contract: {
          reference: 'PA-2027-014',
          startsAt: START,
          endsAt: new Date(Date.parse(START) + 365 * DAY_MS).toISOString(),
        },
        version: 1,
      })
      .expect(200);
    expect(contracted.body).toMatchObject({
      accessRefusal: PartnerAccessRefusal.NoScope,
      version: 2,
    });

    // The edge refuses a field outside the catalogue, and anything it does not know.
    for (const body of [
      { fields: ['title', 'ownerEmail'], intents: ['long_term_rent'], reason: 'Wider.' },
      {
        fields: ['title'],
        intents: ['long_term_rent'],
        reason: 'Wider.',
        includePersonalData: true,
      },
    ]) {
      const refused = await http()
        .post(api(`/admin/partners/${partner.id}/scopes`))
        .set('Authorization', admin)
        .send(body)
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    await http()
      .post(api(`/admin/partners/${partner.id}/scopes`))
      .set('Authorization', admin)
      .send({
        fields: [PartnerFeedField.Title, PartnerFeedField.Price],
        intents: [ListingIntent.LongTermRent],
        reason: 'Schedule 2 of the distribution agreement.',
      })
      .expect(201);
    const issued = (
      await http()
        .post(api(`/admin/partners/${partner.id}/credentials`))
        .set('Authorization', admin)
        .send({ environment: 'sandbox', integration: 'listing-sync' })
        .expect(201)
    ).body as IssuedPartnerCredential;
    expect(Object.keys(issued).sort()).toEqual(['credential', 'key']);
    expect(issued.key).toMatch(/^ppk_/);

    await syncFeeds(harness);
    const read = await http()
      .get(api('/partner/listing-changes'))
      .set('X-Partner-Key', issued.key)
      .expect(200);
    const page = read.body as PartnerFeedPage;
    expect(page.items).toHaveLength(1);
    const [change] = page.items;
    expect(change).toMatchObject({ listingId: world.listingId, change: 'upsert' });
    expect(Object.keys(change!.change === 'upsert' ? change!.listing : {}).sort()).toEqual([
      'listingId',
      'price',
      'title',
    ]);
    // Logged against the partner, under the request’s correlation id.
    expect(
      await harness.dataSource.query(
        `SELECT status_code, items_served, correlation_id FROM partner_access_log WHERE partner_id = $1`,
        [partner.id],
      ),
    ).toEqual([
      {
        status_code: 200,
        items_served: 1,
        correlation_id: read.headers['x-correlation-id'] as string,
      },
    ]);
    await http().get(api('/partner/profile')).set('X-Partner-Key', issued.key).expect(200);
    // A page is capped at 100.
    await http()
      .get(api('/partner/listing-changes?limit=101'))
      .set('X-Partner-Key', issued.key)
      .expect(422);

    // The credentials as an administrator sees them: never a secret or a hash.
    const listed = await http()
      .get(api(`/admin/partners/${partner.id}/credentials`))
      .set('Authorization', admin)
      .expect(200);
    const secret = issued.key.split('_')[2]!;
    expect(JSON.stringify(listed.body)).not.toContain(secret);
    expect(JSON.stringify(listed.body)).not.toMatch(/secret|hash/i);
    await http()
      .get(api(`/admin/partners/${partner.id}/access-log`))
      .set('Authorization', admin)
      .expect(200);

    // Revoked: the key stops at once.
    await http()
      .delete(api(`/admin/partners/${partner.id}/credentials/${issued.credential.id}`))
      .set('Authorization', admin)
      .expect(204);
    const refused = await http()
      .get(api('/partner/listing-changes'))
      .set('X-Partner-Key', issued.key)
      .expect(401);
    expect(refused.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
  });

  it('refuses a partner key on every route outside the partner surface, before anything runs, and writes nothing (INV-E2, PRT-014)', async () => {
    const partner: Partner = await contractedPartner(harness);
    await syncFeeds(harness);
    const elsewhere = operations().filter(({ path }) => !path.startsWith(api('/partner/')));
    expect(elsewhere.length).toBeGreaterThan(200);
    const before = await fingerprint();
    for (const { method, path, key } of elsewhere) {
      // With the key alone, and with an administrator's session beside it.
      const withKey: ReadonlyArray<Record<string, string>> = [
        { 'X-Partner-Key': partner.key },
        { 'X-Partner-Key': partner.key, Authorization: admin },
      ];
      for (const headers of withKey) {
        const response = await send(method, concrete(path), headers);
        expect({
          key,
          status: response.status,
          code: response.body?.error?.code as unknown,
        }).toEqual({
          key,
          status: 403,
          code: ErrorCode.PARTNER_SURFACE_ONLY,
        });
      }
    }
    expect(await fingerprint()).toEqual(before);

    // The partner surface takes the key and nothing else: no session stands in for it.
    const surface = operations().filter(({ path }) => path.startsWith(api('/partner/')));
    expect(surface.map(({ key }) => key).sort()).toEqual([
      'GET /api/v1/partner/listing-changes',
      'GET /api/v1/partner/profile',
      'GET /api/v1/partner/referral-report',
    ]);
    for (const { method, path } of surface) {
      const withoutKey: ReadonlyArray<Record<string, string>> = [
        {},
        { Authorization: admin },
        { Authorization: `Bearer ${partner.key}` },
      ];
      for (const headers of withoutKey) {
        const response = await send(method, path, headers);
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
      }
      await send(method, path, { 'X-Partner-Key': partner.key }).expect(200);
    }
  });

  it('keeps partner administration to a platform administrator, freshly re-authenticated for every change, and writes nothing for anyone else (PRT-006)', async () => {
    const partner = await contractedPartner(harness);
    const routes = operations().filter(({ path }) =>
      [api('/admin/partners'), api('/admin/channel-adapters')].some((prefix) =>
        path.startsWith(prefix),
      ),
    );
    expect(routes.map(({ key }) => key).sort()).toEqual([
      'DELETE /api/v1/admin/partners/{partnerId}/credentials/{credentialId}',
      'GET /api/v1/admin/channel-adapters',
      'GET /api/v1/admin/partners',
      'GET /api/v1/admin/partners/{partnerId}',
      'GET /api/v1/admin/partners/{partnerId}/access-log',
      'GET /api/v1/admin/partners/{partnerId}/credentials',
      'PATCH /api/v1/admin/partners/{partnerId}',
      'POST /api/v1/admin/partners',
      'POST /api/v1/admin/partners/{partnerId}/credentials',
      'POST /api/v1/admin/partners/{partnerId}/referral-links',
      'POST /api/v1/admin/partners/{partnerId}/referral-terms',
      'POST /api/v1/admin/partners/{partnerId}/scopes',
    ]);
    const support = `Bearer ${(await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent])).accessToken}`;
    const owner = `Bearer ${world.owner.accessToken}`;
    const stale = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
    harness.clock.advanceMinutes(6);
    const before = await fingerprint();
    const url = (path: string) => concrete(path, partner.id);

    for (const { method, path, key } of routes) {
      const anonymous = await send(method, url(path), {});
      expect({ key, status: anonymous.status }).toEqual({ key, status: 401 });
      for (const who of [support, owner]) {
        const response = await send(method, url(path), { Authorization: who });
        expect({ key, status: response.status }).toEqual({ key, status: 403 });
      }
      if (method !== 'get') {
        // A platform administrator, signed in more than five minutes ago: every change needs a fresh sign-in.
        const response = await send(method, url(path), { Authorization: stale });
        expect({
          key,
          status: response.status,
          code: response.body?.error?.code as unknown,
        }).toEqual({
          key,
          status: 403,
          code: ErrorCode.STEP_UP_REQUIRED,
        });
      } else {
        const response = await send(method, url(path), { Authorization: stale });
        expect({ key, status: response.status }).toEqual({ key, status: 200 });
      }
    }
    expect(await fingerprint()).toEqual(before);
  });

  it('reports every channel adapter unconfigured, and the contract has no other word for it (PRT-024, INV-E4)', async () => {
    const response = await http()
      .get(api('/admin/channel-adapters'))
      .set('Authorization', admin)
      .expect(200);
    expect(response.body.items).toEqual([
      expect.objectContaining({
        code: 'outbound-channel',
        status: ChannelAdapterStatus.Unconfigured,
        featureEnabled: false,
      }),
    ]);
    const document = buildOpenApiDocument(harness.app) as unknown as {
      components: { schemas: Record<string, { properties: Record<string, { enum?: string[] }> }> };
    };
    expect(document.components.schemas.ChannelAdapterViewDto!.properties.status!.enum).toEqual([
      ChannelAdapterStatus.Unconfigured,
    ]);
  });
});
