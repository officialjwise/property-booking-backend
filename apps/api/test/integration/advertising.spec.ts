import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { runWithContext } from '../../src/common/correlation/request-context';
import {
  AdCampaignState,
  AdDeliveryStop,
  AdPricingModel,
  ErrorCode,
  LedgerAccountType,
  LedgerPostingKind,
  ListingIntent,
  ModeratedContentType,
  PlatformRole,
  SearchPlacement,
  type ListingSearchPage,
} from '@officialjwise/property-booking-contracts';
import { AdvertisingBillingJob } from '../../src/modules/advertising/application/ad-billing';
import {
  ChangeAdCampaignUseCase,
  GetAdCampaignUseCase,
  ListAdCampaignBillsUseCase,
  type AdCampaignRecord,
} from '../../src/modules/advertising/application/ad-campaigns.use-cases';
import {
  AdDelivery,
  type ServedPromotion,
} from '../../src/modules/advertising/application/ad-delivery';
import { GetAdPlacementCatalogueUseCase } from '../../src/modules/advertising/application/ad-placements.use-cases';
import type { Viewer } from '../../src/modules/advertising/domain/advertising-rules';
import { ListingFeeLapseJob } from '../../src/modules/fees/application/fee-publication';
import { Ledger } from '../../src/modules/ledger/application/ledger';
import {
  credit,
  debit,
  platformAccount,
  receivableAccount,
} from '../../src/modules/ledger/domain/posting';
import { WithdrawListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import {
  ReinstateOrganizationUseCase,
  SuspendOrganizationUseCase,
} from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { PromotedListingsUseCase } from '../../src/modules/search/application/promoted-listings.use-case';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { CreateSearchPromotionUseCase } from '../../src/modules/search/application/search-promotions.use-cases';
import { criteriaFrom, type RawSearchInput } from '../../src/modules/search/domain/search-criteria';
import { truncateAll } from '../database-harness';
import {
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  BROWSER,
  advertisingWorld,
  ledgerOfSpend,
  priceSlot,
  startCampaign,
  viewer,
  type AdvertisingWorld,
} from '../support/advertising-flows';
import { publish, readyListing, takenDown } from '../support/catalogue-flows';
import {
  applyFeeEvent,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson } from '../support/organization-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly details?: ReadonlyArray<{ field: string; rule: string }>;
}

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

/**
 * Phase 8 slice 2: advertising (ADS-008 to ADS-018). The hard cap, ADS-014,
 * has its own spec, `advertising-budget.spec.ts`; starting a campaign with
 * payment collection off, `advertising-billing-off.spec.ts`.
 */
