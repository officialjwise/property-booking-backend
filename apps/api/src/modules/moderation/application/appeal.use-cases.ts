import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AppealStatus,
  AuditAction,
  ErrorCode,
  ModerationAction,
  OrganizationRole,
  PlatformRole,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  holdsEffectiveRole,
  type UserSubject,
} from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import type {
  ModerationAppealEntity,
  ModerationDecisionEntity,
} from '../infrastructure/moderation.entities';
import { ModerationTables } from '../infrastructure/moderation-tables';
import {
  MODERATION_AGGREGATE,
  ModerationEvent,
  lockContent,
  moderatorScope,
  type AppealDecidedPayload,
} from './moderation-support';

/** A decision as its organization and moderators see it, with its appeal if one was made. */
export interface DecisionRecord {
  readonly decision: ModerationDecisionEntity;
  readonly appeal: ModerationAppealEntity | null;
}

/** What the organization is shown: what changed its content. A dismissal changed nothing. */
const SHOWN_TO_THE_ORGANIZATION = [ModerationAction.TakeDown, ModerationAction.Restore];

async function withAppeals(
  manager: EntityManager,
  scope: OrganizationScope,
  decisions: readonly ModerationDecisionEntity[],
): Promise<DecisionRecord[]> {
  const appeals =
    decisions.length === 0
      ? []
      : await ModerationTables.appeals.find(manager, scope, {
          where: { decisionId: In(decisions.map((decision) => decision.id)) },
        });
  return decisions.map((decision) => ({
    decision,
    appeal: appeals.find((appeal) => appeal.decisionId === decision.id) ?? null,
  }));
}

/**
 * `GET /organizations/{organizationId}/moderation-decisions`. TRU-029. The
 * organization's members see what was taken down or restored and why, with
 * any appeal; never who reported it. Newest first.
 */
@Injectable()
export class ListOrganizationModerationDecisionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<DecisionRecord>> {
    this.authorization.ensure(subject, Action.ModerationDecisionList, {
      type: 'organization',
      id: organizationId,
    });
    const scope = (
      holdsEffectiveRole(subject, [PlatformRole.Moderator])
        ? moderatorScope(subject)
        : OrganizationScope.ofSubject(subject)
    ).narrowTo(organizationId);
    const manager = this.dataSource.manager;
    const rows = await keysetPage(
      ModerationTables.decisions
        .createQueryBuilder(manager, scope, 'decision')
        .andWhere('decision.action IN (:...shown)', { shown: SHOWN_TO_THE_ORGANIZATION }),
      'decision',
      'decidedAt',
      query,
    ).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.decidedAt, id: row.id }),
      (row) => row,
    );
    return { items: await withAppeals(manager, scope, page.items), pageInfo: page.pageInfo };
  }
}

/**
 * `POST /moderation-decisions/{decisionId}/appeals`. TRU-030. The
 * organization's administrators appeal a take-down of its content, once,
 * with a statement. The database holds it to one per decision.
 */
@Injectable()
export class AppealModerationDecisionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    decisionId: string,
    statement: string,
  ): Promise<ModerationAppealEntity> {
    const scope = OrganizationScope.ofSubject(subject, [OrganizationRole.Administrator]);
    return this.dataSource.transaction(async (manager) => {
      // Read in the scope of every organization the caller belongs to, so a
      // member who is not an administrator is refused openly, and anyone
      // else is told nothing exists.
      const decision = await ModerationTables.decisions.findOne(
        manager,
        OrganizationScope.ofSubject(subject),
        { id: decisionId },
      );
      if (!decision) {
        throw notFound('Decision');
      }
      this.authorization.ensure(subject, Action.ModerationAppealCreate, {
        type: 'moderation_decision',
        organizationId: decision.organizationId,
      });
      if (decision.action !== ModerationAction.TakeDown) {
        throw new AppError(ErrorCode.APPEAL_NOT_PERMITTED, 'Only a take-down can be appealed.');
      }
      const existing = await ModerationTables.appeals.count(manager, scope, { decisionId });
      if (existing > 0) {
        throw new AppError(ErrorCode.APPEAL_NOT_PERMITTED, 'This decision has been appealed.');
      }
      const now = this.clock.now();
      let appeal: ModerationAppealEntity;
      try {
        appeal = await ModerationTables.appeals.insert(manager, scope, {
          id: randomUUID(),
          decisionId,
          organizationId: decision.organizationId,
          appellantId: subject.userId,
          statement,
          originalDeciderId: decision.decidedBy,
          status: AppealStatus.Pending,
          createdAt: now,
          decidedBy: null,
          decidedAt: null,
          decisionReason: null,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError(ErrorCode.APPEAL_NOT_PERMITTED, 'This decision has been appealed.');
        }
        throw error;
      }
      await this.audit.record(
        {
          action: AuditAction.ModerationAppealed,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: decision.organizationId,
          targetType: 'moderation_appeal',
          targetId: appeal.id,
          metadata: { decisionId },
        },
        manager,
      );
      return appeal;
    });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'driverError' in error &&
    typeof error.driverError === 'object' &&
    error.driverError !== null &&
    'code' in error.driverError &&
    error.driverError.code === '23505'
  );
}

