import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  VerificationStatus,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import type { OrganizationScope } from '@/modules/authorization/public';
import {
  nextVerificationStatus,
  type VerificationTransition,
} from '../domain/verification-lifecycle';
import type { VerificationCaseEntity } from '../infrastructure/verification.entities';
import { VerificationTables } from '../infrastructure/verification-tables';

export const VERIFICATION_AGGREGATE = 'verification_case';

/**
 * Events this module publishes. Organizations moves an organization through
 * its lifecycle on them and tells it when an approval ends; from phase 3 the
 * catalogue withdraws what depended on an approval that ended (INV-D3).
 * Payloads carry identifiers and statuses only: never evidence, never a field
 * read from a document (TRU-014).
 */
export const VerificationEvent = {
  CaseSubmitted: 'verification.case_submitted',
  Decided: 'verification.decided',
  /** An approval lapsed (TRU-004) or was ended early because what it approved changed. */
  ApprovalEnded: 'verification.approval_ended',
  EvidenceReceived: 'verification.evidence_received',
} as const;

export interface VerificationCasePayload {
  readonly caseId: string;
  readonly organizationId: string;
  readonly subjectType: VerificationSubjectType;
  readonly subjectId: string;
}

export interface VerificationDecidedPayload extends VerificationCasePayload {
  readonly outcome: string;
  readonly validUntil: string | null;
}

export interface VerificationApprovalEndedPayload extends VerificationCasePayload {
  readonly cause: 'lapsed' | 'superseded';
  readonly reason: string;
  readonly endedAt: string;
}

export function casePayload(verificationCase: VerificationCaseEntity): VerificationCasePayload {
  return {
    caseId: verificationCase.id,
    organizationId: verificationCase.organizationId,
    subjectType: verificationCase.subjectType,
    subjectId: verificationCase.subjectId,
  };
}

/* --------------------------------------------------------------- subjects */

/** What a subject's owning module says about it. */
export interface ResolvedSubject {
  /** The latest instant an approval may run to: for a licence, when the licence lapses. */
  readonly approvalCeiling: Date | null;
  /** For the licence register pre-check. */
  readonly licence?: {
    readonly market: string;
    readonly number: string;
    readonly expiresOn: string;
  };
}

/** Whether `subjectId` is something `organizationId` answers for; null when it is not. */
export type SubjectResolver = (
  manager: EntityManager,
  subjectId: string,
  organizationId: string,
) => Promise<ResolvedSubject | null>;

/**
 * Where subjects are looked up. The modules that own them (organizations,
 * properties) register a resolver per subject type from their own startup,
 * so verification never imports them: it knows subject types and ids, not
 * what they are. A type with no resolver cannot be verified yet.
 */
@Injectable()
export class VerificationSubjectRegistry {
  private readonly resolvers = new Map<VerificationSubjectType, SubjectResolver>();

  register(subjectType: VerificationSubjectType, resolver: SubjectResolver): void {
    this.resolvers.set(subjectType, resolver);
  }

  supports(subjectType: VerificationSubjectType): boolean {
    return this.resolvers.has(subjectType);
  }

  resolve(
    manager: EntityManager,
    subjectType: VerificationSubjectType,
    subjectId: string,
    organizationId: string,
  ): Promise<ResolvedSubject | null> {
    const resolver = this.resolvers.get(subjectType);
    return resolver ? resolver(manager, subjectId, organizationId) : Promise.resolve(null);
  }
}

/* ------------------------------------------------------------ transitions */

export interface TransitionActor {
  readonly type: 'user' | 'system';
  readonly id: string | null;
}

/**
 * Moves a case through its lifecycle and records the transition with actor
 * and reason (TRU-003). The update is conditional on the status the caller
 * read, so a case moved concurrently is never moved twice: the caller gets
 * null and decides what that means.
 */
@Injectable()
export class CaseTransitions {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async apply(
    manager: EntityManager,
    scope: OrganizationScope,
    verificationCase: VerificationCaseEntity,
    transition: VerificationTransition,
    actor: TransitionActor,
    reason: string | null,
    patch: Partial<VerificationCaseEntity> = {},
  ): Promise<VerificationCaseEntity | null> {
    const to = nextVerificationStatus(verificationCase.status, transition);
    if (to === null) {
      return null;
    }
    const now = this.clock.now();
    const changes = { ...patch, status: to, updatedAt: now };
    const changed = await VerificationTables.cases.update(
      manager,
      scope,
      { id: verificationCase.id, status: verificationCase.status },
      changes,
    );
    if (changed === 0) {
      return null;
    }
    if (to !== verificationCase.status) {
      await this.record(
        manager,
        scope,
        verificationCase,
        verificationCase.status,
        to,
        actor,
        reason,
      );
    }
    return { ...verificationCase, ...changes };
  }

  record(
    manager: EntityManager,
    scope: OrganizationScope,
    verificationCase: Pick<VerificationCaseEntity, 'id' | 'organizationId'>,
    from: VerificationStatus | null,
    to: VerificationStatus,
    actor: TransitionActor,
    reason: string | null,
  ): Promise<unknown> {
    return VerificationTables.transitions.insert(manager, scope, {
      id: randomUUID(),
      caseId: verificationCase.id,
      organizationId: verificationCase.organizationId,
      fromStatus: from,
      toStatus: to,
      actorType: actor.type,
      actorId: actor.id,
      reason,
      occurredAt: this.clock.now(),
    });
  }
}
