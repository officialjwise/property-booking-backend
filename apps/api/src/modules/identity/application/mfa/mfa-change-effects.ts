import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, SessionRevocationReason } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import { IdentityEvent, SecurityNotice, USER_AGGREGATE } from '../notifications/identity-events';
import { SessionRevoker } from '../sessions/session-revoker';
import type { RequestOrigin } from '../shared/request-origin';

export const MfaChange = {
  EnrolmentStarted: 'enrolment_started',
  EnrolmentCancelled: 'enrolment_cancelled',
  FactorActivated: 'factor_activated',
  FactorRemoved: 'factor_removed',
  RecoveryCodesRegenerated: 'recovery_codes_regenerated',
  RecoveryCodeUsed: 'recovery_code_used',
  /** An accepted code presented again: OWASP ASVS 2.8.5 asks that it be logged and the person told. */
  CodeReplayed: 'code_replayed',
} as const;
export type MfaChange = (typeof MfaChange)[keyof typeof MfaChange];

interface Effects {
  readonly audit: AuditAction;
  /** What the person is told by email, if anything. */
  readonly notice: SecurityNotice | null;
  /** A factor that took or lost effect ends every other session. */
  readonly endsOtherSessions: boolean;
}

/**
 * What follows each kind of change, in one table, so that every change to a
 * person's second factors has the same consequences wherever it is made.
 *
 * A factor taking effect or being removed ends the person's other sessions
 * (OWASP ASVS 5.0, 7.4.3): a session opened before two-step verification was
 * turned on, possibly by whoever made it necessary, must not survive it.
 * Starting or abandoning an enrolment changes nothing that protects the
 * account, so it is only audited.
 */
const EFFECTS: Readonly<Record<MfaChange, Effects>> = {
  enrolment_started: {
    audit: AuditAction.AuthMfaEnrolmentStarted,
    notice: null,
    endsOtherSessions: false,
  },
  enrolment_cancelled: {
    audit: AuditAction.AuthMfaRemoved,
    notice: null,
    endsOtherSessions: false,
  },
  factor_activated: {
    audit: AuditAction.AuthMfaEnrolled,
    notice: SecurityNotice.AuthenticatorAdded,
    endsOtherSessions: true,
  },
  factor_removed: {
    audit: AuditAction.AuthMfaRemoved,
    notice: SecurityNotice.AuthenticatorRemoved,
    endsOtherSessions: true,
  },
  recovery_codes_regenerated: {
    audit: AuditAction.AuthMfaRecoveryCodesRegenerated,
    notice: SecurityNotice.RecoveryCodesRegenerated,
    endsOtherSessions: false,
  },
  recovery_code_used: {
    audit: AuditAction.AuthMfaRecoveryCodeUsed,
    notice: SecurityNotice.RecoveryCodeUsed,
    endsOtherSessions: false,
  },
  code_replayed: {
    audit: AuditAction.AuthMfaCodeReplayed,
    notice: SecurityNotice.CodeReplayed,
    endsOtherSessions: false,
  },
};

export interface MfaChangeInput {
  readonly change: MfaChange;
  readonly userId: string;
  /** The session the change was made from, which carries on. Null while signing in. */
  readonly sessionId: string | null;
  readonly target: { readonly type: 'mfa_factor' | 'user' | 'session'; readonly id: string };
  readonly origin: RequestOrigin;
  readonly metadata?: Record<string, unknown>;
}

/** Applies a change's consequences in the caller's transaction. PLT-002. */
@Injectable()
export class MfaChangeEffects {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly revoker: SessionRevoker,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** For a change recorded on its own, after a refusal that must not be rolled back. */
  applyAlone(input: MfaChangeInput): Promise<void> {
    return this.dataSource.transaction((manager) => this.apply(manager, input));
  }

  async apply(manager: EntityManager, input: MfaChangeInput): Promise<void> {
    const effects = EFFECTS[input.change];
    const sessionsEnded = effects.endsOtherSessions
      ? await this.revoker.revokeAll(manager, input.userId, SessionRevocationReason.MfaChanged, {
          except: input.sessionId ?? undefined,
        })
      : null;

    await this.audit.record(
      {
        action: effects.audit,
        actorType: 'user',
        actorId: input.userId,
        targetType: input.target.type,
        targetId: input.target.id,
        sourceIp: input.origin.sourceAddress,
        metadata: {
          change: input.change,
          ...input.metadata,
          ...(sessionsEnded === null ? {} : { sessionsEnded }),
        },
      },
      manager,
    );
    if (effects.notice) {
      await this.outbox.publish(
        {
          aggregateType: USER_AGGREGATE,
          aggregateId: input.userId,
          eventType: IdentityEvent.SecurityNoticeRaised,
          payload: { notice: effects.notice },
        },
        manager,
      );
    }
  }
}
