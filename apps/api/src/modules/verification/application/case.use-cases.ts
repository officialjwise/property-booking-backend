import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  VerificationStatus,
  type CursorPage,
  type CursorPageQuery,
  type VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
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
import { OPEN_STATUSES } from '../domain/verification-lifecycle';
import type {
  VerificationCaseEntity,
  VerificationPrecheckEntity,
} from '../infrastructure/verification.entities';
import { VerificationTables } from '../infrastructure/verification-tables';
import {
  CaseTransitions,
  VERIFICATION_AGGREGATE,
  VerificationEvent,
  VerificationSubjectRegistry,
  casePayload,
} from './verification-support';

const OFFICERS = [PlatformRole.VerificationOfficer];

/** The scope a subject reaches cases with: its organizations, or all of them for an officer. */
export function caseScope(subject: UserSubject): OrganizationScope {
  return holdsEffectiveRole(subject, OFFICERS)
    ? OrganizationScope.platformWide(subject, OFFICERS)
    : OrganizationScope.ofSubject(subject);
}

/** A case as one caller may see it. Officer-only parts are absent for applicants. */
export interface CaseRecord {
  readonly verificationCase: VerificationCaseEntity;
  /** Advisory pre-checks; null unless the caller is a verification officer. */
  readonly prechecks: readonly VerificationPrecheckEntity[] | null;
  readonly isOfficer: boolean;
}

export async function caseRecord(
  manager: EntityManager,
  subject: UserSubject,
  verificationCase: VerificationCaseEntity,
): Promise<CaseRecord> {
  const isOfficer = holdsEffectiveRole(subject, OFFICERS);
  const prechecks = isOfficer
    ? await VerificationTables.prechecks.find(manager, caseScope(subject), {
        where: { caseId: verificationCase.id },
        order: { ranAt: 'ASC' },
        take: 50,
      })
    : null;
  return { verificationCase, prechecks, isOfficer };
}

/**
 * `POST /verification-cases`. TRU-001, TRU-002, TRU-006. An administrator
 * opens a case for something their organization answers for.
 */
@Injectable()
export class OpenVerificationCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly subjects: VerificationSubjectRegistry,
    private readonly transitions: CaseTransitions,
  ) {}

  async execute(
    subject: UserSubject,
    input: {
      readonly organizationId: string;
      readonly subjectType: VerificationSubjectType;
      readonly subjectId: string;
    },
  ): Promise<CaseRecord> {
    this.authorization.ensure(subject, Action.VerificationCaseOpen, {
      type: 'verification_case',
      organizationId: input.organizationId,
    });
    if (!this.subjects.supports(input.subjectType)) {
      throw validationFailed([
        {
          field: 'subjectType',
          rule: 'supportedSubject',
          message: `${input.subjectType} cannot be verified until what it verifies exists on the platform`,
        },
      ]);
    }
    const scope = OrganizationScope.ofSubject(subject).narrowTo(input.organizationId);
    return this.dataSource.transaction(async (manager) => {
      const resolved = await this.subjects.resolve(
        manager,
        input.subjectType,
        input.subjectId,
        input.organizationId,
      );
      if (!resolved) {
        throw notFound('Subject');
      }
      // TRU-006, read across organizations: a person's identity is one
      // subject whichever organization asks. The unique index
      // verification_cases_one_open_uniq holds it under a race.
      const open = await VerificationTables.cases.count(
        manager,
        OrganizationScope.forSystem('subject-resolution'),
        { subjectType: input.subjectType, subjectId: input.subjectId, status: In(OPEN_STATUSES) },
      );
      if (open > 0) {
        throw caseAlreadyOpen();
      }
      const now = this.clock.now();
      const verificationCase = await VerificationTables.cases
        .insert(manager, scope, {
          id: randomUUID(),
          organizationId: input.organizationId,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          status: VerificationStatus.Draft,
          level: null,
          openedBy: subject.userId,
          openedAt: now,
          submittedAt: null,
          decidedAt: null,
          validFrom: null,
          validUntil: null,
          decisionReason: null,
          claimedBy: null,
          claimedUntil: null,
          updatedAt: now,
        })
        .catch((error: unknown) => {
          throw isUniqueViolation(error) ? caseAlreadyOpen() : error;
        });
      await this.transitions.record(
        manager,
        scope,
        verificationCase,
        null,
        VerificationStatus.Draft,
        { type: 'user', id: subject.userId },
        null,
      );
      await this.audit.record(
        {
          action: AuditAction.VerificationCaseOpened,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: input.organizationId,
          targetType: 'verification_case',
          targetId: verificationCase.id,
          metadata: { subjectType: input.subjectType, subjectId: input.subjectId },
        },
        manager,
      );
      return caseRecord(manager, subject, verificationCase);
    });
  }
}

