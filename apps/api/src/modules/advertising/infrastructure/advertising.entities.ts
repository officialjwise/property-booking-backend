import type {
  AdCampaignState,
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  AdPricingModel,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/*
 * Advertising (ADS-008 to ADS-019). Amounts are `bigint` in the database and
 * read as strings, so no price, budget or spend passes through a float.
 */

/** One price on the rate card. Never changed: a new price is a new row. */
@Entity({ name: 'ad_placement_rates' })
export class AdPlacementRateEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  placement!: AdPlacement;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'charge_unit', type: 'text' })
  chargeUnit!: AdChargeUnit;

  @Column({ name: 'price_minor', type: 'bigint' })
  priceMinor!: string;

  @Column({ name: 'effective_from', type: 'timestamptz' })
  effectiveFrom!: Date;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * A campaign. Owned by the advertising organization; reached only through
 * `advertising-tables.ts` (ADR-0008). `spentMinor` is the database's: only
 * a delivery moves it, under the campaign's lock.
 */
@Entity({ name: 'ad_campaigns' })
export class AdCampaignEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  objective!: AdObjective;

  /** The slots it targets; each is priced in `ad_campaign_placements`. */
  @Column({ type: 'text', array: true })
  placements!: AdPlacement[];

  @Column({ name: 'pricing_model', type: 'text' })
  pricingModel!: AdPricingModel;

  @Column({ name: 'charge_unit', type: 'text' })
  chargeUnit!: AdChargeUnit;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'budget_minor', type: 'bigint' })
  budgetMinor!: string;

  @Column({ name: 'spent_minor', type: 'bigint', insert: false, update: false })
  spentMinor!: string;

  @Column({ name: 'target_localities', type: 'text', array: true })
  targetLocalities!: string[];

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ type: 'text' })
  state!: AdCampaignState;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}

/**
 * One slot a campaign targets, at the rate card's price when the campaign
 * was created. Written with the campaign; never changed.
 */
@Entity({ name: 'ad_campaign_placements' })
export class AdCampaignPlacementEntity {
  @PrimaryColumn({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @PrimaryColumn({ type: 'text' })
  placement!: AdPlacement;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'charge_unit', type: 'text' })
  chargeUnit!: AdChargeUnit;

  @Column({ name: 'rate_id', type: 'uuid' })
  rateId!: string;

  @Column({ name: 'unit_price_minor', type: 'bigint' })
  unitPriceMinor!: string;
}

/**
 * One impression or click. Priced and charged by the database from its
 * campaign; never edited but once, when billed, and never deleted.
 */
@Entity({ name: 'ad_deliveries' })
export class AdDeliveryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ type: 'text' })
  placement!: AdPlacement;

  @Column({ type: 'text' })
  kind!: AdChargeUnit;

  @Column({ name: 'impression_id', type: 'uuid', nullable: true })
  impressionId!: string | null;

  @Column({ name: 'pricing_model', type: 'text' })
  pricingModel!: AdPricingModel;

  @Column({ name: 'unit_price_minor', type: 'bigint' })
  unitPriceMinor!: string;

  @Column({ name: 'charged_minor', type: 'bigint' })
  chargedMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'viewer_digest', type: 'text', nullable: true })
  viewerDigest!: string | null;

  @Column({ name: 'dedup_bucket', type: 'bigint', nullable: true })
  dedupBucket!: string | null;

  @Column({ name: 'delivered_at', type: 'timestamptz' })
  deliveredAt!: Date;

  @Column({ name: 'bill_id', type: 'uuid', nullable: true })
  billId!: string | null;
}

/** ADS-017: a bill for delivered advertising, posted to the ledger. Append-only. */
@Entity({ name: 'ad_campaign_bills' })
export class AdCampaignBillEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ name: 'delivery_count', type: 'integer' })
  deliveryCount!: number;

  @Column({ name: 'first_delivered_at', type: 'timestamptz' })
  firstDeliveredAt!: Date;

  @Column({ name: 'last_delivered_at', type: 'timestamptz' })
  lastDeliveredAt!: Date;

  @Column({ name: 'posting_id', type: 'uuid' })
  postingId!: string;

  @Column({ name: 'billed_at', type: 'timestamptz' })
  billedAt!: Date;
}

export const ADVERTISING_ENTITIES = [
  AdPlacementRateEntity,
  AdCampaignEntity,
  AdCampaignPlacementEntity,
  AdDeliveryEntity,
  AdCampaignBillEntity,
];
