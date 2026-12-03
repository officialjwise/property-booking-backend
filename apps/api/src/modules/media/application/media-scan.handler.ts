import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  MediaRejection,
  MediaStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { ListingConditionProviders, ListingLifecycle } from '@/modules/listings/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import type { MalwareScanner } from '@/modules/verification/public';
import {
  MEDIA_SCANNER,
  MEDIA_STORE,
  MEDIA_VARIANT_GENERATOR,
  type MediaStore,
  type VariantGenerator,
} from '../domain/ports';
import { MediaTables } from '../infrastructure/media-tables';
import { MediaEvent } from './media.use-cases';

/**
 * The quarantine (PROP-026, PROP-028). A photo waits in `scanning` until the
 * scan answers:
 *
 * - clean: its variants are derived and stored, and it is approved;
 * - infected: it is rejected and its stored bytes removed;
 * - unavailable, as with no scanner contracted: it stays quarantined,
 *   unpublished and unserved. Never approved by default (TRU-020's rule,
 *   applied to media).
 *
 * It also answers the publish gate's media condition (6) for listings.
 */
@Injectable()
export class MediaScanHandler implements OnModuleInit {
  private readonly logger = new Logger(MediaScanHandler.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEDIA_STORE) private readonly store: MediaStore,
    @Inject(MEDIA_SCANNER) private readonly scanner: MalwareScanner,
    @Inject(MEDIA_VARIANT_GENERATOR) private readonly generator: VariantGenerator,
    private readonly registry: OutboxHandlerRegistry,
    private readonly conditions: ListingConditionProviders,
    private readonly lifecycle: ListingLifecycle,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.registry.register(MediaEvent.Uploaded, (event) => this.handle(event));
    // Condition 6: at least one approved media item, not removed.
    this.conditions.provideApprovedMediaCount((manager, listingId) =>
      MediaTables.items.count(manager, OrganizationScope.forSystem('eligibility-evaluation'), {
        listingId,
        status: MediaStatus.Approved,
        removedAt: IsNull(),
      }),
    );
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const { mediaId, organizationId } = event.payload as {
      readonly mediaId: string;
      readonly organizationId: string;
    };
    await this.dataSource.transaction(async (manager) => {
      const scope = OrganizationScope.forSystem('event-reaction', [organizationId]);
      const media = await MediaTables.items.findOne(
        manager,
        scope,
        { id: mediaId },
        { lock: 'pessimistic_write' },
      );
      if (
        !media ||
        media.status !== MediaStatus.Scanning ||
        !media.storageKey ||
        !media.contentType
      ) {
        return; // a second delivery, or nothing left to scan
      }
      const content = await this.store.get(media.storageKey);
      if (!content) {
        return;
      }
      const verdict = await this.scanner.scan(content);
      const now = this.clock.now();
      if (verdict.verdict === 'unavailable') {
        this.logger.warn(`Media ${media.id} stays quarantined: ${verdict.detail}`);
        return;
      }
      if (verdict.verdict === 'infected') {
        await MediaTables.items.update(
          manager,
          scope,
          { id: media.id },
          {
            status: MediaStatus.Rejected,
            rejectionReason: MediaRejection.Infected,
            scannedAt: now,
            updatedAt: now,
          },
        );
        await this.store.remove(media.storageKey);
        await this.audit.record(
          {
            action: AuditAction.MediaRejected,
            actorType: 'system',
            organizationId,
            targetType: 'media',
            targetId: media.id,
            metadata: { reason: MediaRejection.Infected, signature: verdict.signature },
          },
          manager,
        );
        return;
      }
      const before = await MediaTables.items.count(manager, scope, {
        listingId: media.listingId,
        status: MediaStatus.Approved,
        removedAt: IsNull(),
      });
      for (const variant of await this.generator.variants(content, media.contentType)) {
        const storageKey = `${organizationId}/${media.id}/variants/${variant.name}`;
        await this.store.put(storageKey, variant.content);
        await MediaTables.variants.insert(manager, scope, {
          id: randomUUID(),
          mediaId: media.id,
          organizationId,
          name: variant.name,
          contentType: variant.contentType,
          byteSize: variant.content.length,
          storageKey,
          createdAt: now,
        });
      }
      await MediaTables.items.update(
        manager,
        scope,
        { id: media.id },
        { status: MediaStatus.Approved, scannedAt: now, approvedAt: now, updatedAt: now },
      );
      await this.lifecycle.mediaChanged(manager, media.listingId, {
        previous: { approvedMedia: before },
        actorId: null,
      });
      await this.audit.record(
        {
          action: AuditAction.MediaApproved,
          actorType: 'system',
          organizationId,
          targetType: 'media',
          targetId: media.id,
        },
        manager,
      );
    });
  }
}
