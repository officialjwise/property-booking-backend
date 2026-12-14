import { Module } from '@nestjs/common';
import { AdvertisingModule } from '@/modules/advertising/public';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { ListingsModule } from '@/modules/listings/public';
import { ModerationModule } from '@/modules/moderation/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { SearchPromotionsController } from './api/search-promotions.controller';
import { SearchController } from './api/search.controller';
import { GeoStrategies } from './application/geo-strategies';
import { ListingMapUseCase } from './application/listing-map.use-case';
import { PromotedListingsUseCase } from './application/promoted-listings.use-case';
import { SearchIndexer } from './application/search-indexer';
import { SearchListingsUseCase } from './application/search-listings.use-case';
import {
  CreateSearchPromotionUseCase,
  EndSearchPromotionUseCase,
  ListSearchPromotionsUseCase,
} from './application/search-promotions.use-cases';

/**
 * Public search and the map (SEA-001 to SEA-029), on PostgreSQL full text
 * and, where present, PostGIS. No search cluster: at the modelled catalogue
 * size it would add an index-sync failure mode for no measurable gain. The
 * seam, if one is ever needed, is `search_documents` and its indexer: a
 * cluster would be fed from the same events and queried behind the same
 * use-cases, and nothing outside this module would change.
 */
@Module({
  imports: [
    AdvertisingModule,
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    OrganizationsModule,
    ModerationModule,
    ListingsModule,
  ],
  controllers: [SearchController, SearchPromotionsController],
  providers: [
    GeoStrategies,
    SearchIndexer,
    SearchListingsUseCase,
    ListingMapUseCase,
    PromotedListingsUseCase,
    CreateSearchPromotionUseCase,
    ListSearchPromotionsUseCase,
    EndSearchPromotionUseCase,
  ],
  exports: [SearchIndexer, GeoStrategies],
})
export class SearchModule {}
