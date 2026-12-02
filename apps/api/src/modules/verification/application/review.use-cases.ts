import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  VerificationOutcome,
  VerificationStatus,
  type CursorPage,
  type CursorPageQuery,
  type VerificationLevel,
} from '@officialjwise/property-booking-contracts';
import { Brackets, DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { claimLapsesAt, claimableBy, holdsClaim, isClaimLive } from '@/common/queues/work-claims';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import type { VerificationCaseEntity } from '../infrastructure/verification.entities';
import { VerificationTables } from '../infrastructure/verification-tables';
import { caseRecord, type CaseRecord } from './case.use-cases';
import {
  CaseTransitions,
  VERIFICATION_AGGREGATE,
  VerificationEvent,
  VerificationSubjectRegistry,
  casePayload,
} from './verification-support';

const OFFICERS = [PlatformRole.VerificationOfficer];
const IN_QUEUE: readonly VerificationStatus[] = [
  VerificationStatus.Submitted,
  VerificationStatus.InReview,
];
const DAY_MS = 86_400_000;

function officerScope(subject: UserSubject): OrganizationScope {
  return OrganizationScope.platformWide(subject, OFFICERS);
}

/**
 * `GET /verification-queue`. ADM-006. Submitted cases waiting for an
 * officer, oldest submission first, without those another officer holds.
 */
@Injectable()
export class VerificationQueueUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<CaseRecord>> {
    this.authorization.ensure(subject, Action.VerificationQueueRead, {
      type: 'work_queue',
      queue: 'verification',
    });
    const now = this.clock.now();
    const rows = await keysetPage(
      VerificationTables.cases
        .createQueryBuilder(this.dataSource.manager, officerScope(subject), 'case')
        .andWhere('case.status IN (:...queued)', { queued: IN_QUEUE })
        .andWhere(
          new Brackets((open) => {
            open
              .where('case.claimedBy IS NULL')
              .orWhere('case.claimedUntil <= :now', { now })
              .orWhere('case.claimedBy = :me', { me: subject.userId });
          }),
        ),
      'case',
      'submittedAt',
      query,
      'ASC',
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.submittedAt ?? row.openedAt, id: row.id }),
      (verificationCase) => ({ verificationCase, prechecks: null, isOfficer: true }),
    );
  }
}

/**
 * `POST /verification-cases/{caseId}/claims`. ADM-007, ADM-008. A single
 * conditional update: of two officers claiming at once, exactly one gets it.
 * Claiming a submitted case takes it into review.
 */
@Injectable()
export class ClaimVerificationCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly transitions: CaseTransitions,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<CaseRecord> {
    this.authorization.ensure(subject, Action.VerificationQueueRead, {
      type: 'work_queue',
      queue: 'verification',
    });
    const scope = officerScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const found = await VerificationTables.cases.findOne(manager, scope, { id: caseId });
      if (!found) {
        throw notFound('Verification case');
      }
      this.authorization.ensure(subject, Action.VerificationCaseClaim, {
        type: 'verification_case',
        organizationId: found.organizationId,
      });
      if (!IN_QUEUE.includes(found.status)) {
        throw new AppError(
          ErrorCode.VERIFICATION_STATE_INVALID,
          'Only a submitted case can be claimed.',
        );
      }
      const now = this.clock.now();
      const claimedUntil = claimLapsesAt(now);
      const claimed = await VerificationTables.cases.update(
        manager,
        scope,
        claimableBy<VerificationCaseEntity>(
          { id: caseId, status: In(IN_QUEUE) },
          subject.userId,
          now,
        ),
        {
          claimedBy: subject.userId,
          claimedUntil,
          status: VerificationStatus.InReview,
          updatedAt: now,
        },
      );
      if (claimed === 0) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another officer holds this case.');
      }
      if (found.status === VerificationStatus.Submitted) {
        await this.transitions.record(
          manager,
          scope,
          found,
          found.status,
          VerificationStatus.InReview,
          { type: 'user', id: subject.userId },
          null,
        );
      }
      await this.audit.record(
        {
          action: AuditAction.VerificationCaseClaimed,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: found.organizationId,
          targetType: 'verification_case',
          targetId: caseId,
          metadata: { claimedUntil: claimedUntil.toISOString() },
        },
        manager,
      );
      return caseRecord(manager, subject, {
        ...found,
        status: VerificationStatus.InReview,
        claimedBy: subject.userId,
        claimedUntil,
        updatedAt: now,
      });
    });
  }
}

/** `DELETE /verification-cases/{caseId}/claims/current`. ADM-009: back to the queue. */
@Injectable()
export class ReleaseVerificationClaimUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<void> {
    this.authorization.ensure(subject, Action.VerificationQueueRead, {
      type: 'work_queue',
      queue: 'verification',
    });
    const scope = officerScope(subject);
    await this.dataSource.transaction(async (manager) => {
      const found = await VerificationTables.cases.findOne(manager, scope, { id: caseId });
      if (!found) {
        throw notFound('Verification case');
      }
      const released = await VerificationTables.cases.update(
        manager,
        scope,
        { id: caseId, claimedBy: subject.userId },
        { claimedBy: null, claimedUntil: null, updatedAt: this.clock.now() },
      );
      if (released === 0) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'You do not hold this case.');
      }
      await this.audit.record(
        {
          action: AuditAction.VerificationCaseReleased,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: found.organizationId,
          targetType: 'verification_case',
          targetId: caseId,
        },
        manager,
      );
    });
  }
}