/**
 * `GET /moderation-appeals`. TRU-030. Pending appeals, oldest first, each
 * with the decision appealed; without those the caller decided, which they
 * may not decide.
 */
@Injectable()
export class ModerationAppealQueueUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<DecisionRecord>> {
    this.authorization.ensure(subject, Action.ModerationQueueRead, {
      type: 'work_queue',
      queue: 'moderation',
    });
    const scope = moderatorScope(subject);
    const manager = this.dataSource.manager;
    const rows = await keysetPage(
      ModerationTables.appeals
        .createQueryBuilder(manager, scope, 'appeal')
        .andWhere('appeal.status = :pending', { pending: AppealStatus.Pending })
        .andWhere('appeal.originalDeciderId <> :me', { me: subject.userId }),
      'appeal',
      'createdAt',
      query,
      'ASC',
    ).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
    const decisions =
      page.items.length === 0
        ? []
        : await ModerationTables.decisions.find(manager, scope, {
            where: { id: In(page.items.map((appeal) => appeal.decisionId)) },
          });
    return {
      items: page.items.map((appeal) => ({
        decision: decisions.find((decision) => decision.id === appeal.decisionId)!,
        appeal,
      })),
      pageInfo: page.pageInfo,
    };
  }
}

export interface AppealDecisionInput {
  readonly outcome: typeof AppealStatus.Upheld | typeof AppealStatus.Overturned;
  readonly reason: string;
}

/**
 * `POST /moderation-appeals/{appealId}/decisions`. TRU-030, TRU-031. A
 * moderator other than the one who made the decision upholds it, and the
 * content stays down, or overturns it, and the content is restored in the
 * same transaction: a `restore` decision is recorded and the take-down
 * ended, so it is available again the moment this commits. Decided in one
 * conditional step: of two moderators deciding at once, one does, and the
 * other is told it has been decided. The organization is told either way.
 */
@Injectable()
export class DecideModerationAppealUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(
    subject: UserSubject,
    appealId: string,
    input: AppealDecisionInput,
  ): Promise<DecisionRecord> {
    this.authorization.ensure(subject, Action.ModerationQueueRead, {
      type: 'work_queue',
      queue: 'moderation',
    });
    const scope = moderatorScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const appeal = await ModerationTables.appeals.findOne(manager, scope, { id: appealId });
      if (!appeal) {
        throw notFound('Appeal');
      }
      this.authorization.ensure(subject, Action.ModerationAppealDecide, {
        type: 'moderation_appeal',
        organizationId: appeal.organizationId,
        originalDeciderId: appeal.originalDeciderId,
      });
      const decision = (await ModerationTables.decisions.findOne(manager, scope, {
        id: appeal.decisionId,
      }))!;
      await lockContent(manager, decision.contentType, decision.contentId);
      const now = this.clock.now();
      const decided = await ModerationTables.appeals.update(
        manager,
        scope,
        { id: appealId, status: AppealStatus.Pending },
        {
          status: input.outcome,
          decidedBy: subject.userId,
          decidedAt: now,
          decisionReason: input.reason,
        },
      );
      if (decided === 0) {
        throw new AppError(ErrorCode.APPEAL_NOT_PERMITTED, 'This appeal has been decided.');
      }

      const restored = input.outcome === AppealStatus.Overturned;
      if (restored) {
        const restoration = await ModerationTables.decisions.insert(manager, scope, {
          id: randomUUID(),
          flagId: decision.flagId,
          organizationId: decision.organizationId,
          contentType: decision.contentType,
          contentId: decision.contentId,
          action: ModerationAction.Restore,
          reason: input.reason,
          reasonCode: null,
          decidedBy: subject.userId,
          decidedAt: now,
        });
        await ModerationTables.takedowns.update(
          manager,
          scope,
          { decisionId: decision.id, restoredAt: IsNull() },
          { restoredAt: now, restoredBy: restoration.id },
        );
      }
      const payload: AppealDecidedPayload = {
        appealId,
        decisionId: decision.id,
        organizationId: decision.organizationId,
        contentType: decision.contentType,
        contentId: decision.contentId,
        outcome: input.outcome,
        reason: input.reason,
        restored,
        decidedAt: now.toISOString(),
      };
      await this.outbox.publish(
        {
          aggregateType: MODERATION_AGGREGATE,
          aggregateId: appealId,
          eventType: ModerationEvent.AppealDecided,
          payload: { ...payload },
        },
        manager,
      );
      await this.audit.record(
        {
          action: AuditAction.ModerationAppealDecided,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: decision.organizationId,
          targetType: 'moderation_appeal',
          targetId: appealId,
          reason: input.reason,
          metadata: { decisionId: decision.id, outcome: input.outcome, restored },
        },
        manager,
      );
      return {
        decision,
        appeal: {
          ...appeal,
          status: input.outcome,
          decidedBy: subject.userId,
          decidedAt: now,
          decisionReason: input.reason,
        },
      };
    });
  }
}
