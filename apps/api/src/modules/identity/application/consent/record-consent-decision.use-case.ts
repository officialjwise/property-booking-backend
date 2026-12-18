import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  type ConsentDecisionRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { isAccountConsentPurpose, isWithdrawable } from '../../domain/account';
import type { ConsentRecordEntity } from '../../infrastructure/entities/consent-record.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { lockOwnActiveAccount } from '../shared/account-locks';
import { ConsentLedger } from './consent-ledger';
import { currentNoticeVersion } from './notice-versions';

/**
 * `POST /me/consent-records`. ACC-032 to ACC-034.
 *
 * Appends a decision; nothing is ever edited. Withdrawing marketing is a new
 * record beside the grant, and leaves the service relationship untouched.
 * Accepting a newer version of the terms or the privacy notice also moves the
 * account's accepted version on. Decisions on one account are made one at a
 * time, under its lock, so the latest is unambiguous.
 */
@Injectable()
export class RecordConsentDecisionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly ledger: ConsentLedger,
  ) {}

  async execute(
    subject: UserSubject,
    request: ConsentDecisionRequest,
  ): Promise<ConsentRecordEntity> {
    this.authorization.ensure(subject, Action.ConsentRecord, { type: 'user', id: subject.userId });

    const { purpose, decision, noticeVersion } = request;
    if (!isAccountConsentPurpose(purpose)) {
      // Marketing by SMS never reaches here: CR-002 retired it, and the request
      // DTO, then the database, refuse it.
      throw refused('purpose', 'Location sharing is agreed for each viewing, not on the account.');
    }
    if (decision === ConsentDecision.Withdrawn && !isWithdrawable(purpose)) {
      throw refused(
        'decision',
        'The terms and the privacy notice end only with the account. Close the account instead.',
      );
    }
    if (noticeVersion !== currentNoticeVersion(this.config.legal, purpose)) {
      throw refused(
        'noticeVersion',
        'noticeVersion must be the version in force: see GET /legal-notices.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      await lockOwnActiveAccount(manager, subject.userId);
      const record = await this.ledger.append(manager, {
        userId: subject.userId,
        purpose,
        decision,
        noticeVersion,
        captureMechanism: ConsentCaptureMechanism.AccountSettings,
      });
      if (decision === ConsentDecision.Granted) {
        const now = this.clock.now();
        if (purpose === ConsentPurpose.TermsOfService) {
          await manager
            .getRepository(UserEntity)
            .update(
              { id: subject.userId },
              { acceptedTermsVersion: noticeVersion, acceptedTermsAt: now, updatedAt: now },
            );
        } else if (purpose === ConsentPurpose.PrivacyNotice) {
          await manager
            .getRepository(UserEntity)
            .update(
              { id: subject.userId },
              { acceptedPrivacyVersion: noticeVersion, acceptedPrivacyAt: now, updatedAt: now },
            );
        }
      }
      return record;
    });
  }
}

function refused(field: string, message: string) {
  return validationFailed([{ field, rule: 'consentDecision', message }]);
}
