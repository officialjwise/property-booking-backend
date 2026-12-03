import { Inject, Injectable } from '@nestjs/common';
import {
  AuditAction,
  SessionRevocationReason,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { SecurityNotice } from '../notifications/identity-events';
import { SessionRevoker } from '../sessions/session-revoker';
import { lockAccountForChange } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';
import { platformRolesOf } from '../shared/current-standing';
import { AccountStatusHooks } from './account-status-hooks';
import { StaffActions } from './staff-actions';

export type AccountStatusTransition = 'suspend' | 'reinstate';

export interface AccountStatusChange {
  readonly userId: string;
  readonly status: UserStatus;
  readonly changedAt: Date;
}

/**
 * Each transition staff can make, in one table. The source status is stated
 * rather than derived from the lifecycle: the lifecycle also allows pending
 * to active, which is verification, and must never be reachable as a
 * reinstatement.
 */
const TRANSITIONS = {
  suspend: {
    action: Action.UserSuspend,
    from: UserStatus.Active,
    to: UserStatus.Suspended,
    audit: AuditAction.UserSuspended,
    notice: SecurityNotice.AccountSuspended,
    endsAccess: true,
    refusal: 'Only an active account can be suspended.',
  },
  reinstate: {
    action: Action.UserReinstate,
    from: UserStatus.Suspended,
    to: UserStatus.Active,
    audit: AuditAction.UserReinstated,
    notice: SecurityNotice.AccountReinstated,
    endsAccess: false,
    refusal: 'Only a suspended account can be reinstated.',
  },
} as const;

/**
 * Suspends and reinstates accounts. ACC-009, ACC-038.
 *
 * A suspension ends every session and voids every outstanding emailed link
 * and sign-in challenge, so it takes effect on the person's very next
 * request. Signing in is refused from then on, with `ACCOUNT_SUSPENDED` shown
 * only to someone who knows the password.
 */
@Injectable()
export class AccountStatusChanger {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
    private readonly revoker: SessionRevoker,
    private readonly tokens: OneTimeTokenService,
    private readonly hooks: AccountStatusHooks,
  ) {}

  apply(
    subject: UserSubject,
    userId: string,
    transition: AccountStatusTransition,
    reason: string,
    origin: RequestOrigin,
  ): Promise<AccountStatusChange> {
    const rule = TRANSITIONS[transition];
    return this.staff.run(subject, async (manager, actor) => {
      // Authorized before the account is looked up, so the answer to someone
      // without the standing never depends on whether the account exists.
      this.authorization.ensure(actor, rule.action, {
        type: 'managed_account',
        id: userId,
        platformRoles: await platformRolesOf(manager, userId),
      });
      const user = await lockAccountForChange(manager, userId);
      if (!user) {
        throw notFound('Account');
      }
      if (user.status !== rule.from) {
        throw conflict(rule.refusal);
      }

      const now = this.clock.now();
      await manager.getRepository(UserEntity).update(
        { id: userId },
        {
          status: rule.to,
          suspendedAt: rule.to === UserStatus.Suspended ? now : null,
          updatedAt: now,
        },
      );
      await this.hooks.changed(manager, { userId, from: rule.from, to: rule.to });
      const sessionsEnded = rule.endsAccess ? await this.endAccess(manager, userId) : 0;
      await this.staff.record(manager, {
        actor,
        action: rule.audit,
        targetUserId: userId,
        notice: rule.notice,
        origin,
        metadata: { reason, sessionsEnded },
      });
      return { userId, status: rule.to, changedAt: now };
    });
  }

  private async endAccess(manager: EntityManager, userId: string): Promise<number> {
    await this.tokens.invalidateLive(manager, userId);
    return this.revoker.revokeAll(manager, userId, SessionRevocationReason.AccountSuspended);
  }
}