export interface DecisionInput {
  readonly outcome: VerificationOutcome;
  readonly reason: string;
  readonly level?: VerificationLevel;
  readonly validUntil?: Date;
}

const TRANSITION_FOR = {
  approved: 'approve',
  rejected: 'reject',
  more_information_requested: 'request_information',
} as const;

/**
 * `POST /verification-cases/{caseId}/decisions`. TRU-003, TRU-004, TRU-007,
 * ADM-010. Only the officer holding the case decides, and a decision ends
 * the claim. An approval carries its validity, never longer than what it
 * approved: a licence's approval ends when the licence does. The database
 * refuses a decision by anyone not holding the verification officer role,
 * and an approval without such a decision.
 */
@Injectable()
export class DecideVerificationCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly subjects: VerificationSubjectRegistry,
    private readonly transitions: CaseTransitions,
  ) {}

  async execute(subject: UserSubject, caseId: string, input: DecisionInput): Promise<CaseRecord> {
    this.authorization.ensure(subject, Action.VerificationQueueRead, {
      type: 'work_queue',
      queue: 'verification',
    });
    const scope = officerScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const found = await VerificationTables.cases.findOne(
        manager,
        scope,
        { id: caseId },
        { lock: 'pessimistic_write' },
      );
      if (!found) {
        throw notFound('Verification case');
      }
      this.authorization.ensure(subject, Action.VerificationCaseDecide, {
        type: 'verification_case',
        organizationId: found.organizationId,
      });
      const now = this.clock.now();
      if (found.status !== VerificationStatus.InReview || !holdsClaim(found, subject.userId, now)) {
        throw isClaimLive(found, now) && found.claimedBy !== subject.userId
          ? new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another officer holds this case.')
          : new AppError(
              ErrorCode.VERIFICATION_STATE_INVALID,
              'Claim the case, while it is in review, before deciding it.',
            );
      }
      const approval =
        input.outcome === VerificationOutcome.Approved
          ? await this.approvalTerms(manager, found, input, now)
          : null;

      await VerificationTables.decisions.insert(manager, scope, {
        id: randomUUID(),
        caseId,
        organizationId: found.organizationId,
        outcome: input.outcome,
        level: approval?.level ?? null,
        reason: input.reason,
        validFrom: approval ? now : null,
        validUntil: approval?.validUntil ?? null,
        decidedBy: subject.userId,
        decidedAt: now,
      });
      const decided = await this.transitions.apply(
        manager,
        scope,
        found,
        TRANSITION_FOR[input.outcome],
        { type: 'user', id: subject.userId },
        input.reason,
        {
          decidedAt: now,
          decisionReason: input.reason,
          claimedBy: null,
          claimedUntil: null,
          level: approval?.level ?? null,
          validFrom: approval ? now : null,
          validUntil: approval?.validUntil ?? null,
        },
      );
      if (!decided) {
        throw new AppError(ErrorCode.VERIFICATION_STATE_INVALID, 'The case changed meanwhile.');
      }
      if (input.outcome !== VerificationOutcome.MoreInformationRequested) {
        // TRU-013: evidence is kept for the retention period from the decision.
        await VerificationTables.evidence.update(
          manager,
          scope,
          { caseId, status: In(['quarantined', 'clean', 'rejected']) },
          {
            retainUntil: new Date(
              now.getTime() + this.config.verification.evidenceRetentionDays * DAY_MS,
            ),
          },
        );
      }
      await this.audit.record(
        {
          action: AuditAction.VerificationDecided,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.VerificationOfficer,
          organizationId: found.organizationId,
          targetType: 'verification_case',
          targetId: caseId,
          reason: input.reason,
          metadata: {
            outcome: input.outcome,
            subjectType: found.subjectType,
            validUntil: approval?.validUntil.toISOString() ?? null,
          },
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: VERIFICATION_AGGREGATE,
          aggregateId: caseId,
          eventType: VerificationEvent.Decided,
          payload: {
            ...casePayload(decided),
            outcome: input.outcome,
            validUntil: approval?.validUntil.toISOString() ?? null,
          },
        },
        manager,
      );
      return caseRecord(manager, subject, decided);
    });
  }

  private async approvalTerms(
    manager: EntityManager,
    found: VerificationCaseEntity,
    input: DecisionInput,
    now: Date,
  ): Promise<{ readonly level: VerificationLevel; readonly validUntil: Date }> {
    if (input.level === undefined || input.validUntil === undefined) {
      throw validationFailed([
        {
          field: 'validUntil',
          rule: 'approvalTerms',
          message: 'An approval needs a level and a validUntil',
        },
      ]);
    }
    if (input.validUntil.getTime() <= now.getTime()) {
      throw validationFailed([
        { field: 'validUntil', rule: 'future', message: 'validUntil must be in the future' },
      ]);
    }
    const resolved = await this.subjects.resolve(
      manager,
      found.subjectType,
      found.subjectId,
      found.organizationId,
    );
    if (!resolved) {
      throw new AppError(
        ErrorCode.VERIFICATION_STATE_INVALID,
        'What this case verifies no longer belongs to the organization.',
      );
    }
    if (
      resolved.approvalCeiling &&
      input.validUntil.getTime() > resolved.approvalCeiling.getTime()
    ) {
      throw validationFailed([
        {
          field: 'validUntil',
          rule: 'withinCeiling',
          message: `validUntil cannot be later than ${resolved.approvalCeiling.toISOString()}, when what it approves lapses`,
        },
      ]);
    }
    return { level: input.level, validUntil: input.validUntil };
  }
}
