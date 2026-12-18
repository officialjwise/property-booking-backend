import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AdChargeUnit,
  AdPlacement,
  AdPricingModel,
  ErrorCode,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager, type SelectQueryBuilder } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { getContext } from '@/common/correlation/request-context';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { OrganizationEntitlements } from '@/modules/fees/public';
import {
  dedupBucket,
  derivedKey,
  isAutomatedClient,
  signClickToken,
  verifyClickToken,
  viewerDigest,
  type Viewer,
} from '../domain/advertising-rules';
import type { AdCampaignEntity } from '../infrastructure/advertising.entities';
import { AdvertisingTables } from '../infrastructure/advertising-tables';

/** Every campaign that can deliver: serving reads across advertisers, never for one. */
const SERVING = OrganizationScope.forSystem('ad-delivery');

/** The most campaigns one request considers for a slot. */
export const CANDIDATE_POOL = 200;

/** A campaign that could deliver at a placement now: active, in schedule, targeted here, with budget for one more unit. */
export interface DeliveryCandidate {
  readonly campaignId: string;
  readonly organizationId: string;
  readonly listingId: string;
}

/** A campaign's listing served in a slot, with the impression that counted it. */
export interface ServedPromotion {
  readonly campaignId: string;
  readonly listingId: string;
  readonly impressionId: string;
  /** What `POST /ad-clicks` takes. Names the impression only. */
  readonly clickToken: string;
}

/**
 * The refusals by which the database says a campaign cannot deliver now.
 * Each is a reason to show the next candidate instead.
 */
const CANNOT_DELIVER = new Set([
  'ad_campaigns_spend_within_budget',
  'ad_deliveries_campaign_active',
  'ad_deliveries_within_schedule',
  'ad_deliveries_listing_published',
  'ad_deliveries_placement_targeted',
]);

function refusal(error: unknown): { code?: string; constraint?: string } | null {
  return (
    (error as { driverError?: { code?: string; constraint?: string } } | null)?.driverError ?? null
  );
}

/**
 * Serves campaigns into their slots and counts what they deliver (ADS-012 to
 * ADS-015).
 *
 * The database is the guarantee. Every impression and click is one row in
 * `ad_deliveries`, written by one statement, and the trigger in front of the
 * table prices it from the campaign under the campaign's row lock and adds
 * its charge to the spend. A campaign that is not active, is outside its
 * schedule, promotes a listing that is not published, or cannot pay for one
 * more unit is refused there, whatever this class read before. So this
 * class only chooses what to try, and moves on when a candidate is refused.
 *
 * The live publish gate, which the database does not hold whole (fee
 * standing, takedowns), is read by the caller at the instant it serves,
 * through `ListingDirectory.publicAmong`, before anything is tried.
 */
