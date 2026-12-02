import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AssuranceLevel,
  AuditAction,
  AuthenticationMethod,
  ErrorCode,
  UserStatus,
  asIsoDateTime,
  type AuthTokensResponse,
  type LoginResponse,
  type MfaChallengeResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { normaliseEmail } from '../../domain/email';
import { PASSWORD_HASHER, type PasswordHasher } from '../../domain/ports';
import { OneTimeTokenPurpose } from '../../domain/tokens';
import { LoginAttemptOutcome } from '../../infrastructure/entities/login-attempt.entity';
import { UserCredentialEntity } from '../../infrastructure/entities/user-credential.entity';
import { AttemptThrottle, type Attempt } from '../credentials/attempt-throttle';
import { CredentialVerifier } from '../credentials/credential-verifier';
import { SecondFactorVerifier } from '../mfa/second-factor-verifier';
import { lockAccountForSignIn } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';
import { SessionIssuer } from './session-issuer';

export interface SignInCommand {
  readonly email: string;
  readonly password: string;
  readonly origin: RequestOrigin;
}

interface Account {
  readonly id: string;
  readonly status: UserStatus;
  readonly passwordHash: string | null;
}

type Outcome =
  | { readonly kind: 'signed_in'; readonly tokens: AuthTokensResponse }
  | { readonly kind: 'challenged'; readonly challenge: MfaChallengeResponse }
  | { readonly kind: 'credential_changed' }
  | { readonly kind: 'suspended' };

/** What a sign-in challenge accepts, in the order a client should offer them. */
const SECOND_FACTOR_METHODS = [AuthenticationMethod.Totp, AuthenticationMethod.RecoveryCode];

/**
 * Password sign-in. ACC-012, ACC-014 to ACC-016, ACC-018.
 *
 * Uniform failure: an unknown address, a wrong password and an unverified
 * account take the same path to the same response. One throttle reservation,
 * one account lookup, one password verification of the same cost, one settled
 * attempt with its audit entry, `401 INVALID_CREDENTIALS`.
 *
 * Race-safe: the session is opened only under the account's row locks, after
 * re-reading its status and credential. A password reset, suspension or
 * closure that commits while the password is being verified wins, rather
 * than being followed by a fresh session for the old password.
 *
 * Two-step: when the account has an active second factor, a correct password
 * opens no session. It earns a five-minute challenge, answered at
 * `POST /auth/mfa-verifications` (ACC-030). The attempt is settled as
 * `mfa_challenged`, which does not reset the identifier's failure count:
 * knowing the password alone buys an attacker nothing against the lock.
 */
