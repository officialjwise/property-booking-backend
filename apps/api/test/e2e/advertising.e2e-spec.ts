import {
  AdCampaignState,
  AdChargeUnit,
  AdDeliveryStatus,
  AdPlacement,
  ErrorCode,
  OrganizationRole,
  SearchPlacement,
  type AdCampaignView,
  type AdPlacementCatalogue,
  type CursorPage,
  type ListingSearchPage,
  type PromotedListingsPage,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import {
  BROWSER,
  advertisingWorld,
  priceSlot,
  type AdvertisingWorld,
} from '../support/advertising-flows';
import { feeAdministrator } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { addMember, person } from '../support/organization-flows';

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

/**
 * Advertising over HTTP (ADS-008 to ADS-018): the rate card, a campaign's
 * life under an `Idempotency-Key`, a promoted result served, labelled and
 * clicked, and what the edge and the use-cases refuse. Who may do what is
 * driven off the generated API document, so a route added later is covered.
 */
describe('advertising over HTTP (ADS-008 to ADS-018)', () => {
  let harness: HttpApplicationHarness;
  let world: AdvertisingWorld;
  let owner: string;
  let agent: string;

  const http = () => harness.http();
  const campaigns = (suffix = '', organizationId = world.ownerOrganization) =>
    api(`/organizations/${organizationId}/ad-campaigns${suffix}`);
  const campaignBody = (overrides: Record<string, unknown> = {}) => ({
    listingId: world.listingId,
    name: 'Spring promotion',
    objective: 'reach',
    placements: [AdPlacement.SearchResult],
    pricingModel: 'fixed_price',
    budget: { amountMinor: 1_000, currency: 'GHS' },
    startsAt: harness.clock.now().toISOString(),
    endsAt: new Date(harness.clock.nowMs() + 30 * DAY_MS).toISOString(),
    ...overrides,
  });
  const started = async (key = 'campaign-1', overrides: Record<string, unknown> = {}) =>
    (
      await http()
        .post(campaigns())
        .set('Authorization', owner)
        .set('Idempotency-Key', key)
        .send(campaignBody(overrides))
        .expect(201)
    ).body as AdCampaignView;
  const searchAs = (userAgent: string | null, query = 'intent=long_term_rent&limit=10') => {
    const request = http().get(api(`/published-listings?${query}`));
    return userAgent === null ? request : request.set('User-Agent', userAgent);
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
    world = await advertisingWorld(harness);
    owner = `Bearer ${world.owner.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 100);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Click, 250);
    await priceSlot(harness, AdPlacement.HomepageFeature, AdChargeUnit.Impression, 300);
  });

  it('prices a slot only as a platform administrator, and publishes the rate card to anyone (ADS-009, ADS-010)', async () => {
    // Made first: signing a staff member in moves the clock.
    const administrator = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
    const rate = {
      placement: AdPlacement.LocalityFeature,
      chargeUnit: AdChargeUnit.Impression,
      price: { amountMinor: 200, currency: 'GHS' },
      effectiveFrom: harness.clock.now().toISOString(),
      reason: 'Launch rate card',
    };
    for (const who of [owner, agent]) {
      const refused = await http()
        .post(api('/admin/ad-placement-rates'))
        .set('Authorization', who)
        .send(rate)
        .expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    await http()
      .post(api('/admin/ad-placement-rates'))
      .set('Authorization', administrator)
      .send({ ...rate, price: { amountMinor: 0, currency: 'GHS' } })
      .expect(422);
    await http()
      .post(api('/admin/ad-placement-rates'))
      .set('Authorization', administrator)
      .send({ ...rate, auction: true })
      .expect(422);
    await http()
      .post(api('/admin/ad-placement-rates'))
      .set('Authorization', administrator)
      .send({ ...rate, effectiveFrom: new Date(harness.clock.nowMs() - 1_000).toISOString() })
      .expect(422);
    await http()
      .post(api('/admin/ad-placement-rates'))
      .set('Authorization', administrator)
      .send(rate)
      .expect(201);

    const catalogue = (await http().get(api('/ad-placements')).expect(200))
      .body as AdPlacementCatalogue;
    expect(catalogue.placements.map((slot) => [slot.placement, slot.maximumPerResponse])).toEqual([
      [AdPlacement.SearchResult, null],
      [AdPlacement.HomepageFeature, 4],
      [AdPlacement.LocalityFeature, 3],
    ]);
    expect(
      catalogue.rates.map((entry) => [entry.placement, entry.chargeUnit, entry.price.amountMinor]),
    ).toEqual(
      expect.arrayContaining([
        [AdPlacement.SearchResult, AdChargeUnit.Impression, 100],
        [AdPlacement.LocalityFeature, AdChargeUnit.Impression, 200],
      ]),
    );
  });

  it('starts a campaign once per key, serves it labelled promoted, counts a person’s click once, and shows the advertiser its figures', async () => {
    const unkeyed = await http()
      .post(campaigns())
      .set('Authorization', owner)
      .send(campaignBody())
      .expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);

    const view = await started();
    expect(view).toMatchObject({
      organizationId: world.ownerOrganization,
      listingId: world.listingId,
      objective: 'reach',
      placements: [
        { placement: AdPlacement.SearchResult, unitPrice: { amountMinor: 100, currency: 'GHS' } },
      ],
      pricingModel: 'fixed_price',
      chargeUnit: AdChargeUnit.Impression,
      budget: { amountMinor: 1_000, currency: 'GHS' },
      targeting: { localities: [] },
      state: AdCampaignState.Active,
      delivery: { status: AdDeliveryStatus.Delivering, reasons: [] },
      performance: {
        impressions: 0,
        clicks: 0,
        spent: { amountMinor: 0, currency: 'GHS' },
        remaining: { amountMinor: 1_000, currency: 'GHS' },
        billed: { amountMinor: 0, currency: 'GHS' },
        unbilled: { amountMinor: 0, currency: 'GHS' },
      },
      version: 1,
      endedAt: null,
    });
    const replay = await http()
      .post(campaigns())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'campaign-1')
      .send(campaignBody())
      .expect(201);
    expect(replay.body).toEqual(view);
    const listed = (await http().get(campaigns()).set('Authorization', owner).expect(200))
      .body as CursorPage<AdCampaignView>;
    expect(listed.items.map((item) => item.id)).toEqual([view.id]);

    // A person searching sees it first, labelled, with a token; an organic result has none.
    const page = (await searchAs(BROWSER).expect(200)).body as ListingSearchPage;
    expect(page.items.map((item) => [item.placement, item.clickToken === null])).toEqual([
      [SearchPlacement.Promoted, false],
      [SearchPlacement.Organic, true],
    ]);
    const token = page.items[0]!.clickToken!;
    // An automated client, or one that names none, is shown no paid placement at all.
    for (const userAgent of [
      null,
      'curl/8.4.0',
      'Googlebot/2.1 (+http://www.google.com/bot.html)',
    ]) {
      const seen = (await searchAs(userAgent).expect(200)).body as ListingSearchPage;
      expect(seen.items.map((item) => item.placement)).toEqual([SearchPlacement.Organic]);
    }

    const click = (userAgent: string) =>
      http().post(api('/ad-clicks')).set('User-Agent', userAgent).send({ clickToken: token });
    expect((await click('curl/8.4.0').expect(201)).body).toEqual({ counted: false });
    expect((await click(BROWSER).expect(201)).body).toEqual({ counted: true });
    expect((await click(BROWSER).expect(201)).body).toEqual({ counted: false });
    const forged = await http()
      .post(api('/ad-clicks'))
      .set('User-Agent', BROWSER)
      .send({ clickToken: `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}` })
      .expect(422);
    expect(forged.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);

    const seen = (
      await http()
        .get(campaigns(`/${view.id}`))
        .set('Authorization', owner)
        .expect(200)
    ).body as AdCampaignView;
    expect(seen.performance).toMatchObject({
      impressions: 1,
      clicks: 1,
      spent: { amountMinor: 100, currency: 'GHS' },
      remaining: { amountMinor: 900, currency: 'GHS' },
    });

    // Paused, it is not served; the advertiser is told why.
    const paused = (
      await http()
        .patch(campaigns(`/${view.id}`))
        .set('Authorization', owner)
        .set('Idempotency-Key', 'pause-campaign-1')
        .send({ version: 1, state: AdCampaignState.Paused })
        .expect(200)
    ).body as AdCampaignView;
    expect(paused.delivery).toEqual({
      status: AdDeliveryStatus.Stopped,
      reasons: ['paused_by_advertiser'],
    });
    const after = (await searchAs(`${BROWSER} another`).expect(200)).body as ListingSearchPage;
    expect(after.items.map((item) => item.placement)).toEqual([SearchPlacement.Organic]);
  });

  it('refuses at the edge or in the use-case what a campaign may not carry', async () => {
    const prohibited = await http()
      .post(campaigns())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'targeting-1')
      .send(
        campaignBody({
          targeting: {
            localities: ['East Legon'],
            gender: 'female',
            inferredIncome: 'high',
            latitude: 5.6037,
          },
        }),
      )
      .expect(422);
    expect(prohibited.body.error).toMatchObject({
      code: ErrorCode.AD_TARGETING_PROHIBITED,
      details: expect.arrayContaining([
        expect.objectContaining({ field: 'targeting.gender', rule: 'protected_attribute' }),
        expect.objectContaining({
          field: 'targeting.inferredIncome',
          rule: 'inferred_sensitive_characteristic',
        }),
        expect.objectContaining({ field: 'targeting.latitude', rule: 'individual_location' }),
      ]),
    });
    const auction = await http()
      .post(campaigns())
      .set('Authorization', owner)
      .set('Idempotency-Key', 'auction-1')
      .send(campaignBody({ pricingModel: 'auction' }))
      .expect(422);
    expect(auction.body.error.code).toBe(ErrorCode.AD_PRICING_MODEL_UNAVAILABLE);
    // The price is the rate card's: a request cannot name one, nor a spend.
    for (const [key, extra] of [
      ['price-key-1', { unitPrice: { amountMinor: 1, currency: 'GHS' } }],
      ['spend-key-1', { spent: { amountMinor: 0, currency: 'GHS' } }],
      ['state-key-1', { state: AdCampaignState.Active }],
    ] as const) {
      const refused = await http()
        .post(campaigns())
        .set('Authorization', owner)
        .set('Idempotency-Key', key)
        .send(campaignBody(extra))
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const view = await started();
    for (const [key, change] of [
      ['change-key-1', { version: 1, spentMinor: 0 }],
      ['change-key-2', { version: 1, placements: [AdPlacement.HomepageFeature] }],
      ['change-key-3', { version: 1, budgetMinor: 10.5 }],
    ] as const) {
      await http()
        .patch(campaigns(`/${view.id}`))
        .set('Authorization', owner)
        .set('Idempotency-Key', key)
        .send(change)
        .expect(422);
    }
    expect(
      (await harness.dataSource.query(`SELECT count(*)::int AS n FROM ad_campaigns`)) as unknown,
    ).toEqual([{ n: 1 }]);
  });

  it('cannot be asked to leave out or rename the promoted label (ADS-012)', async () => {
    await started();
    for (const query of [
      'intent=long_term_rent&promoted=false',
      'intent=long_term_rent&placement=organic',
      'intent=long_term_rent&label=none',
      'intent=long_term_rent&includePromoted=false',
      'intent=long_term_rent&sponsored=0',
    ]) {
      const refused = await searchAs(BROWSER, query).expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    for (const query of [
      'placement=homepage_feature&label=none',
      'placement=homepage_feature&promoted=false',
      'placement=search_result',
      'placement=homepage_feature&locality=Osu',
      'placement=locality_feature',
    ]) {
      const refused = await http()
        .get(api(`/promoted-listings?${query}`))
        .set('User-Agent', BROWSER)
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const homepage = await http()
      .get(api('/promoted-listings?placement=homepage_feature'))
      .set('User-Agent', BROWSER)
      .expect(200);
    expect((homepage.body as PromotedListingsPage).pageInfo.limit).toBe(4);
  });

  it('refuses another organization’s administrator on every campaign route, by prefix, and writes nothing (ADS-016)', async () => {
    // Every operation under the prefix, from the generated document, so a
    // route added later is covered without anyone remembering to add it.
    const document = buildOpenApiDocument(harness.app);
    const prefix = api('/organizations/{organizationId}/ad-campaigns');
    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      path.startsWith(prefix)
        ? (['get', 'post', 'put', 'patch', 'delete'] as const)
            .filter((method) => item[method])
            .map((method) => ({ method, path }))
        : [],
    );
    expect(operations.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort()).toEqual([
      'GET /api/v1/organizations/{organizationId}/ad-campaigns',
      'GET /api/v1/organizations/{organizationId}/ad-campaigns/{campaignId}',
      'GET /api/v1/organizations/{organizationId}/ad-campaigns/{campaignId}/bills',
      'PATCH /api/v1/organizations/{organizationId}/ad-campaigns/{campaignId}',
      'POST /api/v1/organizations/{organizationId}/ad-campaigns',
    ]);

    const view = await started();
    await searchAs(BROWSER).expect(200);
    const snapshot = () =>
      harness.dataSource.query(
        `SELECT (SELECT count(*) FROM ad_campaigns WHERE organization_id = $1)::int AS campaigns,
                (SELECT count(*) FROM ad_campaign_placements WHERE organization_id = $1)::int AS placements,
                (SELECT count(*) FROM ad_deliveries WHERE organization_id = $1)::int AS deliveries,
                (SELECT count(*) FROM ad_campaign_bills WHERE organization_id = $1)::int AS bills,
                (SELECT count(*) FROM ledger_postings WHERE kind = 'advertising_billed')::int AS postings,
                (SELECT count(*) FROM audit_events WHERE action LIKE 'ad_campaign.%')::int AS audits,
                (SELECT row_to_json(c) FROM ad_campaigns c WHERE c.id = $2)::text AS campaign`,
        [world.ownerOrganization, view.id],
      );
    const before = await snapshot();

    const send = (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      path: string,
      who: string,
    ) => {
      const url = path
        .replace('{organizationId}', world.ownerOrganization)
        .replace('{campaignId}', view.id);
      let request = http()[method](url).set('Authorization', who);
      if (method === 'post') {
        request = request
          .set('Idempotency-Key', `rival-${method}-${path.length}`)
          .send(campaignBody({ name: 'Rival takeover' }));
      } else if (method === 'patch') {
        request = request
          .set('Idempotency-Key', `rival-${method}-${path.length}`)
          .send({ version: 1, state: AdCampaignState.Ended });
      }
      return request;
    };
    for (const { method, path } of operations) {
      const response = await send(method, path, agent);
      expect({ route: `${method.toUpperCase()} ${path}`, status: response.status }).toEqual({
        route: `${method.toUpperCase()} ${path}`,
        status: 404,
      });
      expect(response.body.error.code).toBe(ErrorCode.NOT_FOUND);
      const anonymous = await http()[method](
        path.replace('{organizationId}', world.ownerOrganization).replace('{campaignId}', view.id),
      );
      expect(anonymous.status).toBe(401);
    }
    // Its own member without the administrator role reads, and changes nothing.
    const member = await person(harness, 'member@owner.test');
    await addMember(harness, world.owner, world.ownerOrganization, member, OrganizationRole.Agent);
    for (const { method, path } of operations) {
      const response = await send(method, path, `Bearer ${member.accessToken}`);
      expect({ route: `${method.toUpperCase()} ${path}`, status: response.status }).toEqual({
        route: `${method.toUpperCase()} ${path}`,
        status: method === 'get' ? 200 : 403,
      });
    }
    expect(await snapshot()).toEqual(before);
  });
});
