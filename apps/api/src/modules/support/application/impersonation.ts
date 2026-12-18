import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  IMPERSONATION_DEFAULT_MINUTES,
  PlatformRole,
  SupportCaseState,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, forbidden, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  type SupportCaseResource,
  type UserSubject,
} from '@/modules/authorization/public';
import {
  AccountDirectory,
  ImpersonationGrounds,
  ImpersonationTokens,
  SecurityNotice,
  StaffActions,
  StaffRoster,
  type ImpersonationGround,
  type RequestOrigin,
} from '@/modules/identity/public';
import { SupportCaseEntity } from '../infrastructure/support-case.entity';
import {
  SupportImpersonationConsentEntity,
  SupportImpersonationEntity,
} from '../infrastructure/support-impersonation.entity';

const EVERY_STAFF_ROLE = Object.values(PlatformRole);

const resourceOf = (supportCase: SupportCaseEntity): SupportCaseResource => ({
  type: 'support_case',
  requesterId: supportCase.requesterId,
});

async function lockCase(manager: EntityManager, caseId: string): Promise<SupportCaseEntity | null> {
  return manager
    .getRepository(SupportCaseEntity)
    .findOne({ where: { id: caseId }, lock: { mode: 'pessimistic_write' } });
}

function liveConsent(
  manager: EntityManager,
  caseId: string,
): Promise<SupportImpersonationConsentEntity | null> {
  return manager
    .getRepository(SupportImpersonationConsentEntity)
    .findOne({ where: { caseId, withdrawnAt: IsNull() } });
}

/**
 * `POST /support-cases/{caseId}/impersonation-consent`. ADM-025.
 *
 * The requester agrees, in person, that support may view the site as them
 * for this case. It stands until they withdraw it or the case is resolved.
 * Asked again while it stands, it answers the consent already given.
 */
@Injectable()
export class GrantImpersonationConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(subject: UserSubject, caseId: string): Promise<SupportImpersonationConsentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const supportCase = await lockCase(manager, caseId);
      if (!supportCase) {
        throw notFound('Support case');
      }
      this.authorization.ensure(subject, Action.ImpersonationConsentGrant, resourceOf(supportCase));
      if (supportCase.state === SupportCaseState.Resolved) {
        throw conflict('This case is resolved. Open a new one to ask for help again.');
      }
      const standing = await liveConsent(manager, caseId);
      if (standing) {
        return standing;
      }
      const consent: SupportImpersonationConsentEntity = {
        id: randomUUID(),
        caseId,
        userId: supportCase.requesterId,
        grantedAt: this.clock.now(),
        withdrawnAt: null,
      };
      await manager.getRepository(SupportImpersonationConsentEntity).insert(consent);
      await this.audit.record(
        {
          action: AuditAction.ImpersonationConsentGranted,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'support_case',
          targetId: caseId,
          metadata: { consentId: consent.id },
        },
        manager,
      );
      return consent;
    });
  }
}

/**
 * `DELETE /support-cases/{caseId}/impersonation-consent`. ADM-025.
 *
 * Withdrawn at once: an impersonation under it stops on its next request,
 * because every request reads the consent again. Withdrawing a consent that
 * is not in force changes nothing.
 */
@Injectable()
export class WithdrawImpersonationConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(subject: UserSubject, caseId: string): Promise<void> {
    return this.dataSource.transaction(async (manager) => {
      const supportCase = await lockCase(manager, caseId);
      if (!supportCase) {
        throw notFound('Support case');
      }
      this.authorization.ensure(
        subject,
        Action.ImpersonationConsentWithdraw,
        resourceOf(supportCase),
      );
      const standing = await liveConsent(manager, caseId);
      if (!standing) {
        return;
      }
      await manager
        .getRepository(SupportImpersonationConsentEntity)
        .update({ id: standing.id }, { withdrawnAt: this.clock.now() });
      await this.audit.record(
        {
          action: AuditAction.ImpersonationConsentWithdrawn,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'support_case',
          targetId: caseId,
          metadata: { consentId: standing.id },
        },
        manager,
      );
    });
  }
}

/** `GET /support-cases/{caseId}/impersonation-consent`: the consent in force, or 404. */
@Injectable()
export class GetImpersonationConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<SupportImpersonationConsentEntity> {
    const manager = this.dataSource.manager;
    const supportCase = await manager.getRepository(SupportCaseEntity).findOneBy({ id: caseId });
    if (!supportCase) {
      throw notFound('Support case');
    }
    this.authorization.ensure(subject, Action.SupportCaseRead, resourceOf(supportCase));
    const standing = await liveConsent(manager, caseId);
    if (!standing || supportCase.state === SupportCaseState.Resolved) {
      throw notFound('Consent');
    }
    return standing;
  }
}

export interface StartedImpersonationRecord {
  readonly impersonation: SupportImpersonationEntity;
  readonly accessToken: string;
}

/**
 * `POST /support-cases/{caseId}/impersonations`. ADM-025 to ADM-027.
 *
 * A member of support, in person and freshly re-authenticated, views the site
 * as the case's requester: never their own case, never a staff account, only
 * while the case is open and its consent stands, for at most 30 minutes, with
 * a reason in the audit trail. The requester is told at their own address
 * (ADM-027). The token answered is the only way in, and it only reads.
 */
