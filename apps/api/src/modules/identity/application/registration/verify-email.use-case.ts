import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  ErrorCode,
  UserStatus,
  type ApiErrorDetail,
  type EmailVerificationRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OneTimeTokenPurpose } from '../../domain/tokens';
import { UserCredentialEntity } from '../../infrastructure/entities/user-credential.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { ConsentLedger, type ConsentEntry } from '../consent/consent-ledger';
import { PasswordPolicyService } from '../credentials/password-policy.service';
import { lockAccountForChange } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';

export interface VerifyEmailCommand extends EmailVerificationRequest {
  readonly origin: RequestOrigin;
}

function invalidLink(): AppError {
  return new AppError(ErrorCode.VERIFICATION_TOKEN_INVALID);
}

/**
 * Completes registration from the emailed link. ACC-004 to ACC-006, ACC-011,
 * ACC-032.
 *
 * Proving control of the inbox is what entitles a person to set the password,
 * the profile and the consents, so all three are set here and nowhere
 * earlier. The token is spent in the same transaction that activates the
 * account; a policy failure is reported before the token is touched, so a
 * weak password does not cost the person their link.
 *
 * The account row is locked before the token row, the same order registration
 * takes them in, so the two can never deadlock against each other.
 */
@Injectable()
export class VerifyEmailUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly tokens: OneTimeTokenService,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly consents: ConsentLedger,
    private readonly audit: AuditService,
  ) {}

  async execute(command: VerifyEmailCommand): Promise<void> {
    this.assertCurrentNotices(command);

    const token = await this.tokens.findLive(
      this.dataSource.manager,
      command.token,
      OneTimeTokenPurpose.EmailVerification,
    );
    if (!token) {
      throw invalidLink();
    }
    const pending = await this.dataSource.getRepository(UserEntity).findOneBy({ id: token.userId });
    if (!pending || pending.status !== UserStatus.PendingVerification) {
      throw invalidLink();
    }

    const passwordHash = await this.passwordPolicy.acceptNewPassword(command.password, {
      email: pending.email,
    });

    await this.dataSource.transaction(async (manager) => {
      // Re-read under the lock: a concurrent completion may have won.
      const user = await lockAccountForChange(manager, pending.id);
      if (user?.status !== UserStatus.PendingVerification) {
        throw invalidLink();
      }
      if (!(await this.tokens.consume(manager, token.id))) {
        throw invalidLink();
      }

      const now = this.clock.now();
      await manager.getRepository(UserEntity).update(
        { id: user.id },
        {
          status: UserStatus.Active,
          emailVerifiedAt: now,
          displayName: command.displayName.trim(),
          phone: command.phone ?? null,
          acceptedTermsVersion: command.acceptedTermsVersion,
          acceptedTermsAt: now,
          acceptedPrivacyVersion: command.acceptedPrivacyVersion,
          acceptedPrivacyAt: now,
          updatedAt: now,
        },
      );
      await manager.getRepository(UserCredentialEntity).insert({
        userId: user.id,
        passwordHash,
        passwordChangedAt: now,
        createdAt: now,
        updatedAt: now,
      });

      for (const entry of this.consentsGiven(user.id, command)) {
        await this.consents.append(manager, entry);
      }

      await this.audit.record(
        {
          action: AuditAction.AuthRegistrationCompleted,
          actorType: 'user',
          actorId: user.id,
          targetType: 'user',
          targetId: user.id,
          sourceIp: command.origin.sourceAddress,
        },
        manager,
      );
    });
  }

  /**
   * An acceptance must name the version in force, so a client showing stale
   * terms cannot record acceptance of text the person never saw.
   */
  private assertCurrentNotices(command: VerifyEmailCommand): void {
    const details: ApiErrorDetail[] = [];
    if (command.acceptedTermsVersion !== this.config.legal.termsOfServiceVersion) {
      details.push({
        field: 'acceptedTermsVersion',
        rule: 'notice_version_current',
        message: 'Accept the terms of service currently in force. See GET /legal-notices.',
      });
    }
    if (command.acceptedPrivacyVersion !== this.config.legal.privacyNoticeVersion) {
      details.push({
        field: 'acceptedPrivacyVersion',
        rule: 'notice_version_current',
        message: 'Acknowledge the privacy notice currently in force. See GET /legal-notices.',
      });
    }
    if (details.length > 0) {
      throw validationFailed(details);
    }
  }

  /** Terms and privacy always; marketing only on an explicit opt-in. ACC-033. */
  private consentsGiven(userId: string, command: VerifyEmailCommand): ConsentEntry[] {
    const base = {
      userId,
      decision: ConsentDecision.Granted,
      captureMechanism: ConsentCaptureMechanism.RegistrationForm,
    };
    const entries: ConsentEntry[] = [
      {
        ...base,
        purpose: ConsentPurpose.TermsOfService,
        noticeVersion: command.acceptedTermsVersion,
      },
      {
        ...base,
        purpose: ConsentPurpose.PrivacyNotice,
        noticeVersion: command.acceptedPrivacyVersion,
      },
    ];
    const marketingVersion = this.config.legal.marketingNoticeVersion;
    if (command.marketingEmailConsent === true) {
      entries.push({
        ...base,
        purpose: ConsentPurpose.MarketingEmail,
        noticeVersion: marketingVersion,
      });
    }
    if (command.marketingSmsConsent === true) {
      entries.push({
        ...base,
        purpose: ConsentPurpose.MarketingSms,
        noticeVersion: marketingVersion,
      });
    }
    return entries;
  }
}