@Injectable()
export class AdDelivery {
  private readonly digestKey: Buffer;
  private readonly clickKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly entitlements: OrganizationEntitlements,
  ) {
    this.digestKey = derivedKey(config.auth.refreshSecret, 'ad-viewer-digest');
    this.clickKey = derivedKey(config.auth.refreshSecret, 'ad-click-token');
  }

  /**
   * ADS-015: whether a request may be served a campaign and counted. Never a
   * request made while support views the site as someone (ADM-026): an
   * impression is charged to the campaign, and nobody it was meant for saw it.
   */
  servesTo(viewer: Viewer | null): viewer is Viewer {
    return (
      viewer !== null &&
      !isAutomatedClient(viewer.userAgent) &&
      getContext()?.impersonatorId === undefined
    );
  }

  /**
   * The campaigns that could deliver at `placement` at `at`, for a surface
   * naming `localities` (null: none), most of their budget left first, so a
   * campaign that has spent least is shown first. A campaign that targets
   * localities is shown only where one is named; one that targets none, everywhere.
   *
   * Only an organization whose subscription includes the placement at `at`
   * is a candidate (ADS-021). Its entitlements are read from the database at
   * this request, so a lapse or a downgrade stops delivery on the next one,
   * whatever any job has done. They are read once per advertiser, not once
   * per campaign: first the organizations with a campaign that could deliver
   * here, then which of them hold the placement, then their campaigns. Nothing
   * read here outlives the request.
   */
  async candidates(
    placement: AdPlacement,
    at: Date,
    localities: readonly string[] | null,
  ): Promise<DeliveryCandidate[]> {
    const manager = this.dataSource.manager;
    const advertisers = await this.deliverable(manager, placement, at, localities)
      .select('campaign.organization_id', 'organization_id')
      .distinct(true)
      .getRawMany<{ organization_id: string }>();
    const entitled = await this.entitlements.holdingPlacement(
      manager,
      advertisers.map((row) => row.organization_id),
      placement,
      at,
    );
    if (entitled.length === 0) {
      return [];
    }
    const campaigns = await this.deliverable(manager, placement, at, localities)
      .andWhere('campaign.organization_id IN (:...entitled)', { entitled })
      .orderBy('campaign.spent_minor::numeric / campaign.budget_minor', 'ASC')
      .addOrderBy('campaign.created_at', 'ASC')
      .addOrderBy('campaign.id', 'ASC')
      .limit(CANDIDATE_POOL)
      .getMany();
    if (campaigns.length === 0) {
      return [];
    }
    const prices = await AdvertisingTables.placements.find(manager, SERVING, {
      where: { campaignId: In(campaigns.map((campaign) => campaign.id)), placement },
    });
    const priceOf = new Map(prices.map((row) => [row.campaignId, BigInt(row.unitPriceMinor)]));
    return campaigns
      .filter((campaign) => {
        const price = priceOf.get(campaign.id);
        return (
          price !== undefined && BigInt(campaign.budgetMinor) - BigInt(campaign.spentMinor) >= price
        );
      })
      .map((campaign) => ({
        campaignId: campaign.id,
        organizationId: campaign.organizationId,
        listingId: campaign.listingId,
      }));
  }

  /**
   * Campaigns active and in schedule at `at`, targeting `placement` and the
   * surface's localities, with budget left: everything but the advertiser's
   * entitlements, which `candidates` reads once per advertiser.
   */
  private deliverable(
    manager: EntityManager,
    placement: AdPlacement,
    at: Date,
    localities: readonly string[] | null,
  ): SelectQueryBuilder<AdCampaignEntity> {
    const builder = AdvertisingTables.campaigns
      .createQueryBuilder(manager, SERVING, 'campaign')
      .andWhere(`campaign.state = 'active'`)
      .andWhere('campaign.starts_at <= :at AND campaign.ends_at > :at', { at })
      .andWhere(':placement = ANY (campaign.placements)', { placement })
      .andWhere('campaign.spent_minor < campaign.budget_minor');
    if (localities === null || localities.length === 0) {
      builder.andWhere('cardinality(campaign.target_localities) = 0');
    } else {
      builder.andWhere(
        `(cardinality(campaign.target_localities) = 0 OR EXISTS (
           SELECT 1 FROM unnest(campaign.target_localities) AS target
            WHERE lower(target) = ANY (:names)))`,
        { names: localities.map((name) => name.trim().toLowerCase()) },
      );
    }
    return builder;
  }

  /**
   * Serves up to `wanted` of `ordered` at `placement`, at most one per
   * listing, in order: for each, records an impression for `viewer`, and
   * moves to the next when the database refuses it. A viewer this campaign
   * already counted in the window is shown it again, uncounted and
   * uncharged, under the impression that counted them.
   */
  async serve(
    placement: AdPlacement,
    ordered: readonly DeliveryCandidate[],
    viewer: Viewer,
    wanted: number,
  ): Promise<ServedPromotion[]> {
    const served: ServedPromotion[] = [];
    const listings = new Set<string>();
    if (!this.servesTo(viewer)) {
      return served;
    }
    for (const candidate of ordered) {
      if (served.length >= wanted) {
        break;
      }
      if (listings.has(candidate.listingId)) {
        continue;
      }
      const impressionId = await this.recordImpression(candidate, placement, viewer);
      if (impressionId !== null) {
        listings.add(candidate.listingId);
        served.push({
          campaignId: candidate.campaignId,
          listingId: candidate.listingId,
          impressionId,
          clickToken: signClickToken(this.clickKey, impressionId),
        });
      }
    }
    return served;
  }

  /**
   * One impression, in one statement. Returns the impression the viewer is
   * counted under, or null when the campaign cannot deliver.
   */
  private async recordImpression(
    candidate: DeliveryCandidate,
    placement: AdPlacement,
    viewer: Viewer,
  ): Promise<string | null> {
    const manager = this.dataSource.manager;
    const at = this.clock.now();
    const digest = viewerDigest(this.digestKey, viewer, at);
    const bucket = String(dedupBucket(at));
    const id = randomUUID();
    try {
      // The trigger overwrites everything it prices from the campaign; these
      // values only satisfy the row's shape, and the scope's check that the
      // row is the campaign's organization's.
      await AdvertisingTables.deliveries.insertMany(
        manager,
        OrganizationScope.forSystem('ad-delivery', [candidate.organizationId]),
        [
          {
            id,
            campaignId: candidate.campaignId,
            organizationId: candidate.organizationId,
            listingId: candidate.listingId,
            placement,
            kind: AdChargeUnit.Impression,
            impressionId: null,
            pricingModel: AdPricingModel.FixedPrice,
            unitPriceMinor: '0',
            chargedMinor: '0',
            currency: 'XXX',
            viewerDigest: digest,
            dedupBucket: bucket,
            deliveredAt: at,
            billId: null,
          },
        ],
      );
      return id;
    } catch (error) {
      const refused = refusal(error);
      if (
        refused?.code === '23505' &&
        refused.constraint === 'ad_deliveries_impression_once_per_window'
      ) {
        const counted = await AdvertisingTables.deliveries.findOne(
          manager,
          OrganizationScope.forSystem('ad-delivery', [candidate.organizationId]),
          {
            campaignId: candidate.campaignId,
            kind: AdChargeUnit.Impression,
            viewerDigest: digest,
            dedupBucket: bucket,
          },
        );
        return counted?.id ?? null;
      }
      if (
        (refused?.code === '23514' || refused?.code === '23503') &&
        refused.constraint !== undefined &&
        CANNOT_DELIVER.has(refused.constraint)
      ) {
        return null;
      }
      throw error;
    }
  }

  /**
   * `POST /ad-clicks`. ADS-015: a click on a promoted result, counted once
   * per impression, never from an automated client, and charged when the
   * campaign buys clicks and can still pay for one. Returns whether it was
   * counted. A token this API did not issue is refused.
   */
  async recordClick(token: string, viewer: Viewer | null): Promise<boolean> {
    const impressionId = verifyClickToken(this.clickKey, token);
    if (impressionId === null) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: [
          {
            field: 'clickToken',
            rule: 'clickToken',
            message: 'clickToken is not one this API issued',
          },
        ],
      });
    }
    if (!this.servesTo(viewer)) {
      return false;
    }
    const manager = this.dataSource.manager;
    // Resolving whose impression a token names, before anything is written for it.
    const impression = await AdvertisingTables.deliveries.findOne(manager, SERVING, {
      id: impressionId,
      kind: AdChargeUnit.Impression,
    });
    if (!impression) {
      return false;
    }
    // ADS-021: a click is counted, and charged, only while the organization's
    // subscription includes the placement it was served in.
    const held = await this.entitlements.of(manager, impression.organizationId, this.clock.now());
    if (!held.entitlements.promotedPlacements.includes(impression.placement)) {
      return false;
    }
    try {
      await AdvertisingTables.deliveries.insertMany(
        manager,
        OrganizationScope.forSystem('ad-delivery', [impression.organizationId]),
        [
          {
            id: randomUUID(),
            campaignId: impression.campaignId,
            organizationId: impression.organizationId,
            listingId: impression.listingId,
            placement: impression.placement,
            kind: AdChargeUnit.Click,
            impressionId: impression.id,
            pricingModel: AdPricingModel.FixedPrice,
            unitPriceMinor: '0',
            chargedMinor: '0',
            currency: 'XXX',
            viewerDigest: null,
            dedupBucket: null,
            deliveredAt: this.clock.now(),
            billId: null,
          },
        ],
      );
      return true;
    } catch (error) {
      const refused = refusal(error);
      if (
        refused?.code === '23505' &&
        refused.constraint === 'ad_deliveries_one_click_per_impression'
      ) {
        return false;
      }
      if (
        (refused?.code === '23514' || refused?.code === '23503') &&
        refused.constraint !== undefined &&
        CANNOT_DELIVER.has(refused.constraint)
      ) {
        return false;
      }
      throw error;
    }
  }
}
