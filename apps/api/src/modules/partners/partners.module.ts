import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { FeesModule } from '@/modules/fees/public';
import { ListingsModule } from '@/modules/listings/public';
import { PartnerFeedController } from './api/partner-feed.controller';
import { PartnerSurfaceGuard } from './api/partner-surface.guard';
import { PartnersAdminController } from './api/partners-admin.controller';
import { ListChannelAdaptersUseCase } from './application/channel-adapters';
import { PartnerAccess } from './application/partner-access';
import { PartnerChangeRows } from './application/partner-change-rows';
import {
  GetPartnerProfileUseCase,
  ReadPartnerFeedUseCase,
} from './application/partner-feed.use-cases';
import { PartnerFeedSyncJob } from './application/partner-feed-sync';
import { PartnerOffer } from './application/partner-offer';
import {
  ApprovePartnerScopeUseCase,
  CreatePartnerUseCase,
  IssuePartnerCredentialUseCase,
  ListPartnerAccessLogUseCase,
  ListPartnerCredentialsUseCase,
  PartnerRecords,
  ReadPartnersUseCase,
  RevokePartnerCredentialUseCase,
  UpdatePartnerUseCase,
} from './application/partner-registry.use-cases';

/**
 * Partners (PRT-001 to PRT-014, PRT-023 to PRT-026; INV-E1 to INV-E4): the
 * registry, credentials, the scoped read-only feed and its sync job, and
 * the channel adapter slot, which nothing fills. It reads listings only
 * through their public view and organizations' plans only through their
 * entitlements, and writes nothing outside its own tables. No marketplace
 * is connected, and nothing here calls out of the platform.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, FeesModule, JobsModule, ListingsModule],
  controllers: [PartnerFeedController, PartnersAdminController],
  providers: [
    PartnerSurfaceGuard,
    PartnerAccess,
    PartnerOffer,
    PartnerChangeRows,
    PartnerRecords,
    PartnerFeedSyncJob,
    ReadPartnerFeedUseCase,
    GetPartnerProfileUseCase,
    CreatePartnerUseCase,
    UpdatePartnerUseCase,
    ApprovePartnerScopeUseCase,
    IssuePartnerCredentialUseCase,
    RevokePartnerCredentialUseCase,
    ReadPartnersUseCase,
    ListPartnerCredentialsUseCase,
    ListPartnerAccessLogUseCase,
    ListChannelAdaptersUseCase,
  ],
  exports: [PartnerSurfaceGuard],
})
export class PartnersModule {}
