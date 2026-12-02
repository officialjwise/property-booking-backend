import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  AuthenticationMethod,
  ErrorCode,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { requireExactlyOne } from '@/common/validation/exactly-one';
import { LoginAttemptOutcome } from '../../infrastructure/entities/login-attempt.entity';
import { MfaChange, MfaChangeEffects } from '../mfa/mfa-change-effects';
import { SecondFactorVerifier, type SecondFactorProof } from '../mfa/second-factor-verifier';
import type { RequestOrigin } from '../shared/request-origin';
import { AttemptThrottle } from './attempt-throttle';
import { CredentialVerifier } from './credential-verifier';

/** Whatever a person may offer to show it is them. */
export interface PresenceProof extends SecondFactorProof {
  readonly password?: string;
}

interface Account {
  readonly userId: string;
  readonly emailNormalized: string;
  readonly passwordHash: string | null;
  readonly isEnrolled: boolean;
}

type ProofKind = 'password' | 'second_factor';

/** What a check found: the method that proved it, or a refusal, noting a replayed code. */
interface CheckResult {
  readonly method: AuthenticationMethod | null;
  readonly replayed: boolean;
}

interface Failure {
  readonly outcome: typeof LoginAttemptOutcome.StepUpFailed | typeof LoginAttemptOutcome.MfaFailed;
  readonly code: ErrorCode;
}

const FAILURE: Readonly<Record<ProofKind, Failure>> = {
  password: { outcome: LoginAttemptOutcome.StepUpFailed, code: ErrorCode.INVALID_CREDENTIALS },
  second_factor: { outcome: LoginAttemptOutcome.MfaFailed, code: ErrorCode.MFA_INVALID },
};

/**
 * Proves that the person behind a signed-in session is present. ACC-029.
 *
 * Throttled and counted exactly like a sign-in, against the same identifier:
 * otherwise a stolen session would be an unthrottled oracle for guessing the
 * password or the codes. The attempt is settled here, either way, so no
 * caller can leave one hanging by failing later.
 */
@Injectable()
export class Reauthenticator {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly throttle: AttemptThrottle,
    private readonly credentials: CredentialVerifier,
    private readonly secondFactors: SecondFactorVerifier,
    private readonly mfaEffects: MfaChangeEffects,
  ) {}

  /**
   * The password itself, whatever else the account has: changing a password
   * needs the current one (OWASP ASVS 2.1.6). Throws `INVALID_CREDENTIALS`.
   */
  async confirmPassword(userId: string, password: string, origin: RequestOrigin): Promise<void> {
    const account = await this.account(userId);
    await this.attempt(account, origin, 'password', () => this.checkPassword(account, password));
  }

  /**
   * The strongest proof the account has: its second factor when one is
   * active, otherwise its password. Asking someone with two-step verification
   * for only their password would make stepping up weaker than signing in.
   * Throws `MFA_INVALID` or `INVALID_CREDENTIALS`, and `VALIDATION_FAILED`,
   * uncounted, for a proof of the wrong kind.
   */
  async confirmPresence(
    userId: string,
    proof: PresenceProof,
    origin: RequestOrigin,
  ): Promise<AuthenticationMethod> {
    requireExactlyOne(proof, ['password', 'code', 'recoveryCode']);
    const account = await this.account(userId);
    if (account.isEnrolled) {
      if (proof.code === undefined && proof.recoveryCode === undefined) {
        throw wrongKind(
          'code',
          'This account uses two-step verification: send code or recoveryCode.',
        );
      }
      return this.attempt(account, origin, 'second_factor', async () => {
        const check = await this.secondFactors.verify(this.dataSource.manager, userId, proof);
        return check.verified
          ? { method: check.method, replayed: false }
          : { method: null, replayed: check.replayed };
      });
    }
    const { password } = proof;
    if (password === undefined) {
      throw wrongKind(
        'password',
        'This account does not use two-step verification: send password.',
      );
    }
    return this.attempt(account, origin, 'password', () => this.checkPassword(account, password));
  }

  private async account(userId: string): Promise<Account> {
    const rows = await this.dataSource.query<
      Array<{ email_normalized: string | null; password_hash: string | null; is_enrolled: boolean }>
    >(
      `SELECT u.email_normalized, c.password_hash,
              EXISTS (SELECT 1 FROM mfa_factors f
                       WHERE f.user_id = u.id AND f.status = 'active') AS is_enrolled
         FROM users u
         LEFT JOIN user_credentials c ON c.user_id = u.id
        WHERE u.id = $1`,
      [userId],
    );
    const row = rows[0];
    if (!row?.email_normalized) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    return {
      userId,
      emailNormalized: row.email_normalized,
      passwordHash: row.password_hash,
      isEnrolled: row.is_enrolled,
    };
  }

  private async checkPassword(account: Account, password: string): Promise<CheckResult> {
    return {
      method: (await this.credentials.verify(account.passwordHash, password))
        ? AuthenticationMethod.Password
        : null,
      replayed: false,
    };
  }

  private async attempt(
    account: Account,
    origin: RequestOrigin,
    kind: ProofKind,
    check: () => Promise<CheckResult>,
  ): Promise<AuthenticationMethod> {
    const attempt = await this.throttle.begin(
      this.throttle.keyFor(account.emailNormalized, origin.sourceAddress, account.userId),
    );
    const { method, replayed } = await check();
    if (method === null) {
      if (replayed) {
        await this.mfaEffects.applyAlone({
          change: MfaChange.CodeReplayed,
          userId: account.userId,
          sessionId: null,
          target: { type: 'user', id: account.userId },
          origin,
        });
      }
      const failure = FAILURE[kind];
      await this.throttle.recordFailure(attempt, failure.outcome, {
        action: AuditAction.AuthStepUpFailed,
        actorType: 'user',
        actorId: account.userId,
        targetType: 'user',
        targetId: account.userId,
        sourceIp: origin.sourceAddress,
        metadata: { proof: kind },
      });
      throw new AppError(failure.code);
    }
    await this.throttle.settle(this.dataSource.manager, attempt, LoginAttemptOutcome.Succeeded);
    return method;
  }
}

function wrongKind(field: 'code' | 'password', message: string): AppError {
  return validationFailed([{ field, rule: 'proofKind', message }]);
}
