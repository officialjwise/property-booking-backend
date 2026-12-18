import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { FeesModule } from '@/modules/fees/public';
import { LedgerModule } from '@/modules/ledger/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { SettingsModule } from '@/modules/settings/public';
import {
  AdCampaignsController,
  AdPlacementRatesController,
  AdvertisingPublicController,
} from './api/advertising.controller';
import { AdvertisingBillingJob } from './application/ad-billing';
import {
  ChangeAdCampaignUseCase,
  CreateAdCampaignUseCase,
  GetAdCampaignUseCase,
  ListAdCampaignBillsUseCase,
  ListAdCampaignsUseCase,
} from './application/ad-campaigns.use-cases';
import { AdDelivery } from './application/ad-delivery';
import {
  CreateAdPlacementRateUseCase,
  GetAdPlacementCatalogueUseCase,
} from './application/ad-placements.use-cases';

/**
 * Advertising (ADS-008 to ADS-019): the rate card, an organization's
 * campaigns, their delivery into the defined slots under a hard budget cap,
 * and their billing to the ledger. Search serves the slots and asks this
 * module, through `AdDelivery`, what to show and to count it; this module
 * never reads search. No third-party network, tracker or pixel: nothing
 * here calls out of the platform (ADS-019).
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    FeesModule,
    JobsModule,
    LedgerModule,
    ListingsModule,
    OrganizationsModule,
    SettingsModule,
  ],
  controllers: [AdvertisingPublicController, AdPlacementRatesController, AdCampaignsController],
  providers: [
    AdDelivery,
    AdvertisingBillingJob,
    GetAdPlacementCatalogueUseCase,
    CreateAdPlacementRateUseCase,
    CreateAdCampaignUseCase,
    ListAdCampaignsUseCase,
    GetAdCampaignUseCase,
    ChangeAdCampaignUseCase,
    ListAdCampaignBillsUseCase,
  ],
  exports: [AdDelivery],
})
export class AdvertisingModule {}
