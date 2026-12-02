import { Inject, Injectable } from '@nestjs/common';
import { AuditAction, SessionRevocationReason } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import { UserCredentialEntity } from '../../infrastructure/entities/user-credential.entity';
import { IdentityEvent, SecurityNotice, USER_AGGREGATE } from '../notifications/identity-events';
import { SessionRevoker } from '../sessions/session-revoker';
import { OneTimeTokenService } from '../shared/one-time-token.service';

export type CredentialChangeCause = 'reset' | 'change';

const BY_CAUSE = {
  reset: {
    revocation: SessionRevocationReason.PasswordReset,
    audit: AuditAction.AuthPasswordResetCompleted,
    notice: SecurityNotice.PasswordReset,
  },
  change: {
    revocation: SessionRevocationReason.PasswordChanged,
    audit: AuditAction.AuthPasswordChanged,
    notice: SecurityNotice.PasswordChanged,
  },
} as const;

/**
 * Replaces a password and closes every door the old one opened. ACC-017.
 *
 * Other sessions end, every outstanding link and sign-in challenge dies, the
 * change is audited, and the person is told by email. A sign-in lock is left
 * exactly as it was (ACC-016): it is computed from failed attempts, which
 * this does not touch. Call it under the account's change lock.
 */
@Injectable()
export class CredentialReplacer {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly tokens: OneTimeTokenService,
    private readonly revoker: SessionRevoker,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /** Returns how many sessions were ended. */
  async replace(
    manager: EntityManager,
    input: {
      readonly userId: string;
      readonly passwordHash: string;
      readonly cause: CredentialChangeCause;
      /** The session making the change, which carries on. */
      readonly keepSessionId?: string;
    },
  ): Promise<number> {
    const now = this.clock.now();
    const effects = BY_CAUSE[input.cause];

    const updated = await manager
      .getRepository(UserCredentialEntity)
      .update(
        { userId: input.userId },
        { passwordHash: input.passwordHash, passwordChangedAt: now, updatedAt: now },
      );
    if (updated.affected !== 1) {
      throw new Error('An active account has no credential to replace');
    }

    await this.tokens.invalidateLive(manager, input.userId);
    const sessionsEnded = await this.revoker.revokeAll(manager, input.userId, effects.revocation, {
      except: input.keepSessionId,
    });

    await this.audit.record(
      {
        action: effects.audit,
        actorType: 'user',
        actorId: input.userId,
        targetType: 'user',
        targetId: input.userId,
        metadata: { sessionsEnded },
      },
      manager,
    );
    await this.outbox.publish(
      {
        aggregateType: USER_AGGREGATE,
        aggregateId: input.userId,
        eventType: IdentityEvent.SecurityNoticeRaised,
        payload: { notice: effects.notice },
      },
      manager,
    );
    return sessionsEnded;
  }
}