describe('advertising (ADS-008 to ADS-018)', () => {
  let harness: ApplicationHarness;
  let world: AdvertisingWorld;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const delivery = () => use(AdDelivery);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as { driverError?: Refusal }).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const search = (limit = 10, who: Viewer = viewer(1), input: Partial<RawSearchInput> = {}) =>
    use(SearchListingsUseCase).execute(
      criteriaFrom({ intent: ListingIntent.LongTermRent, ...input }),
      { limit },
      who,
    );
  const promotedOf = (page: ListingSearchPage) =>
    page.items.filter((item) => item.placement === SearchPlacement.Promoted);
  const promotedNow = async (who: Viewer = viewer(1)) => promotedOf(await search(10, who));
  const recordOf = async (record: AdCampaignRecord) =>
    use(GetAdCampaignUseCase).execute(
      await (await signedInAgain(harness, world.owner)).subject(),
      record.campaign.organizationId,
      record.campaign.id,
    );
  const stopsOf = async (record: AdCampaignRecord) => (await recordOf(record)).stops;
  const asCandidate = (record: AdCampaignRecord) => ({
    campaignId: record.campaign.id,
    organizationId: record.campaign.organizationId,
    listingId: record.campaign.listingId,
  });
  /** Another published listing of the owner's, indexed. */
  const anotherListing = async (): Promise<string> => {
    const listingId = await readyListing(harness, world, world.moderator, 'owner');
    await publish(harness, world.owner, listingId);
    await harness.deliverOutbox();
    return listingId;
  };
  /** A copy of a campaign's row under a new id, written by raw SQL, as any writer could. */
  const rawCampaign = async (
    manager: EntityManager,
    from: AdCampaignRecord,
    columns: { readonly pricingModel?: string; readonly localities?: readonly string[] } = {},
  ): Promise<string> => {
    const id = randomUUID();
    await manager.query(
      `INSERT INTO ad_campaigns (id, organization_id, listing_id, name, objective, placements,
         pricing_model, charge_unit, currency, budget_minor, target_localities, starts_at, ends_at,
         state, created_by, created_at, updated_at)
       SELECT $1, organization_id, listing_id, 'Raw', objective, placements,
              coalesce($3, pricing_model), charge_unit, currency, budget_minor,
              coalesce($4::text[], target_localities), starts_at, ends_at, 'active', created_by,
              created_at, updated_at
         FROM ad_campaigns WHERE id = $2`,
      [id, from.campaign.id, columns.pricingModel ?? null, columns.localities ?? null],
    );
    return id;
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await advertisingWorld(harness);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 100);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Click, 250);
    await priceSlot(harness, AdPlacement.HomepageFeature, AdChargeUnit.Impression, 300);
    await priceSlot(harness, AdPlacement.LocalityFeature, AdChargeUnit.Impression, 200);
  });

  /* ================================================================ the campaign */

  describe('a campaign and its prices (ADS-008 to ADS-011)', () => {
    it('carries its organization, objective, placements, budget, schedule, pricing model and state, each placement at the rate card’s price', async () => {
      const record = await startCampaign(harness, world, {
        placements: [AdPlacement.SearchResult, AdPlacement.LocalityFeature],
        targeting: { localities: ['Airport Residential Area'] },
        budgetMinor: 5_000,
      });

      expect(record.campaign).toMatchObject({
        organizationId: world.ownerOrganization,
        listingId: world.listingId,
        objective: AdObjective.Reach,
        placements: [AdPlacement.SearchResult, AdPlacement.LocalityFeature],
        pricingModel: AdPricingModel.FixedPrice,
        chargeUnit: AdChargeUnit.Impression,
        budgetMinor: '5000',
        spentMinor: '0',
        currency: 'GHS',
        state: AdCampaignState.Active,
        targetLocalities: ['Airport Residential Area'],
      });
      expect(record.campaign.endsAt.getTime()).toBeGreaterThan(record.campaign.startsAt.getTime());
      expect(
        record.placements.map((placement) => [placement.placement, placement.unitPriceMinor]),
      ).toEqual([
        [AdPlacement.SearchResult, '100'],
        [AdPlacement.LocalityFeature, '200'],
      ]);
      expect(record.stops).toEqual([]);

      // A new price applies to campaigns started from then; this one keeps its own.
      harness.clock.advanceSeconds(60);
      await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 175);
      expect((await recordOf(record)).placements[0]!.unitPriceMinor).toBe('100');
      const later = await startCampaign(harness, world);
      expect(later.placements[0]!.unitPriceMinor).toBe('175');
    });

    it('lists the defined slots with their stated maxima, and the prices in force (ADS-009)', async () => {
      const catalogue = await use(GetAdPlacementCatalogueUseCase).execute();

      expect(
        catalogue.placements.map((slot) => [
          slot.placement,
          slot.maximumPerResponse,
          slot.maximumSharePercent,
        ]),
      ).toEqual([
        [AdPlacement.SearchResult, null, harness.config.search.promotedMaxPercent],
        [AdPlacement.HomepageFeature, 4, null],
        [AdPlacement.LocalityFeature, 3, null],
      ]);
      expect(
        catalogue.rates.map((rate) => [rate.placement, rate.chargeUnit, rate.priceMinor]),
      ).toEqual(
        expect.arrayContaining([
          [AdPlacement.SearchResult, AdChargeUnit.Impression, '100'],
          [AdPlacement.SearchResult, AdChargeUnit.Click, '250'],
          [AdPlacement.HomepageFeature, AdChargeUnit.Impression, '300'],
          [AdPlacement.LocalityFeature, AdChargeUnit.Impression, '200'],
        ]),
      );
    });

    it('refuses an auction by name, an unpriced slot, a slot named twice, and a budget that buys nothing at the dearest slot (ADS-010, ADS-011)', async () => {
      expect(
        await refusalOf(() =>
          startCampaign(harness, world, { pricingModel: AdPricingModel.Auction }),
        ),
      ).toMatchObject({ code: ErrorCode.AD_PRICING_MODEL_UNAVAILABLE });
      expect(
        await refusalOf(() =>
          startCampaign(harness, world, {
            objective: AdObjective.Traffic,
            placements: [AdPlacement.HomepageFeature],
          }),
        ),
      ).toMatchObject({ code: ErrorCode.AD_PLACEMENT_NOT_PRICED });
      expect(
        await refusalOf(() => startCampaign(harness, world, { currency: 'USD' })),
      ).toMatchObject({ code: ErrorCode.AD_PLACEMENT_NOT_PRICED });
      expect(
        await refusalOf(() =>
          startCampaign(harness, world, {
            placements: [AdPlacement.SearchResult, AdPlacement.SearchResult],
          }),
        ),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(
        await refusalOf(() =>
          startCampaign(harness, world, {
            placements: [AdPlacement.SearchResult, AdPlacement.HomepageFeature],
            budgetMinor: 200,
          }),
        ),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(await query(`SELECT id FROM ad_campaigns`)).toEqual([]);
    });

    it('records the pricing model and unit price on every delivery, and the database holds a campaign to the rate card (ADS-010)', async () => {
      const record = await startCampaign(harness, world, { objective: AdObjective.Traffic });
      const [served] = await delivery().serve(
        AdPlacement.SearchResult,
        [asCandidate(record)],
        viewer(1),
        1,
      );
      expect(await delivery().recordClick(served!.clickToken, viewer(1))).toBe(true);

      expect(
        await query(
          `SELECT kind, pricing_model, unit_price_minor::int AS unit, charged_minor::int AS charged
             FROM ad_deliveries ORDER BY kind DESC`,
        ),
      ).toEqual([
        { kind: 'impression', pricing_model: 'fixed_price', unit: 250, charged: 0 },
        { kind: 'click', pricing_model: 'fixed_price', unit: 250, charged: 250 },
      ]);

      // A campaign with no price for a slot it names is refused at commit...
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction((manager) => rawCampaign(manager, record)),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_placements_priced' });
      // ...and one priced off the card, by the composite key to the rate.
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            const id = await rawCampaign(manager, record);
            await manager.query(
              `INSERT INTO ad_campaign_placements
                 (campaign_id, organization_id, placement, currency, charge_unit, rate_id, unit_price_minor)
               SELECT $1, organization_id, placement, currency, charge_unit, rate_id, 1
                 FROM ad_campaign_placements WHERE campaign_id = $2`,
              [id, record.campaign.id],
            );
          }),
        ),
      ).toMatchObject({ code: '23503', constraint: 'ad_campaign_placements_rate_terms' });
      // There is no auction to record, and a price once set never changes.
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction((manager) =>
            rawCampaign(manager, record, { pricingModel: 'auction' }),
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_pricing_valid' });
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_campaign_placements SET unit_price_minor = 1 WHERE campaign_id = $1`, [
            record.campaign.id,
          ]),
        ),
      ).toMatchObject({ code: '0A000' });
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_deliveries SET unit_price_minor = 1 WHERE campaign_id = $1`, [
            record.campaign.id,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_append_only' });
    });

    it('pauses, resumes and ends, and an ended campaign never changes again', async () => {
      const record = await startCampaign(harness, world);
      const change = async (version: number, values: Record<string, unknown>) =>
        use(ChangeAdCampaignUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          record.campaign.id,
          { version, ...values },
        );

      const paused = await change(1, { state: AdCampaignState.Paused });
      expect(paused.stops).toEqual([AdDeliveryStop.PausedByAdvertiser]);
      expect(await promotedNow()).toEqual([]);
      const resumed = await change(2, { state: AdCampaignState.Active, name: 'Renamed' });
      expect(resumed.stops).toEqual([]);
      expect((await promotedNow()).map((item) => item.listingId)).toEqual([world.listingId]);
      expect(await refusalOf(() => change(2, { name: 'Stale' }))).toMatchObject({
        code: ErrorCode.STALE_VERSION,
      });
      const ended = await change(3, { state: AdCampaignState.Ended });
      expect(ended.stops).toEqual([AdDeliveryStop.Ended]);
      expect(await promotedNow(viewer(2))).toEqual([]);
      expect(await refusalOf(() => change(4, { state: AdCampaignState.Active }))).toMatchObject({
        code: ErrorCode.AD_CAMPAIGN_STATE_INVALID,
      });
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_campaigns SET state = 'active', ended_at = NULL WHERE id = $1`, [
            record.campaign.id,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_ended_final' });
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_campaigns SET ends_at = ends_at + interval '1 day' WHERE id = $1`, [
            record.campaign.id,
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_terms_fixed' });
      expect(
        await refusalOf(() =>
          query(`DELETE FROM ad_campaigns WHERE id = $1`, [record.campaign.id]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_never_deleted' });
    });
  });

  /* ======================================================= labelled where it shows */

  describe('served, labelled, in the slots search already had (ADS-009, ADS-012)', () => {
    it('opens the first page labelled promoted, with a click token, and never moves an organic result', async () => {
      const organic = (await search(10)).items.map((item) => item.listingId);
      await startCampaign(harness, world);

      const page = await search(10);

      expect(
        page.items.map((item) => [item.listingId, item.placement, item.clickToken !== null]),
      ).toEqual([
        [world.listingId, SearchPlacement.Promoted, true],
        [world.listingId, SearchPlacement.Organic, false],
      ]);
      expect(
        page.items
          .filter((item) => item.placement === SearchPlacement.Organic)
          .map((item) => item.listingId),
      ).toEqual(organic);
      // Shown only where the listing matches the query.
      expect((await search(10, viewer(2), { minBedrooms: 9 })).items).toEqual([]);
      // A page too small for a promoted slot shows none.
      expect((await search(4)).items.map((item) => item.placement)).toEqual([
        SearchPlacement.Organic,
      ]);
    });

    it('shares the one cap with the platform’s own promotions, which come first', async () => {
      const agencyListing = await readyListing(harness, world, world.moderator, 'agency');
      await publish(harness, world.agent, agencyListing);
      await harness.deliverOutbox();
      const staff = await staffPerson(harness, 'house@platform.test', [PlatformRole.Administrator]);
      await use(CreateSearchPromotionUseCase).execute(await staff.subject(), {
        listingId: agencyListing,
        startsAt: harness.clock.now(),
        endsAt: new Date(harness.clock.nowMs() + 7 * DAY_MS),
        reason: 'Order 2027-0001.',
      });
      const record = await startCampaign(harness, world);

      // A page of ten has two promoted slots: the platform's first, then the campaign's.
      expect(
        promotedOf(await search(10)).map((item) => [item.listingId, item.clickToken !== null]),
      ).toEqual([
        [agencyListing, false],
        [world.listingId, true],
      ]);
      // A page of five has one: the platform's. The campaign is neither shown nor counted.
      const before = await ledgerOfSpend(harness, record.campaign.id);
      expect(promotedOf(await search(5, viewer(7))).map((item) => item.listingId)).toEqual([
        agencyListing,
      ]);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toEqual(before);
    });

    it('serves the feature slots, each result labelled promoted, with the slot’s maximum as the page size', async () => {
      const homepage = await startCampaign(harness, world, {
        placements: [AdPlacement.HomepageFeature],
      });
      await startCampaign(harness, world, {
        placements: [AdPlacement.LocalityFeature],
        targeting: { localities: ['Airport Residential Area'] },
      });
      const features = use(PromotedListingsUseCase);

      const home = await features.execute(AdPlacement.HomepageFeature, null, viewer(1));
      expect(home.items.map((item) => [item.listingId, item.placement])).toEqual([
        [world.listingId, SearchPlacement.Promoted],
      ]);
      expect(home.items[0]!.clickToken).toEqual(expect.any(String));
      expect(home.pageInfo).toEqual({ nextCursor: null, hasNextPage: false, limit: 4 });
      expect((await ledgerOfSpend(harness, homepage.campaign.id)).spent).toBe(300);

      const there = await features.execute(
        AdPlacement.LocalityFeature,
        'airport residential area',
        viewer(1),
      );
      expect(there.items.map((item) => item.placement)).toEqual([SearchPlacement.Promoted]);
      expect(there.pageInfo.limit).toBe(3);
      expect(
        (await features.execute(AdPlacement.LocalityFeature, 'Cantonments', viewer(1))).items,
      ).toEqual([]);
      expect(
        await refusalOf(() => features.execute(AdPlacement.HomepageFeature, 'Osu', viewer(1))),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(
        await refusalOf(() => features.execute(AdPlacement.LocalityFeature, null, viewer(1))),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });

    it('never serves more than a feature slot’s stated maximum, however many campaigns could pay, and one result per listing', async () => {
      const listings = [world.listingId];
      for (let index = 0; index < 5; index += 1) {
        listings.push(await anotherListing());
      }
      for (const listingId of listings) {
        await startCampaign(harness, world, {
          listingId,
          placements: [AdPlacement.HomepageFeature],
        });
        await startCampaign(harness, world, {
          listingId,
          placements: [AdPlacement.LocalityFeature],
          targeting: { localities: ['Airport Residential Area'] },
        });
      }
      // A second homepage campaign for the first listing: still one result for it.
      await startCampaign(harness, world, { placements: [AdPlacement.HomepageFeature] });
      const features = use(PromotedListingsUseCase);

      const home = await features.execute(AdPlacement.HomepageFeature, null, viewer(3));
      const there = await features.execute(
        AdPlacement.LocalityFeature,
        'Airport Residential Area',
        viewer(3),
      );

      expect(home.items).toHaveLength(4);
      expect(new Set(home.items.map((item) => item.listingId)).size).toBe(4);
      expect(there.items).toHaveLength(3);
      expect(new Set(there.items.map((item) => item.listingId)).size).toBe(3);
      expect(
        await query(
          `SELECT placement, count(*)::int AS n FROM ad_deliveries GROUP BY placement ORDER BY placement`,
        ),
      ).toEqual([
        { placement: 'homepage_feature', n: 4 },
        { placement: 'locality_feature', n: 3 },
      ]);
    });
  });

  /* ========================================================== the publish gate */

  describe('only while the listing passes its publish gate (ADS-013)', () => {
    it('is refused for a listing that is not public, and for another organization’s listing', async () => {
      const draft = await readyListing(harness, world, world.moderator, 'owner');
      expect(
        await refusalOf(() => startCampaign(harness, world, { listingId: draft })),
      ).toMatchObject({ code: ErrorCode.LISTING_STATE_INVALID });
      const theirs = await readyListing(harness, world, world.moderator, 'agency');
      await publish(harness, world.agent, theirs);
      expect(
        await refusalOf(() => startCampaign(harness, world, { listingId: theirs })),
      ).toMatchObject({ code: ErrorCode.NOT_FOUND });
      expect(await query(`SELECT id FROM ad_campaigns`)).toEqual([]);
    });

    it('pauses when the listing lapses for an unpaid fee, before and after the lapse job, and resumes when it is paid and republished', async () => {
      const record = await startCampaign(harness, world, {
        endsAt: new Date(harness.clock.nowMs() + 120 * DAY_MS),
        budgetMinor: 100_000,
      });
      expect(await promotedNow()).toHaveLength(1);

      // The first fee: the listing, already published, is in its response window.
      await scheduleFee(harness, await feeAdministrator(harness), 150_00);
      expect(await stopsOf(record)).toEqual([]);
      expect(await promotedNow(viewer(2))).toHaveLength(1);

      // The window ends unpaid. The listing is not public from that instant, job or no job.
      harness.clock.set('2027-06-05T09:00:00.000Z');
      expect(await stopsOf(record)).toEqual([AdDeliveryStop.ListingNotEligible]);
      const spent = await ledgerOfSpend(harness, record.campaign.id);
      expect(await promotedNow(viewer(3))).toEqual([]);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toEqual(spent);

      // The lapse job withdraws it as fee_lapsed; from then the database refuses a delivery too.
      await use(ListingFeeLapseJob).run();
      expect(
        await query(`SELECT status, withdrawal_cause FROM listings WHERE id = $1`, [
          world.listingId,
        ]),
      ).toEqual([{ status: 'withdrawn', withdrawal_cause: 'fee_lapsed' }]);
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO ad_deliveries (id, campaign_id, organization_id, listing_id, placement, kind,
               pricing_model, unit_price_minor, charged_minor, currency, viewer_digest, dedup_bucket,
               delivered_at)
             VALUES ($1, $2, $3, $4, 'search_result', 'impression', 'fixed_price', 0, 0, 'GHS', $5, 1, $6)`,
            [
              randomUUID(),
              record.campaign.id,
              world.ownerOrganization,
              world.listingId,
              'b'.repeat(32),
              harness.clock.now(),
            ],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_listing_published' });
      expect(await stopsOf(record)).toEqual([AdDeliveryStop.ListingNotEligible]);

      // Paid and republished: delivery resumes by itself, with nothing done to the campaign.
      const owner = await signedInAgain(harness, world.owner);
      const { invoice } = await issueInvoice(harness, owner, world.listingId);
      await applyFeeEvent(harness, feeEvent(harness, invoice));
      await publish(harness, owner, world.listingId);
      await harness.deliverOutbox();
      expect(await stopsOf(record)).toEqual([]);
      expect(await promotedNow(viewer(4))).toHaveLength(1);
    });

    it('pauses when the listing is taken down by moderation, or withdrawn by its organization', async () => {
      const record = await startCampaign(harness, world);
      const reporter = await person(harness, 'reporter@example.test');
      await takenDown(
        harness,
        reporter,
        world.moderator,
        ModeratedContentType.Listing,
        world.listingId,
      );
      await harness.deliverOutbox();

      expect(await stopsOf(record)).toEqual([AdDeliveryStop.ListingNotEligible]);
      expect(await promotedNow()).toEqual([]);
      expect(
        await delivery().serve(AdPlacement.SearchResult, [asCandidate(record)], viewer(8), 1),
      ).toEqual([]);

      const second = await anotherListing();
      const other = await startCampaign(harness, world, { listingId: second });
      expect((await promotedNow(viewer(5))).map((item) => item.listingId)).toEqual([second]);
      await use(WithdrawListingUseCase).execute(await world.owner.subject(), second, {
        reason: 'Let privately.',
      });
      await harness.deliverOutbox();
      expect(await stopsOf(other)).toEqual([AdDeliveryStop.ListingNotEligible]);
      expect(await promotedNow(viewer(6))).toEqual([]);
      expect(
        await delivery().serve(AdPlacement.SearchResult, [asCandidate(other)], viewer(9), 1),
      ).toEqual([]);
    });

    it('pauses while its organization is suspended, which the database enforces whatever a stale reader serves', async () => {
      const record = await startCampaign(harness, world);
      const staff = await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator]);
      await use(SuspendOrganizationUseCase).execute(
        await staff.subject(),
        world.ownerOrganization,
        'Fraud investigation.',
      );

      // Before the listing reacts, it is still `published`: only its organization's state stops it.
      expect(await query(`SELECT status FROM listings WHERE id = $1`, [world.listingId])).toEqual([
        { status: 'published' },
      ]);
      expect(await stopsOf(record)).toEqual([AdDeliveryStop.ListingNotEligible]);
      expect(await promotedNow()).toEqual([]);
      // Still a candidate: only the gate stands between it and a viewer, and the
      // database refuses the impression whatever a stale reader serves.
      expect(
        (await delivery().candidates(AdPlacement.SearchResult, harness.clock.now(), null)).map(
          (candidate) => candidate.campaignId,
        ),
      ).toEqual([record.campaign.id]);
      expect(
        await delivery().serve(AdPlacement.SearchResult, [asCandidate(record)], viewer(9), 1),
      ).toEqual([]);
      expect((await ledgerOfSpend(harness, record.campaign.id)).deliveries).toBe(0);

      // The listing leaves publication (PROP-022). Reinstatement alone does not bring it
      // back, so neither does it the campaign; republishing does.
      await harness.deliverOutbox();
      expect(await query(`SELECT status FROM listings WHERE id = $1`, [world.listingId])).toEqual([
        { status: 'withdrawn' },
      ]);
      await use(ReinstateOrganizationUseCase).execute(
        await staff.subject(),
        world.ownerOrganization,
        'Cleared.',
      );
      await harness.deliverOutbox();
      expect(await stopsOf(record)).toEqual([AdDeliveryStop.ListingNotEligible]);
      await publish(harness, world.owner, world.listingId);
      await harness.deliverOutbox();
      expect(await stopsOf(record)).toEqual([]);
      expect(
        await delivery().serve(AdPlacement.SearchResult, [asCandidate(record)], viewer(9), 1),
      ).toHaveLength(1);
    });
  });

  /* ======================================================== counting (ADS-015) */

  describe('counting impressions and clicks (ADS-015)', () => {
    it('counts one impression per viewer per half hour, and shows a repeat viewer the same one, uncharged', async () => {
      const record = await startCampaign(harness, world);
      const [first] = await promotedNow(viewer(1));
      const [again] = await promotedNow(viewer(1));

      expect(again!.clickToken).toBe(first!.clickToken);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        deliveries: 1,
        spent: 100,
      });
      await promotedNow(viewer(2));
      expect((await ledgerOfSpend(harness, record.campaign.id)).deliveries).toBe(2);

      harness.clock.advanceSeconds(30 * 60);
      const [later] = await promotedNow(viewer(1));
      expect(later!.clickToken).not.toBe(first!.clickToken);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        deliveries: 3,
        spent: 300,
      });
    });

    it('serves and counts nothing for an automated client, and a click from one counts for nothing', async () => {
      const record = await startCampaign(harness, world, { objective: AdObjective.Traffic });
      for (const userAgent of [
        null,
        '',
        'Googlebot/2.1 (+http://www.google.com/bot.html)',
        'curl/8.4.0',
        'python-requests/2.31',
        'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
        'Mozilla/5.0 HeadlessChrome/120.0.0.0',
      ]) {
        expect(await promotedNow({ address: '198.51.100.40', userAgent })).toEqual([]);
      }
      expect((await ledgerOfSpend(harness, record.campaign.id)).deliveries).toBe(0);

      const [shown] = await promotedNow(viewer(1));
      const token = shown!.clickToken!;
      expect(
        await delivery().recordClick(token, { address: '198.51.100.1', userAgent: 'curl/8.4.0' }),
      ).toBe(false);
      expect(await delivery().recordClick(token, viewer(1))).toBe(true);
      expect(await delivery().recordClick(token, viewer(2))).toBe(false);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        deliveries: 2,
        spent: 250,
        charges: 1,
      });
    });

    it('serves and charges nothing to a request made while support views the site as someone (ADM-026)', async () => {
      const record = await startCampaign(harness, world, { objective: AdObjective.Traffic });
      const impersonated = await runWithContext(
        { correlationId: 'impersonated', impersonatorId: '99999999-9999-4999-8999-999999999999' },
        () => promotedNow(viewer(3)),
      );
      expect(impersonated).toEqual([]);
      expect((await ledgerOfSpend(harness, record.campaign.id)).deliveries).toBe(0);

      // The same viewer, signed in as themselves, is served and counted.
      expect(await promotedNow(viewer(3))).toHaveLength(1);
      expect((await ledgerOfSpend(harness, record.campaign.id)).deliveries).toBe(1);
    });

    it('counts a viewer once however many of their requests arrive at once, and shows each the one impression', async () => {
      const record = await startCampaign(harness, world);
      for (let round = 0; round < 4; round += 1) {
        const who = viewer(50 + round);
        const served = await Promise.all(
          Array.from({ length: 8 }, () =>
            delivery().serve(AdPlacement.SearchResult, [asCandidate(record)], who, 1),
          ),
        );
        const tokens = new Set(served.map(([promotion]) => promotion?.clickToken ?? null));
        expect(tokens.size).toBe(1);
        expect([...tokens][0]).toEqual(expect.any(String));
      }
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        deliveries: 4,
        spent: 400,
      });
    });

    it('counts one click however many arrive at once on one token', async () => {
      const record = await startCampaign(harness, world, {
        objective: AdObjective.Traffic,
        budgetMinor: 100_000,
      });
      for (let round = 0; round < 4; round += 1) {
        const who = viewer(70 + round);
        const [shown] = await promotedNow(who);
        const counted = await Promise.all(
          Array.from({ length: 8 }, () => delivery().recordClick(shown!.clickToken!, who)),
        );
        expect(counted.filter(Boolean)).toHaveLength(1);
      }
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        spent: 4 * 250,
        charged: 4 * 250,
        deliveries: 8,
        charges: 4,
      });
    });

    it('neither counts nor charges a click once its campaign is paused, ended or past its schedule, whatever token it carries', async () => {
      const record = await startCampaign(harness, world, { objective: AdObjective.Traffic });
      const shownTo: ServedPromotion[] = [];
      for (let index = 1; index <= 3; index += 1) {
        const [promotion] = await delivery().serve(
          AdPlacement.SearchResult,
          [asCandidate(record)],
          viewer(index),
          1,
        );
        shownTo.push(promotion!);
      }
      const tokens = shownTo.map((promotion) => promotion.clickToken);
      const change = async (version: number, state: AdCampaignState) =>
        use(ChangeAdCampaignUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          record.campaign.id,
          { version, state },
        );
      /** A click on an impression, written by raw SQL: the trigger decides it as it would any. */
      const rawClick = (impressionId: string) =>
        query(
          `INSERT INTO ad_deliveries (id, campaign_id, organization_id, listing_id, placement, kind,
             impression_id, pricing_model, unit_price_minor, charged_minor, currency, delivered_at)
           SELECT $1, campaign_id, organization_id, listing_id, placement, 'click', id,
                  'fixed_price', 0, 0, 'GHS', $3
             FROM ad_deliveries WHERE id = $2`,
          [randomUUID(), impressionId, harness.clock.now()],
        );

      await change(1, AdCampaignState.Paused);
      expect(await delivery().recordClick(tokens[0]!, viewer(1))).toBe(false);
      expect(await refusalOf(() => rawClick(shownTo[0]!.impressionId))).toMatchObject({
        code: '23514',
        constraint: 'ad_deliveries_campaign_active',
      });
      await change(2, AdCampaignState.Active);
      expect(await delivery().recordClick(tokens[0]!, viewer(1))).toBe(true);
      await change(3, AdCampaignState.Ended);
      expect(await delivery().recordClick(tokens[1]!, viewer(2))).toBe(false);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        spent: 250,
        charges: 1,
      });

      // A campaign whose schedule has run out, its token still in someone's hand.
      const short = await startCampaign(harness, world, {
        objective: AdObjective.Traffic,
        endsAt: new Date(harness.clock.nowMs() + DAY_MS),
      });
      const [shown] = await delivery().serve(
        AdPlacement.SearchResult,
        [asCandidate(short)],
        viewer(9),
        1,
      );
      harness.clock.advanceSeconds(2 * 86_400);
      expect(await delivery().recordClick(shown!.clickToken, viewer(9))).toBe(false);
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO ad_deliveries (id, campaign_id, organization_id, listing_id, placement, kind,
               impression_id, pricing_model, unit_price_minor, charged_minor, currency, delivered_at)
             VALUES ($1, $2, $3, $4, 'search_result', 'click', $5, 'fixed_price', 0, 0, 'GHS', $6)`,
            [
              randomUUID(),
              short.campaign.id,
              world.ownerOrganization,
              world.listingId,
              shown!.impressionId,
              harness.clock.now(),
            ],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_within_schedule' });
      expect((await ledgerOfSpend(harness, short.campaign.id)).spent).toBe(0);
    });

    it('refuses a click token it did not issue, and keeps no address or user agent', async () => {
      await startCampaign(harness, world);
      const [shown] = await promotedNow(viewer(1));
      const token = shown!.clickToken!;
      const forged = `${token.slice(0, -2)}${token.endsWith('AA') ? 'AB' : 'AA'}`;

      for (const bad of [forged, 'not-a-token', `${randomUUID()}.${token.slice(-43)}`]) {
        expect(await refusalOf(() => delivery().recordClick(bad, viewer(1)))).toMatchObject({
          code: ErrorCode.VALIDATION_FAILED,
        });
      }
      const stored = JSON.stringify(await query(`SELECT * FROM ad_deliveries`));
      expect(stored).not.toContain('198.51.100.1"');
      expect(stored).not.toContain(BROWSER);
    });
  });

  /* ======================================================= the advertiser's own */

  describe('the advertiser sees its own campaigns only (ADS-016)', () => {
    it('shows delivery, spend and engagement to its members and to staff, and nothing to anyone else', async () => {
      const record = await startCampaign(harness, world, { objective: AdObjective.Traffic });
      const [shown] = await promotedNow(viewer(1));
      await delivery().recordClick(shown!.clickToken!, viewer(1));
      const member = await person(harness, 'member@example.test');
      await addMember(harness, world.owner, world.ownerOrganization, member);
      const finance = await staffPerson(harness, 'finance@platform.test', [
        PlatformRole.FinanceOperator,
      ]);

      for (const who of [world.owner, member, finance]) {
        const seen = await use(GetAdCampaignUseCase).execute(
          await who.subject(),
          world.ownerOrganization,
          record.campaign.id,
        );
        expect(seen.figures).toEqual({ impressions: 1, clicks: 1, billedMinor: 0n });
        expect(seen.campaign.spentMinor).toBe('250');
      }
      // The agency's administrator: no such campaign, whichever organization it names.
      for (const organizationId of [world.ownerOrganization, world.agency]) {
        expect(
          await refusalOf(async () =>
            use(GetAdCampaignUseCase).execute(
              await world.agent.subject(),
              organizationId,
              record.campaign.id,
            ),
          ),
        ).toMatchObject({ code: ErrorCode.NOT_FOUND });
        expect(
          await refusalOf(async () =>
            use(ListAdCampaignBillsUseCase).execute(
              await world.agent.subject(),
              organizationId,
              record.campaign.id,
              {},
            ),
          ),
        ).toMatchObject({ code: ErrorCode.NOT_FOUND });
        expect(
          await refusalOf(async () =>
            use(ChangeAdCampaignUseCase).execute(
              await world.agent.subject(),
              organizationId,
              record.campaign.id,
              { version: 1, state: AdCampaignState.Paused },
            ),
          ),
        ).toMatchObject({ code: ErrorCode.NOT_FOUND });
      }
      expect((await recordOf(record)).campaign).toMatchObject({
        state: AdCampaignState.Active,
        version: 1,
      });
    });
  });

  /* ============================================================ billing (ADS-017) */

  describe('billing to the ledger (ADS-017)', () => {
    const bill = () => use(AdvertisingBillingJob).run();
    const receivableOf = async (organizationId: string): Promise<number> => {
      const [row] = await query<Array<{ owed: number }>>(
        `SELECT coalesce(sum(l.amount_minor), 0)::int AS owed FROM ledger_lines l
           JOIN ledger_accounts a ON a.id = l.account_id
          WHERE a.type = 'organization_receivable' AND a.organization_id = $1`,
        [organizationId],
      );
      return row!.owed;
    };

    it('bills each finished day’s charges once, as advertising_billed: the receivable up, revenue earned', async () => {
      const record = await startCampaign(harness, world, { budgetMinor: 10_000 });
      for (let index = 0; index < 7; index += 1) {
        await promotedNow(viewer(index));
      }
      // The day is not over: nothing is billed yet.
      expect(await bill()).toMatchObject({ outcome: 'succeeded', examined: 0, affected: 0 });

      harness.clock.set('2027-05-04T00:30:00.000Z');
      expect(await bill()).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 1 });
      expect(await bill()).toMatchObject({ examined: 0, affected: 0 });

      const bills = await use(ListAdCampaignBillsUseCase).execute(
        await (await signedInAgain(harness, world.owner)).subject(),
        world.ownerOrganization,
        record.campaign.id,
        {},
      );
      expect(bills.items.map((item) => [item.amountMinor, item.deliveryCount])).toEqual([
        ['700', 7],
      ]);
      expect(
        await query(
          `SELECT a.type, a.organization_id, l.amount_minor::int AS amount
             FROM ledger_postings p JOIN ledger_lines l ON l.posting_id = p.id
             JOIN ledger_accounts a ON a.id = l.account_id
            WHERE p.kind = 'advertising_billed' AND p.source_type = 'ad_campaign_bill'
              AND p.source_id = $1
            ORDER BY l.amount_minor DESC`,
          [bills.items[0]!.id],
        ),
      ).toEqual([
        { type: 'organization_receivable', organization_id: world.ownerOrganization, amount: 700 },
        { type: 'platform_revenue', organization_id: null, amount: -700 },
      ]);
      expect(await receivableOf(world.ownerOrganization)).toBe(700);
      expect((await recordOf(record)).figures.billedMinor).toBe(700n);
      expect(
        await query(
          `SELECT count(*)::int AS n FROM ad_deliveries WHERE bill_id IS NULL AND charged_minor > 0`,
        ),
      ).toEqual([{ n: 0 }]);
    });

    it('refuses a bill that is not exactly its deliveries and its posting, and a delivery billed twice', async () => {
      const record = await startCampaign(harness, world, { budgetMinor: 10_000 });
      await promotedNow(viewer(1));
      await promotedNow(viewer(2));
      harness.clock.set('2027-05-04T00:30:00.000Z');
      await bill();
      const [stored] = await query<Array<{ id: string; posting_id: string }>>(
        `SELECT id, posting_id FROM ad_campaign_bills`,
      );
      const rawBill = (
        manager: EntityManager,
        billId: string,
        postingId: string,
        amount: number,
      ): Promise<unknown> =>
        manager.query(
          `INSERT INTO ad_campaign_bills (id, campaign_id, organization_id, currency, amount_minor,
             delivery_count, first_delivered_at, last_delivered_at, posting_id, billed_at)
           VALUES ($1, $2, $3, 'GHS', $4, 1, now(), now(), $5, now())`,
          [billId, record.campaign.id, world.ownerOrganization, amount, postingId],
        );

      // A second bill on the same posting.
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction((manager) =>
            rawBill(manager, randomUUID(), stored!.posting_id, 200),
          ),
        ),
      ).toMatchObject({ code: '23505', constraint: 'ad_campaign_bills_posting_uniq' });
      // A bill with a true posting of its own, for deliveries it does not have: refused at commit.
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction(async (manager) => {
            const billId = randomUUID();
            const { postingId } = await use(Ledger).post(manager, {
              kind: LedgerPostingKind.AdvertisingBilled,
              currency: 'GHS',
              idempotencyKey: `raw-ad-bill:${billId}`,
              source: { type: 'ad_campaign_bill', id: billId },
              reason: 'A bill with nothing behind it',
              effectiveAt: harness.clock.now(),
              lines: [
                debit(receivableAccount(world.ownerOrganization), 999),
                credit(platformAccount(LedgerAccountType.PlatformRevenue), 999),
              ],
            });
            await rawBill(manager, billId, postingId, 999);
          }),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaign_bills_reconciled' });
      // Unbilling a delivery, or changing a bill.
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_deliveries SET bill_id = NULL WHERE bill_id = $1`, [stored!.id]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_append_only' });
      expect(
        await refusalOf(() =>
          query(`UPDATE ad_campaign_bills SET amount_minor = 1 WHERE id = $1`, [stored!.id]),
        ),
      ).toMatchObject({ code: '0A000' });
      expect(await receivableOf(world.ownerOrganization)).toBe(200);
    });

    it('bills while deliveries and clicks race it, with nothing billed twice or left out', async () => {
      const record = await startCampaign(harness, world, {
        objective: AdObjective.Traffic,
        budgetMinor: 100_000,
      });
      const shown = [];
      for (let index = 0; index < 12; index += 1) {
        shown.push(...(await promotedNow(viewer(index))));
      }
      for (const item of shown.slice(0, 6)) {
        expect(await delivery().recordClick(item.clickToken!, viewer(1))).toBe(true);
      }
      harness.clock.set('2027-05-04T00:30:00.000Z');

      const clicks = shown
        .slice(6)
        .map((item, index) => delivery().recordClick(item.clickToken!, viewer(100 + index)));
      const [counted] = await Promise.all([
        Promise.all(clicks),
        bill(),
        bill(),
        bill(),
        ...Array.from({ length: 6 }, (_, index) => promotedNow(viewer(200 + index))),
      ]);
      expect(counted).toEqual([true, true, true, true, true, true]);
      await bill();
      harness.clock.set('2027-05-05T00:30:00.000Z');
      await bill();

      const [totals] = await query<
        Array<{ billed: number; charged: number; unbilled: number; billedTwice: number }>
      >(
        `SELECT (SELECT coalesce(sum(amount_minor), 0)::int FROM ad_campaign_bills) AS billed,
                (SELECT coalesce(sum(charged_minor), 0)::int FROM ad_deliveries) AS charged,
                (SELECT count(*)::int FROM ad_deliveries
                  WHERE bill_id IS NULL AND charged_minor > 0) AS unbilled,
                (SELECT count(*)::int FROM (
                   SELECT source_id FROM ledger_postings WHERE kind = 'advertising_billed'
                    GROUP BY source_id HAVING count(*) > 1) twice) AS "billedTwice"`,
      );
      expect(totals).toEqual({
        billed: 12 * 250,
        charged: 12 * 250,
        unbilled: 0,
        billedTwice: 0,
      });
      expect((await ledgerOfSpend(harness, record.campaign.id)).spent).toBe(12 * 250);
      expect(await receivableOf(world.ownerOrganization)).toBe(12 * 250);
    });
  });

  /* ========================================================== targeting (ADS-018) */

  describe('targeting names places, never people (ADS-018)', () => {
    it('refuses protected attributes, inferred characteristics and a person’s location, naming every field', async () => {
      const refusal = await refusalOf(() =>
        startCampaign(harness, world, {
          targeting: {
            localities: ['East Legon', '5.6037,-0.1870'],
            gender: 'female',
            age_range: '25-34',
            religion: 'any',
            inferredIncome: 'high',
            interests: ['luxury'],
            latitude: 5.6037,
            radiusKm: 2,
            ipAddress: '198.51.100.7',
          },
        }),
      );

      expect(refusal.code).toBe(ErrorCode.AD_TARGETING_PROHIBITED);
      expect(refusal.details!.map((detail) => [detail.field, detail.rule])).toEqual(
        expect.arrayContaining([
          ['targeting.gender', 'protected_attribute'],
          ['targeting.age_range', 'protected_attribute'],
          ['targeting.religion', 'protected_attribute'],
          ['targeting.inferredIncome', 'inferred_sensitive_characteristic'],
          ['targeting.interests', 'inferred_sensitive_characteristic'],
          ['targeting.latitude', 'individual_location'],
          ['targeting.radiusKm', 'individual_location'],
          ['targeting.ipAddress', 'individual_location'],
          ['targeting.localities[1]', 'individual_location'],
        ]),
      );
      expect(refusal.details).toHaveLength(9);
      // A field that is neither a locality nor one of the named kinds is refused as unknown.
      expect(
        await refusalOf(() => startCampaign(harness, world, { targeting: { cities: ['Accra'] } })),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(await query(`SELECT id FROM ad_campaigns`)).toEqual([]);
    });

    it('holds a coordinate out of the database, and serves a targeted campaign only where it targets', async () => {
      const record = await startCampaign(harness, world, {
        targeting: { localities: ['Airport Residential Area'] },
      });
      expect(
        await refusalOf(() =>
          harness.dataSource.transaction((manager) =>
            rawCampaign(manager, record, { localities: ['5.6037,-0.1870'] }),
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_targets_are_places' });

      // Shown to a search of its locality, not to one that names none.
      expect(
        promotedOf(await search(10, viewer(1), { locality: 'Airport Residential' })).map(
          (item) => item.listingId,
        ),
      ).toEqual([world.listingId]);
      expect(promotedOf(await search(10, viewer(2)))).toEqual([]);
      expect(
        await refusalOf(() =>
          startCampaign(harness, world, {
            placements: [AdPlacement.HomepageFeature],
            targeting: { localities: ['Airport Residential Area'] },
          }),
        ),
      ).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });
  });
});
