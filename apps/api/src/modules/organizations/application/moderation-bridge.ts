import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ModeratedContentType,
  OrganizationNoticeKind,
  OrganizationStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  ModeratedContentRegistry,
  ModerationEvent,
  type AppealDecidedPayload,
  type ContentTakenDownPayload,
} from '@/modules/moderation/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { OrganizationTables } from '../infrastructure/organization-tables';
import { OrganizationNoticeWriter } from './notices/organization-notices';

/**
 * Where organizations meet moderation, in this direction only: moderation
 * never imports organizations.
 *
 * - It makes an organization's public profile reportable, and only while
 *   there is one: while the organization is active (TRU-025, TRU-026).
 * - It tells the organization when its content is taken down and how its
 *   appeal was decided, with the reason (TRU-029, TRU-031).
 */
@Injectable()
export class ModerationBridge implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly contents: ModeratedContentRegistry,
    private readonly handlers: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    this.contents.register(ModeratedContentType.Profile, async (manager, organizationId) => {
      const organization = await OrganizationTables.organizations.findOne(
        manager,
        OrganizationScope.forSystem('subject-resolution', [organizationId]),
        {},
      );
      return organization?.status === OrganizationStatus.Active ? { organizationId } : null;
    });
    this.handlers.register(ModerationEvent.ContentTakenDown, (event) => this.onTakenDown(event));
    this.handlers.register(ModerationEvent.AppealDecided, (event) => this.onAppealDecided(event));
  }

  private async onTakenDown(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as ContentTakenDownPayload;
    await this.dataSource.transaction((manager) =>
      this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: OrganizationNoticeKind.ContentTakenDown,
        reason: payload.reason,
        reference: { type: 'moderation_decision', id: payload.decisionId },
        details: {
          contentType: payload.contentType,
          contentId: payload.contentId,
          ...(payload.reasonCode ? { reasonCode: payload.reasonCode } : {}),
        },
        sourceEventId: event.id,
      }),
    );
  }

  private async onAppealDecided(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as AppealDecidedPayload;
    await this.dataSource.transaction((manager) =>
      this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: OrganizationNoticeKind.ModerationAppealDecided,
        reason: payload.reason,
        reference: { type: 'moderation_appeal', id: payload.appealId },
        details: {
          outcome: payload.outcome,
          restored: payload.restored,
          decisionId: payload.decisionId,
          contentType: payload.contentType,
          contentId: payload.contentId,
        },
        sourceEventId: event.id,
      }),
    );
  }
}