function caseAlreadyOpen(): AppError {
  return new AppError(
    ErrorCode.VERIFICATION_CASE_OPEN,
    'A verification of that kind is already open for it.',
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { driverError?: { code?: string } }).driverError?.code === '23505';
}

/** `GET /verification-cases/{caseId}`. The organization's members, and officers. */
@Injectable()
export class GetVerificationCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<CaseRecord> {
    const manager = this.dataSource.manager;
    const verificationCase = await VerificationTables.cases.findOne(manager, caseScope(subject), {
      id: caseId,
    });
    if (!verificationCase) {
      throw notFound('Verification case');
    }
    this.authorization.ensure(subject, Action.VerificationCaseRead, {
      type: 'verification_case',
      organizationId: verificationCase.organizationId,
    });
    return caseRecord(manager, subject, verificationCase);
  }
}

/** `GET /verification-cases?organizationId=`. Newest first. */
@Injectable()
export class ListVerificationCasesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<CaseRecord>> {
    this.authorization.ensure(subject, Action.VerificationCaseRead, {
      type: 'verification_case',
      organizationId,
    });
    const scope = caseScope(subject).narrowTo(organizationId);
    const rows = await keysetPage(
      VerificationTables.cases.createQueryBuilder(this.dataSource.manager, scope, 'case'),
      'case',
      'openedAt',
      query,
    ).getMany();
    const isOfficer = holdsEffectiveRole(subject, OFFICERS);
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.openedAt, id: row.id }),
      (verificationCase) => ({ verificationCase, prechecks: null, isOfficer }),
    );
  }
}

/** `POST /verification-cases/{caseId}/submissions`. TRU-003. */
@Injectable()
export class SubmitVerificationCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly transitions: CaseTransitions,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<CaseRecord> {
    const scope = OrganizationScope.ofSubject(subject);
    return this.dataSource.transaction(async (manager) => {
      const verificationCase = await VerificationTables.cases.findOne(
        manager,
        scope,
        { id: caseId },
        { lock: 'pessimistic_write' },
      );
      if (!verificationCase) {
        throw notFound('Verification case');
      }
      this.authorization.ensure(subject, Action.VerificationCaseSubmit, {
        type: 'verification_case',
        organizationId: verificationCase.organizationId,
      });
      const evidence = await VerificationTables.evidence.count(manager, scope, {
        caseId,
        status: In(['quarantined', 'clean']),
      });
      if (evidence === 0) {
        throw new AppError(
          ErrorCode.VERIFICATION_STATE_INVALID,
          'Add evidence before submitting the case.',
        );
      }
      const submitted = await this.transitions.apply(
        manager,
        scope,
        verificationCase,
        'submit',
        { type: 'user', id: subject.userId },
        null,
        { submittedAt: this.clock.now() },
      );
      if (!submitted) {
        throw new AppError(
          ErrorCode.VERIFICATION_STATE_INVALID,
          `A case that is ${verificationCase.status.replace(/_/g, ' ')} cannot be submitted.`,
        );
      }
      await this.audit.record(
        {
          action: AuditAction.VerificationCaseSubmitted,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: verificationCase.organizationId,
          targetType: 'verification_case',
          targetId: caseId,
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: VERIFICATION_AGGREGATE,
          aggregateId: caseId,
          eventType: VerificationEvent.CaseSubmitted,
          payload: { ...casePayload(submitted) },
        },
        manager,
      );
      return caseRecord(manager, subject, submitted);
    });
  }
}
