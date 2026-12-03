import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { MandatesModule } from '@/modules/mandates/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { ListingsController } from './api/listings.controller';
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
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    OrganizationsModule,
    PropertiesModule,
    MandatesModule,
  ],
  controllers: [ListingsController],
  providers: [
    ListingLifecycle,
    ListingPropertyReactions,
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
  exports: [ListingLifecycle],
})
export class ListingsModule {}
