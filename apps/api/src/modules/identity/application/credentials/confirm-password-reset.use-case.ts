import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode, UserStatus } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { OneTimeTokenPurpose } from '../../domain/tokens';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { lockAccountForChange } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import { CredentialReplacer } from './credential-replacer';
import { PasswordPolicyService } from './password-policy.service';

export interface ConfirmPasswordResetCommand {
  readonly token: string;
  readonly newPassword: string;
}

function invalidLink(): AppError {
  return new AppError(ErrorCode.VERIFICATION_TOKEN_INVALID);
}

/**
 * Sets a new password from an emailed reset link. ACC-016, ACC-017, ACC-031.
 *
 * Every session on the account ends, every other outstanding link and sign-in
 * challenge dies, and the person is told by email. A sign-in lock is not
 * lifted: someone who can read the inbox has not thereby earned more guesses
 * at the password, and the lock runs its course.
 *
 * The policy is checked before the link is spent, so a weak password does not
 * cost the person their link. The account row is locked before the token row.
 */
@Injectable()
export class ConfirmPasswordResetUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: OneTimeTokenService,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly replacer: CredentialReplacer,
  ) {}

  async execute(command: ConfirmPasswordResetCommand): Promise<void> {
    const token = await this.tokens.findLive(
      this.dataSource.manager,
      command.token,
      OneTimeTokenPurpose.PasswordReset,
    );
    if (!token) {
      throw invalidLink();
    }
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: token.userId });
    if (user?.status !== UserStatus.Active) {
      throw invalidLink();
    }

    const passwordHash = await this.passwordPolicy.acceptNewPassword(
      command.newPassword,
      { email: user.email },
      'newPassword',
    );

    await this.dataSource.transaction(async (manager) => {
      const locked = await lockAccountForChange(manager, user.id);
      if (locked?.status !== UserStatus.Active) {
        throw invalidLink();
      }
      if (!(await this.tokens.consume(manager, token.id))) {
        throw invalidLink();
      }
      await this.replacer.replace(manager, { userId: user.id, passwordHash, cause: 'reset' });
    });
  }
}