@Injectable()
export class SignInUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly throttle: AttemptThrottle,
    private readonly credentials: CredentialVerifier,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    private readonly sessions: SessionIssuer,
    private readonly secondFactors: SecondFactorVerifier,
    private readonly tokens: OneTimeTokenService,
    private readonly audit: AuditService,
  ) {}

  async execute(command: SignInCommand): Promise<LoginResponse> {
    const emailNormalized = normaliseEmail(command.email);
    // Before any password work, and before learning whether the account exists.
    const attempt = await this.throttle.begin(
      this.throttle.keyFor(emailNormalized, command.origin.sourceAddress),
    );

    const account = await this.findAccount(emailNormalized);
    const passwordMatches = await this.credentials.verify(
      account?.passwordHash ?? null,
      command.password,
    );

    if (!account || account.status === UserStatus.PendingVerification || !passwordMatches) {
      return this.refuse(attempt, account?.id ?? null, command.origin, 'invalid_credentials');
    }
    // Only someone who knows the password learns the account is suspended.
    if (account.status === UserStatus.Suspended) {
      return this.refuse(attempt, account.id, command.origin, 'suspended');
    }
    if (account.status !== UserStatus.Active || account.passwordHash === null) {
      return this.refuse(attempt, account.id, command.origin, 'invalid_credentials');
    }

    // ACC-012: the hashing parameters have moved on since this hash was made.
    // The password is in hand and verified, so it is re-hashed now. Hashing is
    // slow, so it happens before the transaction and its locks.
    const upgradedHash = this.hasher.needsRehash(account.passwordHash)
      ? await this.hasher.hash(command.password)
      : null;

    const outcome = await this.dataSource.transaction(async (manager): Promise<Outcome> => {
      const current = await lockAccountForSignIn(manager, account.id);
      if (current?.status === UserStatus.Suspended) {
        return { kind: 'suspended' };
      }
      if (current?.status !== UserStatus.Active || current.passwordHash !== account.passwordHash) {
        return { kind: 'credential_changed' };
      }

      if (upgradedHash) {
        await manager
          .getRepository(UserCredentialEntity)
          .update(
            { userId: account.id },
            { passwordHash: upgradedHash, updatedAt: this.clock.now() },
          );
      }
      if (await this.secondFactors.isEnrolled(manager, account.id)) {
        return {
          kind: 'challenged',
          challenge: await this.challenge(manager, attempt, account.id, command.origin),
        };
      }
      const tokens = await this.sessions.open(manager, {
        userId: account.id,
        methods: [AuthenticationMethod.Password],
        assuranceLevel: AssuranceLevel.SingleFactor,
        origin: command.origin,
      });
      await this.throttle.settle(manager, attempt, LoginAttemptOutcome.Succeeded, account.id);
      await this.audit.record(
        {
          action: AuditAction.AuthLoginSucceeded,
          actorType: 'user',
          actorId: account.id,
          targetType: 'session',
          targetId: tokens.sessionId,
          sourceIp: command.origin.sourceAddress,
          metadata: {
            assuranceLevel: tokens.assuranceLevel,
            method: AuthenticationMethod.Password,
          },
        },
        manager,
      );
      return { kind: 'signed_in', tokens };
    });

    switch (outcome.kind) {
      case 'signed_in':
        return outcome.tokens;
      case 'challenged':
        return outcome.challenge;
      case 'suspended':
        return this.refuse(attempt, account.id, command.origin, 'suspended');
      default:
        return this.refuse(attempt, account.id, command.origin, 'invalid_credentials');
    }
  }

  /**
   * Issues the challenge, superseding any earlier one for the account, so
   * only the newest sign-in can be completed.
   */
  private async challenge(
    manager: EntityManager,
    attempt: Attempt,
    userId: string,
    origin: RequestOrigin,
  ): Promise<MfaChallengeResponse> {
    const issued = await this.tokens.issue(manager, userId, OneTimeTokenPurpose.MfaChallenge);
    await this.throttle.settle(manager, attempt, LoginAttemptOutcome.MfaChallenged, userId);
    await this.audit.record(
      {
        action: AuditAction.AuthMfaChallengeIssued,
        actorType: 'user',
        actorId: userId,
        targetType: 'user',
        targetId: userId,
        sourceIp: origin.sourceAddress,
      },
      manager,
    );
    return {
      outcome: 'mfa_required',
      challengeToken: issued.token,
      challengeExpiresAt: asIsoDateTime(issued.expiresAt),
      methods: SECOND_FACTOR_METHODS,
    };
  }

  private async findAccount(emailNormalized: string): Promise<Account | null> {
    const rows = await this.dataSource.query<
      Array<{ id: string; status: UserStatus; password_hash: string | null }>
    >(
      `SELECT u.id, u.status, c.password_hash
         FROM users u
         LEFT JOIN user_credentials c ON c.user_id = u.id
        WHERE u.email_normalized = $1`,
      [emailNormalized],
    );
    const row = rows[0];
    return row ? { id: row.id, status: row.status, passwordHash: row.password_hash } : null;
  }

  /**
   * Settles the attempt as failed, audits it, and throws. The same writes for
   * every kind of failure. The audit target names the account when there is
   * one, for investigation; that difference never reaches the caller.
   */
  private async refuse(
    attempt: Attempt,
    userId: string | null,
    origin: RequestOrigin,
    reason: 'invalid_credentials' | 'suspended',
  ): Promise<never> {
    const outcome =
      reason === 'suspended'
        ? LoginAttemptOutcome.Suspended
        : LoginAttemptOutcome.InvalidCredentials;
    await this.throttle.recordFailure({ ...attempt, key: { ...attempt.key, userId } }, outcome, {
      action: AuditAction.AuthLoginFailed,
      actorType: 'system',
      actorId: null,
      targetType: userId ? 'user' : 'login_identifier',
      targetId: userId ?? attempt.key.identifierDigest,
      sourceIp: origin.sourceAddress,
      metadata: { outcome },
    });
    throw reason === 'suspended'
      ? new AppError(ErrorCode.ACCOUNT_SUSPENDED, 'This account is suspended.')
      : new AppError(ErrorCode.INVALID_CREDENTIALS);
  }
}
