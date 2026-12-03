import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { ListingsModule } from '@/modules/listings/public';
import { ModerationModule } from '@/modules/moderation/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { MediaController } from './api/media.controller';
import { MediaModerationBridge } from './application/media-moderation';
import { MediaScanHandler } from './application/media-scan.handler';
import {
  AddGalleryPhotoUseCase,
  AddMediaLinkUseCase,
  ListListingMediaUseCase,
  ReceiveMediaUploadUseCase,
  RemoveMediaUseCase,
  RequestMediaUploadUseCase,
  ServeMediaVariantUseCase,
} from './application/media.use-cases';
import { MEDIA_ADAPTERS } from './infrastructure/media-adapters';

/**
 * A listing's media (PROP-025 to PROP-033): photos through an upload intent,
 * validated by content, stripped of metadata, quarantined until scanned, and
 * served only as derived variants; links from allowlisted providers.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    ListingsModule,
    ModerationModule,
    PropertiesModule,
  ],
  controllers: [MediaController],
  providers: [
    ...MEDIA_ADAPTERS,
    MediaScanHandler,
    MediaModerationBridge,
    RequestMediaUploadUseCase,
    ReceiveMediaUploadUseCase,
    AddMediaLinkUseCase,
    AddGalleryPhotoUseCase,
    ListListingMediaUseCase,
    RemoveMediaUseCase,
    ServeMediaVariantUseCase,
  ],
})
export class MediaModule {}
