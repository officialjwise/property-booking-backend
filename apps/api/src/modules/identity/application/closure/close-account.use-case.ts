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
import { OutboxService } from '@/modules/outbox/public';
import {
  isAccountConsentPurpose,
  isRetiredConsentPurpose,
  isWithdrawable,
} from '../../domain/account';
import { UserCredentialEntity } from '../../infrastructure/entities/user-credential.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { UserPhotoEntity } from '../../infrastructure/entities/user-photo.entity';
import { ProfileImageFiles } from '../../infrastructure/profile-image-files';
import { ConsentLedger } from '../consent/consent-ledger';
import { latestDecisions } from '../consent/consent-state';
import { retireFactors } from '../mfa/factors';
import { IdentityEvent, USER_AGGREGATE } from '../notifications/identity-events';
import { RecoveryCodesService } from '../mfa/recovery-codes.service';
import { SessionRevoker } from '../sessions/session-revoker';
import { lockOwnActiveAccount } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';
import { AccountStatusHooks } from '../administration/account-status-hooks';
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
 * The person is told, at the address the closure erases: the notice is
 * queued in the same transaction, carrying the address, and the outbox row is
 * deleted once the email is sent. Closure needs only a session and a fresh
 * step-up, so without the notice a stolen session could close an account and
 * free its address with nobody the wiser.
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
    private readonly outbox: OutboxService,
    private readonly photos: ProfileImageFiles,
    private readonly statusHooks: AccountStatusHooks,
  ) {}

  async execute(subject: UserSubject, origin: RequestOrigin): Promise<void> {
    this.authorization.ensure(subject, Action.AccountClose, { type: 'user', id: subject.userId });

    const photoKey = await this.dataSource.transaction(async (manager) => {
      const account = await lockOwnActiveAccount(manager, subject.userId);
      const blockers = await this.blockers.blockersFor(manager, subject.userId);
      if (blockers.length > 0) {
        throw new AppError(ErrorCode.ACCOUNT_CLOSURE_BLOCKED, describeBlockers(blockers), {
          unmetConditions: blockers,
        });
      }

      const withdrawn = await this.withdrawConsent(manager, subject.userId);
      const sessionsEnded = await this.endAccess(manager, subject.userId);
      await this.queueNotice(manager, account);
      const photo = await this.erasePhoto(manager, subject.userId);
      await this.anonymise(manager, subject.userId);
      // What must stop with the account stops in this commit: live tracking.
      await this.statusHooks.changed(manager, {
        userId: subject.userId,
        from: account.status,
        to: UserStatus.Closed,
      });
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
      return photo;
    });
    // The row went with the closure; the file follows once it has committed.
    if (photoKey) {
      await this.photos.remove(photoKey);
    }
  }

  /** The profile photo is personal data: it goes with the account. */
  private async erasePhoto(manager: EntityManager, userId: string): Promise<string | null> {
    const photos = manager.getRepository(UserPhotoEntity);
    const photo = await photos.findOne({ where: { userId } });
    if (!photo) {
      return null;
    }
    await photos.delete({ userId });
    return photo.storageKey;
  }

  /**
   * Whatever rests on consent and is still granted ends, as a new record
   * (ACC-034). That includes a grant of a retired purpose made before it was
   * retired: nobody can grant one now, but one left standing still ends here.
   */
  private async withdrawConsent(manager: EntityManager, userId: string): Promise<string[]> {
    const withdrawn: string[] = [];
    for (const [purpose, latest] of await latestDecisions(manager, userId)) {
      if (
        (isAccountConsentPurpose(purpose) || isRetiredConsentPurpose(purpose)) &&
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

  /**
   * Read under the account lock, before it is erased. Every active account has
   * an address; one without would be a broken row, and closing it should not
   * fail for want of a notice nobody could receive.
   */
  private async queueNotice(manager: EntityManager, account: UserEntity): Promise<void> {
    if (!account.email) {
      return;
    }
    await this.outbox.publish(
      {
        aggregateType: USER_AGGREGATE,
        aggregateId: account.id,
        eventType: IdentityEvent.AccountClosed,
        payload: { email: account.email },
        eraseOnDelivery: true,
      },
      manager,
    );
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
