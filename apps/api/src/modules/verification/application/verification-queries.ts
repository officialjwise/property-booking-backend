import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AuditAction,
  VerificationStatus,
  asIsoDateTime,
  type Uuid,
  type VerificationSubjectType,
  type VerificationSummary,
} from '@officialjwise/property-booking-contracts';
import { In, LessThanOrEqual, MoreThan, MoreThanOrEqual, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import { OPEN_STATUSES, isCurrentApproval } from '../domain/verification-lifecycle';
import type { VerificationCaseEntity } from '../infrastructure/verification.entities';
import { VerificationTables } from '../infrastructure/verification-tables';
import {
  CaseTransitions,
  VERIFICATION_AGGREGATE,
  VerificationEvent,
  casePayload,
  type TransitionActor,
  type VerificationApprovalEndedPayload,
} from './verification-support';

/** Where a subject's verification stands at an instant, as `AgentLicences` needs it. */
export interface VerificationState {
  readonly isOpen: boolean;
  /** An approval covers the instant: approved, not ended, inside its validity. */
  readonly isApprovedNow: boolean;
  /** There has been an approval, live or ended. */
  readonly wasApproved: boolean;
}

/**
 * What other modules may know about a verification (TRU-015): level, status,
 * validity and a reference, and nothing else. Never the evidence, the
 * officer, the reason or anything read from a document. Every answer is
 * computed from the approval's validity at the instant asked, so a lapsed
 * approval stops counting at once, before any sweep has run (INV-D3).
 */
@Injectable()
export class VerificationQueries {
  /** The approval in force for the subject at `at`, if any. */
  async isVerified(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    at: Date,
  ): Promise<boolean> {
    return (await this.currentApproval(manager, subjectType, subjectId, at)) !== null;
  }

  /**
   * TRU-015's summary of the approval in force for the subject at `at`, or
   * null: what a trust signal is made from (TRU-022 to TRU-024), so a lapsed
   * approval is gone from it at once.
   */
  async currentApprovalOf(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    at: Date,
  ): Promise<VerificationSummary | null> {
    const approval = await this.currentApproval(manager, subjectType, subjectId, at);
    return approval ? summarise(approval) : null;
  }

  /**
   * Whether an approval is in force at `at` for a case whose evidence was
   * submitted at or after `since`: what a subject whose details changed at
   * `since` needs, since evidence submitted earlier was about the old ones
   * (PAY-049).
   */
  async isVerifiedSince(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    at: Date,
    since: Date,
  ): Promise<boolean> {
    const approvals = await VerificationTables.cases.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation'),
      {
        where: {
          subjectType,
          subjectId,
          status: VerificationStatus.Approved,
          submittedAt: MoreThanOrEqual(since),
          validFrom: LessThanOrEqual(at),
          validUntil: MoreThan(at),
        },
      },
    );
    return approvals.some((approval) => isCurrentApproval(approval, at));
  }

  /** TRU-015's summary of the subject's latest decided case, or null when none was decided. */
  async summaryOf(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
  ): Promise<VerificationSummary | null> {
    const [latest] = await VerificationTables.cases.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation'),
      {
        where: {
          subjectType,
          subjectId,
          status: In([
            VerificationStatus.Approved,
            VerificationStatus.Expired,
            VerificationStatus.Rejected,
          ]),
        },
        order: { decidedAt: 'DESC', id: 'DESC' },
        take: 1,
      },
    );
    return latest ? summarise(latest) : null;
  }

  /** Verification states of several subjects at `at`, such as agents' licences. */
  async statesOf(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectIds: readonly string[],
    at: Date,
  ): Promise<ReadonlyMap<string, VerificationState>> {
    if (subjectIds.length === 0) {
      return new Map();
    }
    const cases = await VerificationTables.cases.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation'),
      {
        where: { subjectType, subjectId: In([...subjectIds]) },
        order: { decidedAt: 'DESC', openedAt: 'DESC' },
        take: 500,
      },
    );
    return new Map(
      subjectIds.map((subjectId) => {
        const theirs = cases.filter((verificationCase) => verificationCase.subjectId === subjectId);
        const isOpen = theirs.some((verificationCase) =>
          OPEN_STATUSES.includes(verificationCase.status),
        );
        const isApprovedNow = theirs.some((verificationCase) =>
          isCurrentApproval(verificationCase, at),
        );
        const wasApproved = theirs.some(
          (verificationCase) =>
            verificationCase.status === VerificationStatus.Approved ||
            verificationCase.status === VerificationStatus.Expired,
        );
        return [subjectId, { isOpen, isApprovedNow, wasApproved }];
      }),
    );
  }

  private async currentApproval(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    at: Date,
  ): Promise<VerificationCaseEntity | null> {
    const candidates = await VerificationTables.cases.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation'),
      {
        where: {
          subjectType,
          subjectId,
          status: VerificationStatus.Approved,
          validFrom: LessThanOrEqual(at),
          validUntil: MoreThan(at),
        },
        take: 1,
      },
    );
    const [approval] = candidates;
    return approval && isCurrentApproval(approval, at) ? approval : null;
  }
}

