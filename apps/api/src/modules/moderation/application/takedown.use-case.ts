import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  FlagStatus,
  ModerationAction,
  PlatformRole,
  type ModeratedContentType,
  type ReportReason,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  holdsEffectiveRole,
  type UserSubject,
} from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import type { ModerationDecisionEntity } from '../infrastructure/moderation.entities';
import { ModerationTables } from '../infrastructure/moderation-tables';
import { ModerationQueries } from './moderation-queries';
import {
  MODERATION_AGGREGATE,
  ModeratedContentRegistry,
  ModerationEvent,
  lockContent,
  type ContentTakenDownPayload,
} from './moderation-support';
import { TakedownHooks } from './takedown-hooks';

export interface DirectTakedownInput {
  readonly contentType: ModeratedContentType;
  readonly contentId: string;
  readonly reasonCode: ReportReason;
  readonly reason: string;
}

/** Who may take content down without a report: moderators and platform administrators. */
const TAKERS_DOWN = [PlatformRole.Moderator, PlatformRole.Administrator];

/**
 * `POST /moderation-takedowns`. ADM-019: withdraw a listing, or any other
 * published content, at once, without waiting for a report.
 *
 * It is the same decision a moderator makes on a flag, recorded the same
 * way, so everything that follows a take-down follows this one:
 * - `content_takedowns` hides it from every public surface the moment this
 *   commits, and the take-down hooks purge the search index in the same
 *   transaction (SEA-027);
 * - `moderation.content_taken_down` withdraws a listing and tells the
 *   organization the category and the reason (ADM-022, TRU-029);
 * - its administrators may appeal it once, to someone other than whoever
 *   took it down, and an appeal overturned restores it (ADM-023, TRU-030,
 *   TRU-031).
 *
 * An open report of the same content is decided by it, so no moderator later
 * decides a flag about content that is already down. Content nobody outside
 * its organization can see is not taken down: there is nothing to hide.
 */
@Injectable()
export class TakeDownContentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly takedownHooks: TakedownHooks,
    private readonly contents: ModeratedContentRegistry,
    private readonly moderation: ModerationQueries,
  ) {}

  async execute(
    subject: UserSubject,
    input: DirectTakedownInput,
  ): Promise<ModerationDecisionEntity> {
    return this.dataSource.transaction(async (manager) => {
      // The content's lock first, then its flag's row, in the order a report
      // and a flag decision take them.
      await lockContent(manager, input.contentType, input.contentId);
      // As a report finds it: content nobody outside its organization can
      // see, a withdrawn listing taken down earlier included, is not found.
      const content = await this.contents.resolve(manager, input.contentType, input.contentId);
      if (!content) {
        throw notFound('Content');
      }
      this.authorization.ensure(subject, Action.ModerationTakeDown, {
        type: 'moderated_content',
        organizationId: content.organizationId,
      });
      if (await this.moderation.isTakenDown(manager, input.contentType, input.contentId)) {
        throw conflict('This content is already taken down.');
      }

      const scope = OrganizationScope.platformWide(subject, TAKERS_DOWN).narrowTo(
        content.organizationId,
      );
      const now = this.clock.now();
      const open = await ModerationTables.flags.findOne(
        manager,
        scope,
        { contentType: input.contentType, contentId: input.contentId, status: FlagStatus.Open },
        { lock: 'pessimistic_write' },
      );
      const decision = await ModerationTables.decisions.insert(manager, scope, {
        id: randomUUID(),
        flagId: open?.id ?? null,
        organizationId: content.organizationId,
        contentType: input.contentType,
        contentId: input.contentId,
        action: ModerationAction.TakeDown,
        reason: input.reason,
        reasonCode: input.reasonCode,
        decidedBy: subject.userId,
        decidedAt: now,
      });
      if (open) {
        await ModerationTables.flags.update(
          manager,
          scope,
          { id: open.id },
          { status: FlagStatus.Actioned, decidedAt: now, claimedBy: null, claimedUntil: null },
        );
      }
      await ModerationTables.takedowns.insert(manager, scope, {
        id: randomUUID(),
        organizationId: content.organizationId,
        contentType: input.contentType,
        contentId: input.contentId,
        decisionId: decision.id,
        takenDownAt: now,
        restoredAt: null,
        restoredBy: null,
      });
      await this.takedownHooks.takenDown(manager, {
        contentType: input.contentType,
        contentId: input.contentId,
        organizationId: content.organizationId,
      });
      const payload: ContentTakenDownPayload = {
        decisionId: decision.id,
        organizationId: content.organizationId,
        contentType: input.contentType,
        contentId: input.contentId,
        reason: input.reason,
        reasonCode: input.reasonCode,
        takenDownAt: now.toISOString(),
      };
      await this.outbox.publish(
        {
          aggregateType: MODERATION_AGGREGATE,
          aggregateId: decision.id,
          eventType: ModerationEvent.ContentTakenDown,
          payload: { ...payload },
        },
        manager,
      );
      await this.audit.record(
        {
          action: AuditAction.ModerationDecided,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: holdsEffectiveRole(subject, [PlatformRole.Moderator])
            ? PlatformRole.Moderator
            : PlatformRole.Administrator,
          organizationId: content.organizationId,
          targetType: input.contentType,
          targetId: input.contentId,
          reason: input.reason,
          metadata: {
            decisionId: decision.id,
            action: ModerationAction.TakeDown,
            direct: true,
            reasonCode: input.reasonCode,
            flagId: open?.id ?? null,
          },
        },
        manager,
      );
      return decision;
    });
  }
}
