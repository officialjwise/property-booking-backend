import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AssuranceLevel,
  AuditAction,
  AuthenticationMethod,
  ErrorCode,
  UserStatus,
  type AuthTokensResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { requireExactlyOne } from '@/common/validation/exactly-one';
import { AuditService } from '@/modules/audit/public';
import { MFA_CHALLENGE_MAX_ATTEMPTS, OneTimeTokenPurpose } from '../../domain/tokens';
import { LoginAttemptOutcome } from '../../infrastructure/entities/login-attempt.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { AttemptThrottle, type Attempt } from '../credentials/attempt-throttle';
import { MfaChange, MfaChangeEffects } from '../mfa/mfa-change-effects';
import { SecondFactorVerifier, type SecondFactorProof } from '../mfa/second-factor-verifier';
import { lockAccountForSignIn } from '../shared/account-locks';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { RequestOrigin } from '../shared/request-origin';
import { SessionIssuer } from './session-issuer';

export interface CompleteMfaSignInCommand extends SecondFactorProof {
  readonly challengeToken: string;
  readonly origin: RequestOrigin;
}

type Outcome =
  | { readonly kind: 'signed_in'; readonly tokens: AuthTokensResponse }
  | { readonly kind: 'wrong_code'; readonly replayed: boolean }
  | { readonly kind: 'challenge_gone' }
  | { readonly kind: 'suspended' };

/**
 * `POST /auth/mfa-verifications`. ACC-027, ACC-028, ACC-030.
 *
 * Completes a sign-in that a correct password left waiting on the second
 * factor, and opens a multi-factor (`aal2`) session.
 *
 * Every answer is throttled and counted against the identifier exactly like a
 * password, so codes cannot be guessed faster than passwords; and a challenge
 * dies after five wrong answers on top of that. The answer is checked and the
 * challenge spent inside one transaction, holding the account's sign-in locks
 * and the challenge row: two answers to one challenge take turns, a password
 * reset that commits first kills the challenge, and a code or recovery code
 * is spent only if a session is actually opened with it.
 */
@Injectable()
export class CompleteMfaSignInUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: OneTimeTokenService,
    private readonly throttle: AttemptThrottle,
    private readonly secondFactors: SecondFactorVerifier,
    private readonly sessions: SessionIssuer,
    private readonly mfaEffects: MfaChangeEffects,
    private readonly audit: AuditService,
  ) {}

  async execute(command: CompleteMfaSignInCommand): Promise<AuthTokensResponse> {
    requireExactlyOne(command, ['code', 'recoveryCode']);
    const challenge = await this.tokens.findLive(
      this.dataSource.manager,
      command.challengeToken,
      OneTimeTokenPurpose.MfaChallenge,
    );
    const user = challenge
      ? await this.dataSource.getRepository(UserEntity).findOneBy({ id: challenge.userId })
      : null;
    if (!challenge || !user?.emailNormalized) {
      throw challengeGone();
    }
    const attempt = await this.throttle.begin(
      this.throttle.keyFor(user.emailNormalized, command.origin.sourceAddress, user.id),
    );

    const outcome = await this.dataSource.transaction(async (manager): Promise<Outcome> => {
      const account = await lockAccountForSignIn(manager, user.id);
      if (account?.status === UserStatus.Suspended) {
        return { kind: 'suspended' };
      }
      if (account?.status !== UserStatus.Active) {
        return { kind: 'challenge_gone' };
      }
      if (!(await this.tokens.lockLive(manager, challenge.id))) {
        return { kind: 'challenge_gone' };
      }
      const check = await this.secondFactors.verify(manager, user.id, command);
      if (!check.verified) {
        return { kind: 'wrong_code', replayed: check.replayed };
      }
      const { method } = check;

      await this.tokens.consume(manager, challenge.id);
      const tokens = await this.sessions.open(manager, {
        userId: user.id,
        methods: [AuthenticationMethod.Password, method],
        assuranceLevel: AssuranceLevel.MultiFactor,
        origin: command.origin,
      });
      await this.throttle.settle(manager, attempt, LoginAttemptOutcome.Succeeded, user.id);
      await this.audit.record(
        {
          action: AuditAction.AuthLoginSucceeded,
          actorType: 'user',
          actorId: user.id,
          targetType: 'session',
          targetId: tokens.sessionId,
          sourceIp: command.origin.sourceAddress,
          metadata: { assuranceLevel: tokens.assuranceLevel, method },
        },
        manager,
      );
      if (method === AuthenticationMethod.RecoveryCode) {
        await this.mfaEffects.apply(manager, {
          change: MfaChange.RecoveryCodeUsed,
          userId: user.id,
          sessionId: tokens.sessionId,
          target: { type: 'session', id: tokens.sessionId },
          origin: command.origin,
        });
      }
      return { kind: 'signed_in', tokens };
    });

    switch (outcome.kind) {
      case 'signed_in':
        return outcome.tokens;
      case 'wrong_code':
        await this.tokens.recordFailedAttempt(
          this.dataSource.manager,
          challenge.id,
          MFA_CHALLENGE_MAX_ATTEMPTS,
        );
        if (outcome.replayed) {
          await this.mfaEffects.applyAlone({
            change: MfaChange.CodeReplayed,
            userId: user.id,
            sessionId: null,
            target: { type: 'user', id: user.id },
            origin: command.origin,
          });
        }
        return this.refuse(attempt, user.id, command.origin, LoginAttemptOutcome.MfaFailed);
      case 'suspended':
        return this.refuse(attempt, user.id, command.origin, LoginAttemptOutcome.Suspended);
      default:
        return this.refuse(
          attempt,
          user.id,
          command.origin,
          LoginAttemptOutcome.InvalidCredentials,
        );
    }
  }

  /** Settles the attempt as failed, audits it, and throws the matching error. */
  private async refuse(
    attempt: Attempt,
    userId: string,
    origin: RequestOrigin,
    outcome:
      | typeof LoginAttemptOutcome.MfaFailed
      | typeof LoginAttemptOutcome.Suspended
      | typeof LoginAttemptOutcome.InvalidCredentials,
  ): Promise<never> {
    await this.throttle.recordFailure(attempt, outcome, {
      action: AuditAction.AuthMfaChallengeFailed,
      actorType: 'system',
      actorId: null,
      targetType: 'user',
      targetId: userId,
      sourceIp: origin.sourceAddress,
      metadata: { outcome },
    });
    switch (outcome) {
      case LoginAttemptOutcome.MfaFailed:
        throw new AppError(ErrorCode.MFA_INVALID);
      case LoginAttemptOutcome.Suspended:
        throw new AppError(ErrorCode.ACCOUNT_SUSPENDED, 'This account is suspended.');
      default:
        throw challengeGone();
    }
  }
}

/** Unknown, used, superseded, expired or worn out by wrong answers: start again. */
function challengeGone(): AppError {
  return new AppError(ErrorCode.UNAUTHENTICATED, 'This sign-in has expired. Sign in again.');
}