export function summarise(verificationCase: VerificationCaseEntity): VerificationSummary {
  return {
    subjectType: verificationCase.subjectType,
    level: verificationCase.level,
    status: verificationCase.status,
    validFrom: verificationCase.validFrom ? asIsoDateTime(verificationCase.validFrom) : null,
    validUntil: verificationCase.validUntil ? asIsoDateTime(verificationCase.validUntil) : null,
    reference: verificationCase.id as Uuid,
  };
}

/**
 * Ends approvals: when they lapse (TRU-004), and early when what they
 * approved has changed, such as a licence's details. Each end is recorded as
 * a transition, audited, and published as `verification.approval_ended`, so
 * the organization is told and what depended on the approval reacts.
 */
@Injectable()
export class ApprovalEnder {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly transitions: CaseTransitions,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** Ends every approval of the subject, in the caller's transaction. Returns how many ended. */
  async endApprovalsOf(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    reason: string,
    actor: TransitionActor,
  ): Promise<number> {
    const scope = OrganizationScope.forSystem('event-reaction');
    const approvals = await VerificationTables.cases.find(manager, scope, {
      where: { subjectType, subjectId, status: VerificationStatus.Approved },
      lock: 'pessimistic_write',
    });
    let ended = 0;
    for (const approval of approvals) {
      if (await this.end(manager, approval, 'superseded', reason, actor)) {
        ended += 1;
      }
    }
    return ended;
  }

  /**
   * Ends one approval. A lapsed one keeps its validity end; one ended early
   * is cut short to now, so it never reads as having run its course.
   */
  async end(
    manager: EntityManager,
    approval: VerificationCaseEntity,
    cause: 'lapsed' | 'superseded',
    reason: string,
    actor: TransitionActor,
  ): Promise<boolean> {
    const scope = OrganizationScope.forSystem('event-reaction', [approval.organizationId]);
    const now = this.clock.now();
    const cutShort =
      cause === 'superseded' && approval.validUntil && approval.validUntil.getTime() > now.getTime()
        ? {
            validUntil: new Date(Math.max(now.getTime(), (approval.validFrom?.getTime() ?? 0) + 1)),
          }
        : {};
    const ended = await this.transitions.apply(
      manager,
      scope,
      approval,
      'expire',
      actor,
      reason,
      cutShort,
    );
    if (!ended) {
      return false;
    }
    await this.audit.record(
      {
        action: AuditAction.VerificationApprovalEnded,
        actorType: actor.type,
        actorId: actor.id,
        organizationId: approval.organizationId,
        targetType: 'verification_case',
        targetId: approval.id,
        reason,
        metadata: { cause, subjectType: approval.subjectType },
      },
      manager,
    );
    const payload: VerificationApprovalEndedPayload = {
      ...casePayload(approval),
      cause,
      reason,
      endedAt: now.toISOString(),
    };
    await this.outbox.publish(
      {
        aggregateType: VERIFICATION_AGGREGATE,
        aggregateId: approval.id,
        eventType: VerificationEvent.ApprovalEnded,
        payload: { ...payload },
      },
      manager,
    );
    return true;
  }

  /** TRU-004: a lapsed approval opens its re-verification rather than silently continuing. */
  async openReverification(
    manager: EntityManager,
    lapsed: VerificationCaseEntity,
  ): Promise<boolean> {
    const scope = OrganizationScope.forSystem('scheduled-sweep');
    const open = await VerificationTables.cases.count(manager, scope, {
      subjectType: lapsed.subjectType,
      subjectId: lapsed.subjectId,
      status: In(OPEN_STATUSES),
    });
    if (open > 0) {
      return false;
    }
    const now = this.clock.now();
    const draft = await VerificationTables.cases.insert(manager, scope, {
      id: randomUUID(),
      organizationId: lapsed.organizationId,
      subjectType: lapsed.subjectType,
      subjectId: lapsed.subjectId,
      status: VerificationStatus.Draft,
      level: null,
      openedBy: null,
      openedAt: now,
      submittedAt: null,
      decidedAt: null,
      validFrom: null,
      validUntil: null,
      decisionReason: null,
      claimedBy: null,
      claimedUntil: null,
      updatedAt: now,
    });
    await this.transitions.record(
      manager,
      scope,
      draft,
      null,
      VerificationStatus.Draft,
      { type: 'system', id: null },
      `Re-verification of ${lapsed.id}, whose approval lapsed`,
    );
    return true;
  }
}
