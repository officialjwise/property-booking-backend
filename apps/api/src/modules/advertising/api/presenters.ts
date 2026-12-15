import {
  AdDeliveryStatus,
  asIsoDateTime,
  type AdCampaignBillView,
  type AdCampaignView,
  type AdPlacementCatalogue,
  type AdPlacementRateView,
  type CurrencyCode,
  type Money,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { AdCampaignRecord } from '../application/ad-campaigns.use-cases';
import type { AdPlacementCatalogueRecord } from '../application/ad-placements.use-cases';
import type {
  AdCampaignBillEntity,
  AdPlacementRateEntity,
} from '../infrastructure/advertising.entities';

/*
 * Serialisation allowlists. Each view is built field by field from the
 * record: nothing reaches a response because an entity carries it. A
 * campaign's views never carry another advertiser's anything (ADS-016).
 */

const uuid = (value: string): Uuid => value as Uuid;

function money(amountMinor: string | bigint, currency: string): Money {
  return { amountMinor: Number(amountMinor), currency: currency as CurrencyCode };
}

export function presentRate(rate: AdPlacementRateEntity): AdPlacementRateView {
  return {
    id: uuid(rate.id),
    placement: rate.placement,
    chargeUnit: rate.chargeUnit,
    price: money(rate.priceMinor, rate.currency),
    effectiveFrom: asIsoDateTime(rate.effectiveFrom),
  };
}

export function presentCatalogue(record: AdPlacementCatalogueRecord): AdPlacementCatalogue {
  return {
    placements: record.placements.map((placement) => ({
      placement: placement.placement,
      surface: placement.surface,
      maximumPerResponse: placement.maximumPerResponse,
      maximumSharePercent: placement.maximumSharePercent,
      description: placement.description,
    })),
    rates: record.rates.map(presentRate),
  };
}

export function presentCampaign(record: AdCampaignRecord): AdCampaignView {
  const { campaign, figures } = record;
  const budget = BigInt(campaign.budgetMinor);
  const spent = BigInt(campaign.spentMinor);
  return {
    id: uuid(campaign.id),
    organizationId: uuid(campaign.organizationId),
    listingId: uuid(campaign.listingId),
    name: campaign.name,
    objective: campaign.objective,
    placements: record.placements.map((placement) => ({
      placement: placement.placement,
      unitPrice: money(placement.unitPriceMinor, placement.currency),
      entitled: record.entitledPlacements.includes(placement.placement),
    })),
    pricingModel: campaign.pricingModel,
    chargeUnit: campaign.chargeUnit,
    budget: money(budget, campaign.currency),
    targeting: { localities: [...campaign.targetLocalities] },
    startsAt: asIsoDateTime(campaign.startsAt),
    endsAt: asIsoDateTime(campaign.endsAt),
    state: campaign.state,
    delivery: {
      status: record.stops.length === 0 ? AdDeliveryStatus.Delivering : AdDeliveryStatus.Stopped,
      reasons: [...record.stops],
    },
    performance: {
      impressions: figures.impressions,
      clicks: figures.clicks,
      spent: money(spent, campaign.currency),
      remaining: money(budget - spent, campaign.currency),
      billed: money(figures.billedMinor, campaign.currency),
      unbilled: money(spent - figures.billedMinor, campaign.currency),
    },
    version: campaign.version,
    createdAt: asIsoDateTime(campaign.createdAt),
    updatedAt: asIsoDateTime(campaign.updatedAt),
    endedAt: campaign.endedAt ? asIsoDateTime(campaign.endedAt) : null,
  };
}

export function presentBill(bill: AdCampaignBillEntity): AdCampaignBillView {
  return {
    id: uuid(bill.id),
    campaignId: uuid(bill.campaignId),
    amount: money(bill.amountMinor, bill.currency),
    deliveryCount: bill.deliveryCount,
    firstDeliveredAt: asIsoDateTime(bill.firstDeliveredAt),
    lastDeliveredAt: asIsoDateTime(bill.lastDeliveredAt),
    billedAt: asIsoDateTime(bill.billedAt),
  };
}
