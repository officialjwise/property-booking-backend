import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  FlagStatus,
  ModerationAction,
  PlatformRole,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { Brackets, DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { claimLapsesAt, claimableBy, holdsClaim, isClaimLive } from '@/common/queues/work-claims';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import type {
  ContentFlagEntity,
  ContentReportEntity,
  ModerationDecisionEntity,
} from '../infrastructure/moderation.entities';
import { ModerationTables } from '../infrastructure/moderation-tables';
import { worstReason } from '../domain/moderation';
import { TakedownHooks } from './takedown-hooks';
import {
  MODERATION_AGGREGATE,
  ModerationEvent,
  lockContent,
  moderatorScope,
  type ContentTakenDownPayload,
} from './moderation-support';

/** A flag and, when it was read on its own, its latest reports. */
export interface FlagRecord {
  readonly flag: ContentFlagEntity;
  readonly reports: readonly ContentReportEntity[] | null;
}

const REPORTS_SHOWN = 50;

function ensureModerator(authorization: AuthorizationService, subject: UserSubject): void {
  authorization.ensure(subject, Action.ModerationQueueRead, {
    type: 'work_queue',
    queue: 'moderation',
  });
}

/**
 * `GET /moderation-queue`. ADM-006, TRU-027. Open flags, the most severe
 * first and the oldest first within a severity, without those another
 * moderator holds.
 */
@Injectable()
export class ModerationQueueUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<FlagRecord>> {
    ensureModerator(this.authorization, subject);
    const now = this.clock.now();
    const rows = await keysetPage(
      ModerationTables.flags
        .createQueryBuilder(this.dataSource.manager, moderatorScope(subject), 'flag')
        .andWhere('flag.status = :open', { open: FlagStatus.Open })
        .andWhere(
          new Brackets((open) => {
            open
              .where('flag.claimedBy IS NULL')
              .orWhere('flag.claimedUntil <= :now', { now })
              .orWhere('flag.claimedBy = :me', { me: subject.userId });
          }),
        ),
      'flag',
      'queueKey',
      query,
      'ASC',
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.queueKey, id: row.id }),
      (flag) => ({ flag, reports: null }),
    );
  }
}

/** `GET /moderation-flags/{flagId}`. What was reported and when; never who. */
@Injectable()
export class GetModerationFlagUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, flagId: string): Promise<FlagRecord> {
    ensureModerator(this.authorization, subject);
    const scope = moderatorScope(subject);
    const manager = this.dataSource.manager;
    const flag = await ModerationTables.flags.findOne(manager, scope, { id: flagId });
    if (!flag) {
      throw notFound('Flag');
    }
    this.authorization.ensure(subject, Action.ModerationFlagRead, {
      type: 'moderation_flag',
      organizationId: flag.organizationId,
    });
    const reports = await ModerationTables.reports.find(
      manager,
      scope.narrowTo(flag.organizationId),
      {
        where: { flagId },
        order: { reportedAt: 'DESC', id: 'DESC' },
        take: REPORTS_SHOWN,
      },
    );
    return { flag, reports };
  }
}

/**
 * `POST /moderation-flags/{flagId}/claims`. ADM-007, ADM-008. A single
 * conditional update: of two moderators claiming at once, exactly one gets it.
 */
@Injectable()
export class ClaimModerationFlagUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, flagId: string): Promise<FlagRecord> {
    ensureModerator(this.authorization, subject);
    const scope = moderatorScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const found = await ModerationTables.flags.findOne(manager, scope, { id: flagId });
      if (!found) {
        throw notFound('Flag');
      }
      this.authorization.ensure(subject, Action.ModerationFlagClaim, {
        type: 'moderation_flag',
        organizationId: found.organizationId,
      });
      if (found.status !== FlagStatus.Open) {
        throw new AppError(ErrorCode.CONFLICT, 'Only an open flag can be claimed.');
      }
      const now = this.clock.now();
      const claimedUntil = claimLapsesAt(now);
      const claimed = await ModerationTables.flags.update(
        manager,
        scope,
        claimableBy<ContentFlagEntity>(
          { id: flagId, status: FlagStatus.Open },
          subject.userId,
          now,
        ),
        { claimedBy: subject.userId, claimedUntil },
      );
      if (claimed === 0) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another moderator holds this flag.');
      }
      await this.audit.record(
        {
          action: AuditAction.ModerationFlagClaimed,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: found.organizationId,
          targetType: 'content_flag',
          targetId: flagId,
          metadata: { claimedUntil: claimedUntil.toISOString() },
        },
        manager,
      );
      return { flag: { ...found, claimedBy: subject.userId, claimedUntil }, reports: null };
    });
  }
}

