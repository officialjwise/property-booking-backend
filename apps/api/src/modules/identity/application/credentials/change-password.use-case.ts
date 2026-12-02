import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  UserStatus,
  type PasswordChangeRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { PASSWORD_HASHER, type PasswordHasher } from '../../domain/ports';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { lockAccountForChange } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { CredentialReplacer } from './credential-replacer';
import { PasswordPolicyService } from './password-policy.service';
import { Reauthenticator } from './reauthenticator';

/**
 * `PUT /me/password`. ACC-017, ACC-029.
 *
 * Needs a recent step-up and the current password (OWASP ASVS 2.1.6). Every
 * other session ends; this one carries on. The new password is checked
 * against the policy before the current one is, so a policy failure costs no
 * throttled attempt.
 */
@Injectable()
export class ChangePasswordUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly reauthenticator: Reauthenticator,
    private readonly passwordPolicy: PasswordPolicyService,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    private readonly replacer: CredentialReplacer,
  ) {}

  async execute(
    subject: UserSubject,
    request: PasswordChangeRequest,
    origin: RequestOrigin,
  ): Promise<void> {
    this.authorization.ensure(subject, Action.CredentialChange, {
      type: 'user',
      id: subject.userId,
    });

    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: subject.userId });
    this.passwordPolicy.assertAcceptable(
      request.newPassword,
      { email: user?.email },
      'newPassword',
    );
    await this.reauthenticator.confirmPassword(
      subject.userId,
      request.currentPassword,
      origin,
      AuditAction.AuthStepUpFailed,
    );
    const passwordHash = await this.hasher.hash(request.newPassword);

    await this.dataSource.transaction(async (manager) => {
      const locked = await lockAccountForChange(manager, subject.userId);
      if (locked?.status !== UserStatus.Active) {
        throw new AppError(ErrorCode.UNAUTHENTICATED);
      }
      await this.replacer.replace(manager, {
        userId: subject.userId,
        passwordHash,
        cause: 'change',
        keepSessionId: subject.sessionId,
      });
    });
  }
}