@Injectable()
export class StartImpersonationUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly staff: StaffActions,
    private readonly roster: StaffRoster,
    private readonly accounts: AccountDirectory,
    private readonly tokens: ImpersonationTokens,
  ) {}

  execute(
    subject: UserSubject,
    caseId: string,
    input: { readonly reason: string; readonly minutes?: number },
    origin: RequestOrigin,
  ): Promise<StartedImpersonationRecord> {
    return this.staff.run(subject, async (manager, actor) => {
      const supportCase = await lockCase(manager, caseId);
      if (!supportCase) {
        throw notFound('Support case');
      }
      this.authorization.ensure(actor, Action.ImpersonationStart, resourceOf(supportCase));
      if (supportCase.state === SupportCaseState.Resolved) {
        throw conflict('This case is resolved.');
      }
      const userId = supportCase.requesterId;
      if (await this.roster.holdsRole(manager, userId, EVERY_STAFF_ROLE)) {
        throw forbidden('Nobody views the site as a member of staff.');
      }
      if (!(await this.accounts.activeAmong(manager, [userId])).has(userId)) {
        throw conflict('The requester’s account is not active.');
      }
      const consent = await liveConsent(manager, caseId);
      if (!consent) {
        throw conflict('The requester has not agreed to this. Ask them to, on the case.');
      }
      const startedAt = this.clock.now();
      const minutes = input.minutes ?? IMPERSONATION_DEFAULT_MINUTES;
      const impersonation: SupportImpersonationEntity = {
        id: randomUUID(),
        caseId,
        consentId: consent.id,
        userId,
        startedBy: actor.userId,
        staffSessionId: actor.sessionId,
        reason: input.reason,
        startedAt,
        expiresAt: new Date(startedAt.getTime() + minutes * 60_000),
        endedAt: null,
        endedBy: null,
      };
      await manager.getRepository(SupportImpersonationEntity).insert(impersonation);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.ImpersonationStarted,
        targetUserId: userId,
        notice: SecurityNotice.ImpersonationStarted,
        noticeDetails: {
          caseId,
          impersonationId: impersonation.id,
          expiresAt: impersonation.expiresAt.toISOString(),
        },
        origin,
        reason: input.reason,
        metadata: {
          impersonationId: impersonation.id,
          caseId,
          consentId: consent.id,
          expiresAt: impersonation.expiresAt.toISOString(),
        },
      });
      return {
        impersonation,
        accessToken: this.tokens.issue({
          impersonationId: impersonation.id,
          userId,
          staffUserId: actor.userId,
          issuedAt: startedAt,
          expiresAt: impersonation.expiresAt,
        }),
      };
    });
  }
}

/**
 * `DELETE /impersonations/{impersonationId}`. ADM-025.
 *
 * Whoever started it, or an administrator, ends it before its time. Its token
 * stops working on the next request. Ending one already over changes nothing.
 */
@Injectable()
export class EndImpersonationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(subject: UserSubject, impersonationId: string): Promise<void> {
    return this.dataSource.transaction(async (manager) => {
      const impersonation = await manager
        .getRepository(SupportImpersonationEntity)
        .findOne({ where: { id: impersonationId }, lock: { mode: 'pessimistic_write' } });
      if (!impersonation) {
        throw notFound('Impersonation');
      }
      this.authorization.ensure(subject, Action.ImpersonationEnd, {
        type: 'impersonation',
        startedBy: impersonation.startedBy,
      });
      const now = this.clock.now();
      if (impersonation.endedAt || impersonation.expiresAt.getTime() <= now.getTime()) {
        return;
      }
      await manager
        .getRepository(SupportImpersonationEntity)
        .update({ id: impersonation.id }, { endedAt: now, endedBy: subject.userId });
      await this.audit.record(
        {
          action: AuditAction.ImpersonationEnded,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'user',
          targetId: impersonation.userId,
          metadata: { impersonationId: impersonation.id, caseId: impersonation.caseId },
        },
        manager,
      );
    });
  }
}

interface GroundRow {
  readonly user_id: string;
  readonly started_by: string;
  readonly staff_session_id: string;
  readonly expires_at: Date;
}

/**
 * Says, on every request, whether an impersonation still stands (ADM-025):
 * not ended, not past its time, its case not resolved, and its consent not
 * withdrawn. Identity checks the two people.
 */
@Injectable()
export class SupportImpersonationGrounds implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly grounds: ImpersonationGrounds,
  ) {}

  onModuleInit(): void {
    this.grounds.register((impersonationId, now) => this.resolve(impersonationId, now));
  }

  async resolve(impersonationId: string, now: Date): Promise<ImpersonationGround | null> {
    const rows = await this.dataSource.query<GroundRow[]>(
      `SELECT i.user_id, i.started_by, i.staff_session_id, i.expires_at
         FROM support_impersonations i
         JOIN support_cases c ON c.id = i.case_id AND c.requester_id = i.user_id
         JOIN support_impersonation_consents k ON k.id = i.consent_id AND k.case_id = i.case_id
        WHERE i.id = $1
          AND i.ended_at IS NULL
          AND i.expires_at > $2
          AND c.state <> $3
          AND k.withdrawn_at IS NULL`,
      [impersonationId, now, SupportCaseState.Resolved],
    );
    const row = rows[0];
    return row
      ? {
          userId: row.user_id,
          startedBy: row.started_by,
          staffSessionId: row.staff_session_id,
          expiresAt: row.expires_at,
        }
      : null;
  }
}
