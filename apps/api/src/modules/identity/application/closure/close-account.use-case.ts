import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ConsentCaptureMechanism,
  ConsentDecision,
  ErrorCode,
  SessionRevocationReason,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { isAccountConsentPurpose, isWithdrawable } from '../../domain/account';
import { UserCredentialEntity } from '../../infrastructure/entities/user-credential.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { ConsentLedger } from '../consent/consent-ledger';
import { latestDecisions } from '../consent/consent-state';
import { retireFactors } from '../mfa/factors';
import { RecoveryCodesService } from '../mfa/recovery-codes.service';
import { SessionRevoker } from '../sessions/session-revoker';
import { lockOwnActiveAccount } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';
import { AccountClosureBlockerRegistry, describeBlockers } from './closure-blockers';

/**
 * `DELETE /me`. ACC-036, ACC-037.
 *
 * Refused, with every reason, while anything stands in the way. Otherwise,
 * in one transaction: marketing consent is withdrawn as new records; every
 * session, emailed link, sign-in challenge, credential, second factor and
 * recovery code ends; the sessions lose their device and address; and the
 * account keeps its id and status but loses every personal detail. The
 * address is then free to register again, as a new account.
 *
 * What is kept, and why, is stated in docs/architecture/identity-and-access.md.
 */
@Injectable()
export class CloseAccountUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly blockers: AccountClosureBlockerRegistry,
    private readonly ledger: ConsentLedger,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly tokens: OneTimeTokenService,
    private readonly revoker: SessionRevoker,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, origin: RequestOrigin): Promise<void> {
    this.authorization.ensure(subject, Action.AccountClose, { type: 'user', id: subject.userId });

    await this.dataSource.transaction(async (manager) => {
      await lockOwnActiveAccount(manager, subject.userId);
      const blockers = await this.blockers.blockersFor(manager, subject.userId);
      if (blockers.length > 0) {
        throw new AppError(ErrorCode.ACCOUNT_CLOSURE_BLOCKED, describeBlockers(blockers), {
          unmetConditions: blockers,
        });
      }

      const withdrawn = await this.withdrawConsent(manager, subject.userId);
      const sessionsEnded = await this.endAccess(manager, subject.userId);
      await this.anonymise(manager, subject.userId);
      await this.audit.record(
        {
          action: AuditAction.UserClosed,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'user',
          targetId: subject.userId,
          sourceIp: origin.sourceAddress,
          metadata: { sessionsEnded, consentWithdrawn: withdrawn },
        },
        manager,
      );
    });
  }

  /** Whatever rests on consent and is still granted ends, as a new record (ACC-034). */
  private async withdrawConsent(manager: EntityManager, userId: string): Promise<string[]> {
    const withdrawn: string[] = [];
    for (const [purpose, latest] of await latestDecisions(manager, userId)) {
      if (
        isAccountConsentPurpose(purpose) &&
        isWithdrawable(purpose) &&
        latest.decision === ConsentDecision.Granted
      ) {
        await this.ledger.append(manager, {
          userId,
          purpose,
          decision: ConsentDecision.Withdrawn,
          noticeVersion: latest.noticeVersion,
          captureMechanism: ConsentCaptureMechanism.AccountSettings,
        });
        withdrawn.push(purpose);
      }
    }
    return withdrawn;
  }

  /** Nothing that could sign in, or prove it is the person, survives. */
  private async endAccess(manager: EntityManager, userId: string): Promise<number> {
    const now = this.clock.now();
    await this.tokens.invalidateLive(manager, userId);
    const sessionsEnded = await this.revoker.revokeAll(
      manager,
      userId,
      SessionRevocationReason.AccountClosed,
    );
    await manager.query(
      `UPDATE sessions SET user_agent = NULL, source_address = NULL WHERE user_id = $1`,
      [userId],
    );
    await retireFactors(manager, userId, 'pending', now);
    await retireFactors(manager, userId, 'active', now);
    await this.recoveryCodes.discardAll(manager, userId);
    await manager.getRepository(UserCredentialEntity).delete({ userId });
    return sessionsEnded;
  }

  /** The database refuses a closed account that still holds any of these (ACC-036). */
  private async anonymise(manager: EntityManager, userId: string): Promise<void> {
    const now = this.clock.now();
    await manager.getRepository(UserEntity).update(
      { id: userId },
      {
        status: UserStatus.Closed,
        closedAt: now,
        email: null,
        emailNormalized: null,
        phone: null,
        displayName: null,
        suspendedAt: null,
        updatedAt: now,
      },
    );
  }
}