/** `DELETE /moderation-flags/{flagId}/claims/current`. ADM-009: back to the queue. */
@Injectable()
export class ReleaseModerationClaimUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, flagId: string): Promise<void> {
    ensureModerator(this.authorization, subject);
    const scope = moderatorScope(subject);
    await this.dataSource.transaction(async (manager) => {
      const found = await ModerationTables.flags.findOne(manager, scope, { id: flagId });
      if (!found) {
        throw notFound('Flag');
      }
      const released = await ModerationTables.flags.update(
        manager,
        scope,
        { id: flagId, claimedBy: subject.userId },
        { claimedBy: null, claimedUntil: null },
      );
      if (released === 0) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'You do not hold this flag.');
      }
      await this.audit.record(
        {
          action: AuditAction.ModerationFlagReleased,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: found.organizationId,
          targetType: 'content_flag',
          targetId: flagId,
        },
        manager,
      );
    });
  }
}

export interface FlagDecisionInput {
  readonly action: typeof ModerationAction.Dismiss | typeof ModerationAction.TakeDown;
  readonly reason: string;
}

/**
 * `POST /moderation-flags/{flagId}/decisions`. TRU-028, TRU-029, ADM-010.
 * The moderator holding the flag dismisses it or takes the content down,
 * with a reason; the decision ends the claim. A take-down is recorded in
 * `content_takedowns` in the same transaction, so every public surface that
 * reads it stops serving the content the moment this commits, and
 * `moderation.content_taken_down` is written beside it, so the organization
 * is told why.
 */
@Injectable()
export class DecideModerationFlagUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly takedownHooks: TakedownHooks,
  ) {}

  async execute(
    subject: UserSubject,
    flagId: string,
    input: FlagDecisionInput,
  ): Promise<ModerationDecisionEntity> {
    ensureModerator(this.authorization, subject);
    const scope = moderatorScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const peek = await ModerationTables.flags.findOne(manager, scope, { id: flagId });
      if (!peek) {
        throw notFound('Flag');
      }
      this.authorization.ensure(subject, Action.ModerationFlagDecide, {
        type: 'moderation_flag',
        organizationId: peek.organizationId,
      });
      // The content's lock first, then the flag's row, in the order a report takes them.
      await lockContent(manager, peek.contentType, peek.contentId);
      const found = (await ModerationTables.flags.findOne(
        manager,
        scope,
        { id: flagId },
        { lock: 'pessimistic_write' },
      ))!;
      const now = this.clock.now();
      if (found.status !== FlagStatus.Open || !holdsClaim(found, subject.userId, now)) {
        throw isClaimLive(found, now) && found.claimedBy !== subject.userId
          ? new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another moderator holds this flag.')
          : new AppError(ErrorCode.CONFLICT, 'Claim the open flag before deciding it.');
      }
      const decision = await ModerationTables.decisions.insert(manager, scope, {
        id: randomUUID(),
        flagId,
        organizationId: found.organizationId,
        contentType: found.contentType,
        contentId: found.contentId,
        action: input.action,
        reason: input.reason,
        reasonCode: input.action === ModerationAction.TakeDown ? worstReason(found.reasons) : null,
        decidedBy: subject.userId,
        decidedAt: now,
      });
      await ModerationTables.flags.update(
        manager,
        scope,
        { id: flagId },
        {
          status:
            input.action === ModerationAction.TakeDown ? FlagStatus.Actioned : FlagStatus.Dismissed,
          decidedAt: now,
          claimedBy: null,
          claimedUntil: null,
        },
      );
      if (input.action === ModerationAction.TakeDown) {
        await ModerationTables.takedowns.insert(manager, scope, {
          id: randomUUID(),
          organizationId: found.organizationId,
          contentType: found.contentType,
          contentId: found.contentId,
          decisionId: decision.id,
          takenDownAt: now,
          restoredAt: null,
          restoredBy: null,
        });
        await this.takedownHooks.takenDown(manager, {
          contentType: found.contentType,
          contentId: found.contentId,
          organizationId: found.organizationId,
        });
        const payload: ContentTakenDownPayload = {
          decisionId: decision.id,
          organizationId: found.organizationId,
          contentType: found.contentType,
          contentId: found.contentId,
          reason: input.reason,
          reasonCode: decision.reasonCode ?? undefined,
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
      }
      await this.audit.record(
        {
          action: AuditAction.ModerationDecided,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: found.organizationId,
          targetType: 'content_flag',
          targetId: flagId,
          reason: input.reason,
          metadata: {
            decisionId: decision.id,
            action: input.action,
            contentType: found.contentType,
            contentId: found.contentId,
          },
        },
        manager,
      );
      return decision;
    });
  }
}
