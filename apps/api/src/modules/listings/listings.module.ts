import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { MandatesModule } from '@/modules/mandates/public';
import { ModerationModule } from '@/modules/moderation/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { ListingReviewsController } from './api/listing-reviews.controller';
import { AdminListingsController } from './api/admin-listings.controller';
import { ListingCounts } from './application/listing-counts';
import { StaffListings } from './application/staff-listings';
import { ListingsController } from './api/listings.controller';
import { PublishedListingsController } from './api/published-listings.controller';
import { ListingDirectory } from './application/listing-directory';
import { ListingEligibilitySweep, ListingExpiryJob } from './application/listing-jobs';
import { ListingGateReactions } from './application/listing-reactions';
import {
  ListingPublicationConditions,
  PublishGate,
  PublishListingUseCase,
} from './application/publish-gate';
import {
  ClaimListingReviewUseCase,
  DecideListingReviewUseCase,
  ListingReviewQueueUseCase,
  ReleaseListingReviewUseCase,
} from './application/review.use-cases';
import {
  AddressReleaseGrounds,
  ListingConditionProviders,
} from './application/publication-conditions';
import {
  GetPublishedListingUseCase,
  ListingModerationBridge,
  PublishedListingReader,
  ReleasePreciseAddressUseCase,
} from './application/public-listings';
import { ListingPropertyReactions } from './application/listing-property-reactions';
import { ListingLifecycle } from './application/listing-support';
import {
  ArchiveListingUseCase,
  CompleteListingUseCase,
  CreateListingUseCase,
  GetListingUseCase,
  ListListingRevisionsUseCase,
  ListListingsUseCase,
  PauseListingUseCase,
  SubmitListingUseCase,
  UpdateListingUseCase,
  WithdrawListingUseCase,
} from './application/listing.use-cases';

/**
 * Listings (PROP-010 to PROP-024): commercial advertisements over the
 * catalogue, each for one intent, published only through the publish gate.
 */
@Module({
  imports: [
    JobsModule,
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    OrganizationsModule,
    PropertiesModule,
    MandatesModule,
    ModerationModule,
  ],
  controllers: [
    AdminListingsController,
    ListingsController,
    ListingReviewsController,
    PublishedListingsController,
  ],
  providers: [
    ListingCounts,
    StaffListings,
    ListingLifecycle,
    ListingDirectory,
    ListingConditionProviders,
    AddressReleaseGrounds,
    PublishedListingReader,
    GetPublishedListingUseCase,
    ReleasePreciseAddressUseCase,
    ListingModerationBridge,
    ListingPropertyReactions,
    PublishGate,
    ListingPublicationConditions,
    PublishListingUseCase,
    ListingGateReactions,
    ListingExpiryJob,
    ListingEligibilitySweep,
    ListingReviewQueueUseCase,
    ClaimListingReviewUseCase,
    ReleaseListingReviewUseCase,
    DecideListingReviewUseCase,
    CreateListingUseCase,
    UpdateListingUseCase,
    SubmitListingUseCase,
    PauseListingUseCase,
    WithdrawListingUseCase,
    CompleteListingUseCase,
    ArchiveListingUseCase,
    GetListingUseCase,
    ListListingsUseCase,
    ListListingRevisionsUseCase,
  ],
  exports: [
    ListingCounts,
    StaffListings,
    ListingLifecycle,
    ListingDirectory,
    ListingConditionProviders,
    AddressReleaseGrounds,
    PublishedListingReader,
    ListingPublicationConditions,
  ],
})
export class ListingsModule {}
