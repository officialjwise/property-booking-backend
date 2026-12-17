import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  MediaKind,
  MediaStatus,
  ModeratedContentType,
  type PublicMediaItem,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, IsNull } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  ListingConditionProviders,
  ListingDirectory,
  ListingLifecycle,
} from '@/modules/listings/public';
import {
  ModeratedContentRegistry,
  ModerationEvent,
  ModerationQueries,
  type ContentTakenDownPayload,
} from '@/modules/moderation/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { MediaTables } from '../infrastructure/media-tables';
import { removeMedia } from './media.use-cases';

/** Where a photograph is served from: its variant made for display, never the original (PROP-028). */
const displayPath = (mediaId: string): string => `/api/v1/media/${mediaId}/variants/display`;

/**
 * Media and moderation, and media in a public read (TRU-026 to TRU-029,
 * PROP-028):
 *
 * - an approved photo or link on a public listing can be reported;
 * - a takedown removes it at once from what is served and listed, and its
 *   listing leaves publication if it was the last approved media;
 * - a public read shows only approved media not taken down, a photo as its
 *   served variant, never the original.
 */
@Injectable()
export class MediaModerationBridge implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly contents: ModeratedContentRegistry,
    private readonly handlers: OutboxHandlerRegistry,
    private readonly conditions: ListingConditionProviders,
    private readonly listings: ListingDirectory,
    private readonly lifecycle: ListingLifecycle,
    private readonly moderation: ModerationQueries,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.contents.register(ModeratedContentType.Media, async (manager, contentId) => {
      const media = await MediaTables.items.findOne(
        manager,
        OrganizationScope.forSystem('content-report'),
        { id: contentId, status: MediaStatus.Approved, removedAt: IsNull() },
      );
      return media && (await this.listings.isPublic(manager, media.listingId))
        ? { organizationId: media.organizationId }
        : null;
    });
    this.handlers.register(ModerationEvent.ContentTakenDown, (event) => this.takenDown(event));
    this.conditions.provideCoverPhotos(async (manager, listingIds) => {
      const images = await MediaTables.items.find(
        manager,
        OrganizationScope.forSystem('public-read'),
        {
          where: {
            listingId: In([...listingIds]),
            kind: MediaKind.Image,
            status: MediaStatus.Approved,
            removedAt: IsNull(),
          },
          order: { position: 'ASC', createdAt: 'ASC', id: 'ASC' },
        },
      );
      const down = await this.moderation.takenDownAmong(
        manager,
        ModeratedContentType.Media,
        images.map((image) => image.id),
      );
      const covers = new Map<string, string>();
      for (const image of images) {
        if (!down.has(image.id) && !covers.has(image.listingId)) {
          covers.set(image.listingId, displayPath(image.id));
        }
      }
      return covers;
    });
    this.conditions.providePublicMedia(async (manager, listingId) => {
      const items = await MediaTables.items.find(
        manager,
        OrganizationScope.forSystem('public-read'),
        {
          where: { listingId, status: MediaStatus.Approved, removedAt: IsNull() },
          order: { position: 'ASC', createdAt: 'ASC', id: 'ASC' },
          take: 100,
        },
      );
      const down = await this.moderation.takenDownAmong(
        manager,
        ModeratedContentType.Media,
        items.map((item) => item.id),
      );
      return items
        .filter((item) => !down.has(item.id))
        .map((item): PublicMediaItem => ({
          id: item.id as Uuid,
          kind: item.kind,
          caption: item.caption,
          url: item.kind === MediaKind.Image ? displayPath(item.id) : item.linkUrl!,
        }));
    });
  }

  private async takenDown(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as ContentTakenDownPayload;
    if (payload.contentType !== ModeratedContentType.Media) {
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      const media = await MediaTables.items.findOne(
        manager,
        OrganizationScope.forSystem('event-reaction', [payload.organizationId]),
        { id: payload.contentId },
        { lock: 'pessimistic_write' },
      );
      if (!media || media.removedAt) {
        return;
      }
      await removeMedia(manager, this.clock, this.lifecycle, media, {
        actorId: null,
        reason: `Taken down by a moderator: ${payload.reason}`,
      });
      await this.audit.record(
        {
          action: AuditAction.MediaRemoved,
          actorType: 'system',
          organizationId: media.organizationId,
          targetType: 'media',
          targetId: media.id,
          metadata: { cause: 'moderation', decisionId: payload.decisionId },
        },
        manager,
      );
    });
  }
}
