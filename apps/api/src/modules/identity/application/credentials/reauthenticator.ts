import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode, type AuditAction } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { LoginAttemptOutcome } from '../../infrastructure/entities/login-attempt.entity';
import type { RequestOrigin } from '../shared/request-origin';
import { AttemptThrottle } from './attempt-throttle';
import { CredentialVerifier } from './credential-verifier';

/**
 * Proves that the person behind a signed-in session is present, by asking for
 * their password again.
 *
 * Throttled and counted exactly like a sign-in, against the same identifier:
 * otherwise a stolen session would be an unthrottled oracle for guessing the
 * password. The attempt is settled here, either way, so no caller can leave
 * one hanging by failing later.
 */
@Injectable()
export class Reauthenticator {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly throttle: AttemptThrottle,
    private readonly credentials: CredentialVerifier,
  ) {}

  /** Throws `INVALID_CREDENTIALS` (counted and audited) unless `password` is the person's. */
  async confirmPassword(
    userId: string,
    password: string,
    origin: RequestOrigin,
    failureAudit: AuditAction,
  ): Promise<void> {
    const rows = await this.dataSource.query<
      Array<{ email_normalized: string | null; password_hash: string | null }>
    >(
      `SELECT u.email_normalized, c.password_hash
         FROM users u
         LEFT JOIN user_credentials c ON c.user_id = u.id
        WHERE u.id = $1`,
      [userId],
    );
    const account = rows[0];
    if (!account?.email_normalized) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }

    const attempt = await this.throttle.begin(
      this.throttle.keyFor(account.email_normalized, origin.sourceAddress, userId),
    );
    if (!(await this.credentials.verify(account.password_hash, password))) {
      await this.throttle.recordFailure(attempt, LoginAttemptOutcome.StepUpFailed, {
        action: failureAudit,
        actorType: 'user',
        actorId: userId,
        targetType: 'user',
        targetId: userId,
        sourceIp: origin.sourceAddress,
      });
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
    await this.throttle.settle(this.dataSource.manager, attempt, LoginAttemptOutcome.Succeeded);
  }
}
