import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  AdPricingModel,
} from '@officialjwise/property-booking-contracts';
import {
  CreateAdCampaignUseCase,
  type AdCampaignRecord,
  type CreateCampaignInput,
} from '../../src/modules/advertising/application/ad-campaigns.use-cases';
import { CreateAdPlacementRateUseCase } from '../../src/modules/advertising/application/ad-placements.use-cases';
import type { Viewer } from '../../src/modules/advertising/domain/advertising-rules';
import type { AdPlacementRateEntity } from '../../src/modules/advertising/infrastructure/advertising.entities';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from './catalogue-flows';
import { feeAdministrator } from './fee-flows';
import type { ApplicationHarness } from './identity-harness';
import type { Person } from './organization-flows';
import { entitled } from './subscription-flows';

/** A browser, as far as the bot filter is concerned (ADS-015). */
export const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

/** The `n`th distinct person looking: one address each, the same browser. */
export function viewer(n: number): Viewer {
  return { address: `198.51.100.${n % 250}`, userAgent: `${BROWSER} #${Math.floor(n / 250)}` };
}

export interface AdvertisingWorld extends CatalogueWorld {
  readonly moderator: Person;
  /** The owner's published long-term rent of the dwelling. */
  readonly listingId: string;
}

/**
 * The catalogue world with one listing published by the owner, and indexed
 * for search. The owner organization holds a paid subscription granting
 * every placement, as any advertiser must since phase 8 slice 3 (ADS-020,
 * ADS-021); with fee collection off it holds none, because nobody can
 * subscribe.
 */
export async function advertisingWorld(harness: ApplicationHarness): Promise<AdvertisingWorld> {
  const world = await catalogueWorld(harness);
  const moderator = await moderatorOf(harness);
  const listingId = await readyListing(harness, world, moderator, 'owner');
  await publish(harness, world.owner, listingId);
  await harness.deliverOutbox();
  await entitled(harness, world.owner, world.ownerOrganization);
  return { ...world, moderator, listingId };
}

/** A platform administrator prices a slot from now. */
export async function priceSlot(
  harness: ApplicationHarness,
  placement: AdPlacement,
  chargeUnit: AdChargeUnit,
  priceMinor: number,
  currency = 'GHS',
): Promise<AdPlacementRateEntity> {
  const administrator = await feeAdministrator(harness);
  return harness.moduleRef
    .get(CreateAdPlacementRateUseCase)
    .execute(await administrator.subject(), {
      placement,
      chargeUnit,
      priceMinor,
      currency,
      effectiveFrom: harness.clock.now(),
      reason: 'Rate card for the test',
    });
}

/** The owner starts a campaign on its listing: reach in search results, a day long, unless told otherwise. */
export async function startCampaign(
  harness: ApplicationHarness,
  world: AdvertisingWorld,
  overrides: Partial<CreateCampaignInput> = {},
): Promise<AdCampaignRecord> {
  const now = harness.clock.nowMs();
  return harness.moduleRef
    .get(CreateAdCampaignUseCase)
    .execute(await world.owner.subject(), world.ownerOrganization, {
      listingId: world.listingId,
      name: 'Spring promotion',
      objective: AdObjective.Reach,
      placements: [AdPlacement.SearchResult],
      pricingModel: AdPricingModel.FixedPrice,
      budgetMinor: 1_000,
      currency: 'GHS',
      startsAt: new Date(now),
      endsAt: new Date(now + 60 * 86_400_000),
      targeting: undefined,
      ...overrides,
    });
}

/**
 * An impression written by raw SQL, as any writer could: the trigger prices
 * and charges it from the campaign whatever these columns say.
 */
export function rawImpression(
  client: Client,
  campaign: AdCampaignRecord,
  at: Date,
  digest = randomUUID().replace(/-/g, ''),
): Promise<unknown> {
  return client.query(
    `INSERT INTO ad_deliveries
       (id, campaign_id, organization_id, listing_id, placement, kind, impression_id, pricing_model,
        unit_price_minor, charged_minor, currency, viewer_digest, dedup_bucket, delivered_at)
     VALUES ($1, $2, $3, $4, 'search_result', 'impression', NULL, 'fixed_price', 0, 0, 'GHS', $5, 1, $6)`,
    [
      randomUUID(),
      campaign.campaign.id,
      campaign.campaign.organizationId,
      campaign.campaign.listingId,
      digest,
      at,
    ],
  );
}

/** The campaign's spend, and its deliveries' charges summed: always equal, never past the budget. */
export async function ledgerOfSpend(
  harness: ApplicationHarness,
  campaignId: string,
): Promise<{
  budget: number;
  spent: number;
  charged: number;
  deliveries: number;
  charges: number;
}> {
  const [row] = await harness.dataSource.query<
    Array<{ budget: string; spent: string; charged: string; deliveries: string; charges: string }>
  >(
    `SELECT c.budget_minor AS budget, c.spent_minor AS spent,
            coalesce(sum(d.charged_minor), 0) AS charged, count(d.id) AS deliveries,
            count(d.id) FILTER (WHERE d.charged_minor > 0) AS charges
       FROM ad_campaigns c LEFT JOIN ad_deliveries d ON d.campaign_id = c.id
      WHERE c.id = $1 GROUP BY c.id`,
    [campaignId],
  );
  return {
    budget: Number(row!.budget),
    spent: Number(row!.spent),
    charged: Number(row!.charged),
    deliveries: Number(row!.deliveries),
    charges: Number(row!.charges),
  };
}

export { AdChargeUnit, AdObjective, AdPlacement, AdPricingModel };
