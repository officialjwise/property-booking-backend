import type { IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { PageInfo } from './common/pagination';
import type { ListingSearchResult } from './search';

/**
 * Advertising (ADS-008 to ADS-019). An organization pays to have one of its
 * published listings shown, labelled as promoted, in a defined slot. The
 * platform prices every slot at a fixed price, stops a campaign's delivery
 * at its budget, and bills what was delivered after the fact: it holds no
 * advertiser's money.
 */

/**
 * The defined inventory slots (ADS-009). Nothing else is sold, and each has
 * a stated maximum per surface: `GET /ad-placements` gives them.
 */
export const AdPlacement = {
  /** The promoted slots that open the first page of `GET /published-listings`. */
  SearchResult: 'search_result',
  /** `GET /promoted-listings?placement=homepage_feature`. */
  HomepageFeature: 'homepage_feature',
  /** `GET /promoted-listings?placement=locality_feature&locality=…`. */
  LocalityFeature: 'locality_feature',
} as const;
export type AdPlacement = (typeof AdPlacement)[keyof typeof AdPlacement];

/** Most promoted results one homepage feature response carries. */
export const AD_HOMEPAGE_FEATURE_MAX = 4;
/** Most promoted results one locality feature response carries, per locality. */
export const AD_LOCALITY_FEATURE_MAX = 3;

/** What a campaign buys. Reach is charged by the impression, traffic by the click. */
export const AdObjective = {
  Reach: 'reach',
  Traffic: 'traffic',
} as const;
export type AdObjective = (typeof AdObjective)[keyof typeof AdObjective];

/**
 * How a slot is priced (ADS-010). Only a fixed price from the rate card is
 * offered. `auction` is named so a request for it is refused by name
 * (`AD_PRICING_MODEL_UNAVAILABLE`) rather than as an unknown value: there
 * is no auction, so the platform never bids in one (ADS-011).
 */
export const AdPricingModel = {
  FixedPrice: 'fixed_price',
  Auction: 'auction',
} as const;
export type AdPricingModel = (typeof AdPricingModel)[keyof typeof AdPricingModel];

/** What one charge pays for. */
export const AdChargeUnit = {
  Impression: 'impression',
  Click: 'click',
} as const;
export type AdChargeUnit = (typeof AdChargeUnit)[keyof typeof AdChargeUnit];

/** What the advertiser has set. Delivery also depends on the listing, the budget and the schedule. */
export const AdCampaignState = {
  Active: 'active',
  /** Paused by the advertiser; resumable. */
  Paused: 'paused',
  /** Ended for good: never delivers again, keeps its record. */
  Ended: 'ended',
} as const;
export type AdCampaignState = (typeof AdCampaignState)[keyof typeof AdCampaignState];

/**
 * Whether a campaign delivers right now, and if not, why. Read at the
 * instant it is asked, from the same conditions every surface applies when
 * it serves: nothing is stored or set by a job.
 */
export const AdDeliveryStatus = {
  Delivering: 'delivering',
  /** Not delivering; `reasons` says every reason. */
  Stopped: 'stopped',
} as const;
export type AdDeliveryStatus = (typeof AdDeliveryStatus)[keyof typeof AdDeliveryStatus];

/** Each reason a campaign is not delivering now. */
export const AdDeliveryStop = {
  /** Before `startsAt`. */
  NotStarted: 'not_started',
  /** At or after `endsAt`. */
  ScheduleOver: 'schedule_over',
  PausedByAdvertiser: 'paused_by_advertiser',
  Ended: 'ended',
  /**
   * ADS-013: the listing is not public now: not published, its organization
   * not active, taken down, or not in standing for its listing fee. Delivery
   * resumes by itself when it is public again.
   */
  ListingNotEligible: 'listing_not_eligible',
  /** ADS-014: what is left of the budget cannot pay for one more unit. */
  BudgetSpent: 'budget_spent',
  /**
   * ADS-020 to ADS-022: the organization's subscription includes none of
   * the campaign's placements now. Nothing about the campaign is changed:
   * it delivers again by itself once a plan that includes one is in force.
   */
  PlacementNotEntitled: 'placement_not_entitled',
} as const;
export type AdDeliveryStop = (typeof AdDeliveryStop)[keyof typeof AdDeliveryStop];

/** One slot and its stated maximum (ADS-009). */
export interface AdPlacementView {
  readonly placement: AdPlacement;
  /** The route that serves it. */
  readonly surface: string;
  /** Most promoted results one response carries; null where a share of the page caps it instead. */
  readonly maximumPerResponse: number | null;
  /** For search: most promoted results as a share of the page, shared with platform promotions (SEA-022). */
  readonly maximumSharePercent: number | null;
  readonly description: string;
}

/** A fixed price on the rate card (ADS-010). Never changed once recorded; a new price is a new rate. */
export interface AdPlacementRateView {
  readonly id: Uuid;
  readonly placement: AdPlacement;
  readonly chargeUnit: AdChargeUnit;
  readonly price: Money;
  readonly effectiveFrom: IsoDateTime;
}

/** `GET /ad-placements`. The slots, their maxima and the prices in force. Public. */
export interface AdPlacementCatalogue {
  readonly placements: readonly AdPlacementView[];
  /** The rate in force for each placement, unit and currency priced. */
  readonly rates: readonly AdPlacementRateView[];
}

/** `POST /admin/ad-placement-rates`. A platform administrator, in person. */
export interface CreateAdPlacementRateRequest {
  readonly placement: AdPlacement;
  readonly chargeUnit: AdChargeUnit;
  /** The price of one unit, in the currency's minor units. */
  readonly price: Money;
  /** Campaigns created from this instant are priced at it. Campaigns already created keep their price. */
  readonly effectiveFrom: IsoDateTime;
  readonly reason: string;
}

/**
 * Where a campaign may be shown (ADS-018). Places only: there is no field
 * for anything about the person who sees it, and the request refuses one.
 */
export interface AdTargeting {
  /**
   * Locality names, as listings and search name them. Empty: everywhere the
   * placement serves. A name that reads as a coordinate or an address is
   * refused.
   */
  readonly localities: readonly string[];
}

/**
 * `POST /organizations/{organizationId}/ad-campaigns`. An administrator of
 * the organization, in person, under an `Idempotency-Key`.
 *
 * The listing must be the organization's own and public now. Each
 * placement's price is the rate card's for that placement, the objective's
 * unit and the budget's currency; nothing in the request sets it.
 */
export interface CreateAdCampaignRequest {
  readonly listingId: Uuid;
  readonly name: string;
  readonly objective: AdObjective;
  /** The slots the campaign is shown in: one to three, each once. One budget pays for all of them. */
  readonly placements: readonly AdPlacement[];
  readonly pricingModel: AdPricingModel;
  /** The hard cap (ADS-014). Delivery stops when what is left cannot pay for one more unit. */
  readonly budget: Money;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  readonly targeting?: AdTargeting;
}

/**
 * `PATCH /organizations/{organizationId}/ad-campaigns/{campaignId}`. Pause,
 * resume or end, rename, or change the budget, never below what is spent.
 * `version` is the one last read; a stale one is refused `STALE_VERSION`.
 */
export interface ChangeAdCampaignRequest {
  readonly version: number;
  readonly state?: AdCampaignState;
  readonly name?: string;
  /** In the campaign's currency. */
  readonly budgetMinor?: number;
}

/** ADS-015, ADS-016: what a campaign has delivered and spent. The advertiser's own, and nobody else's. */
export interface AdCampaignPerformance {
  /** Impressions recorded: deduplicated per viewer per window, bots excluded. */
  readonly impressions: number;
  /** Clicks recorded: one per impression at most, bots excluded. */
  readonly clicks: number;
  readonly spent: Money;
  /** Budget less spend. */
  readonly remaining: Money;
  /** Spend posted to the ledger in bills. */
  readonly billed: Money;
  /** Spend not yet in a bill. */
  readonly unbilled: Money;
}

export interface AdCampaignDelivery {
  readonly status: AdDeliveryStatus;
  /** Empty while delivering. */
  readonly reasons: readonly AdDeliveryStop[];
}

/** One slot a campaign targets, at the price it was created with (ADS-008, ADS-010). */
export interface AdCampaignPlacementView {
  readonly placement: AdPlacement;
  /** The rate card's price for one `chargeUnit` here when the campaign was created. Never changes. */
  readonly unitPrice: Money;
  /**
   * ADS-020 to ADS-022: whether the organization's subscription includes
   * this placement now. One it does not is switched off and kept as it was;
   * it delivers again once a plan that includes it is in force
   * (`GET /subscription-plans`).
   */
  readonly entitled: boolean;
}

/** A campaign, as its organization sees it (ADS-008). */
export interface AdCampaignView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly listingId: Uuid;
  readonly name: string;
  readonly objective: AdObjective;
  readonly placements: readonly AdCampaignPlacementView[];
  readonly pricingModel: AdPricingModel;
  readonly chargeUnit: AdChargeUnit;
  readonly budget: Money;
  readonly targeting: AdTargeting;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  readonly state: AdCampaignState;
  readonly delivery: AdCampaignDelivery;
  readonly performance: AdCampaignPerformance;
  readonly version: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly endedAt: IsoDateTime | null;
}

/**
 * ADS-017: a bill for delivered advertising, posted to the ledger as
 * `advertising_billed`. It is exactly the deliveries in it.
 */
export interface AdCampaignBillView {
  readonly id: Uuid;
  readonly campaignId: Uuid;
  readonly amount: Money;
  readonly deliveryCount: number;
  readonly firstDeliveredAt: IsoDateTime;
  readonly lastDeliveredAt: IsoDateTime;
  readonly billedAt: IsoDateTime;
}

/**
 * `GET /promoted-listings`. A feature slot's promoted listings, each
 * labelled `promoted` (ADS-012). No parameter removes the label.
 */
export interface PromotedListingsPage {
  readonly items: readonly ListingSearchResult[];
  readonly pageInfo: PageInfo;
}

/** `POST /ad-clicks`. The token a promoted result carried. */
export interface AdClickRequest {
  readonly clickToken: string;
}

/** Whether the click was counted: not a repeat, and not from a known bot. */
export interface AdClickResult {
  readonly counted: boolean;
}
