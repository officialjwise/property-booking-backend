import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { FeesModule } from '@/modules/fees/public';
import { IdentityModule } from '@/modules/identity/public';
import { ListingsModule } from '@/modules/listings/public';
import { OutboxModule } from '@/modules/outbox/public';
import { SettingsModule } from '@/modules/settings/public';
import { PartnerFeedController } from './api/partner-feed.controller';
import { PartnerSurfaceGuard } from './api/partner-surface.guard';
import { PartnersAdminController } from './api/partners-admin.controller';
import {
  PartnerReferralReportController,
  ReferralArrivalsController,
  ReferralsAdminController,
} from './api/referrals.controller';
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
import { ReferralAttribution } from './application/referral-attribution';
import {
  ApproveReferralTermsUseCase,
  ClaimReferralArrivalUseCase,
  GetPartnerReferralReportUseCase,
  IssueReferralLinkUseCase,
  RecordReferralArrivalUseCase,
} from './application/referral.use-cases';

/**
 * Partners (PRT-001 to PRT-014, PRT-023 to PRT-026; INV-E1 to INV-E4): the
 * registry, credentials, the scoped read-only feed and its sync job, and
 * the channel adapter slot, which nothing fills; and referrals (PRT-015 to
 * PRT-022, INV-E6): signed links, arrivals, last-touch attribution from the
 * outbox, and each partner's own report, behind [GATE-DPIA]. It reads listings only
 * through their public view and organizations' plans only through their
 * entitlements, and writes nothing outside its own tables. No marketplace
 * is connected, and nothing here calls out of the platform.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    FeesModule,
    IdentityModule,
    JobsModule,
    ListingsModule,
    OutboxModule,
    SettingsModule,
  ],
  controllers: [
    PartnerFeedController,
    PartnersAdminController,
    ReferralsAdminController,
    ReferralArrivalsController,
    PartnerReferralReportController,
  ],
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
    ApproveReferralTermsUseCase,
    IssueReferralLinkUseCase,
    RecordReferralArrivalUseCase,
    ClaimReferralArrivalUseCase,
    GetPartnerReferralReportUseCase,
    ReferralAttribution,
  ],
  exports: [PartnerSurfaceGuard],
})
export class PartnersModule {}
