import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  AdCampaignBillEntity,
  AdCampaignEntity,
  AdCampaignPlacementEntity,
  AdDeliveryEntity,
} from './advertising.entities';

/**
 * The only handles on this module's organization-owned tables. Each is
 * scoped: every query made through one carries the caller's
 * `OrganizationScope` (ADR-0008), so an advertiser reads its own campaigns,
 * their placements, deliveries and bills and nobody else's (ADS-016). The rate card belongs
 * to no organization and is read through the entity manager.
 */
export const AdvertisingTables = {
  campaigns: new TenantScopedRepository(AdCampaignEntity),
  placements: new TenantScopedRepository(AdCampaignPlacementEntity),
  deliveries: new TenantScopedRepository(AdDeliveryEntity),
  bills: new TenantScopedRepository(AdCampaignBillEntity),
} as const;
