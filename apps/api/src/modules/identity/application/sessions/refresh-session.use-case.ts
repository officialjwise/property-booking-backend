import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  SessionRevocationReason,
  UserStatus,
  type AuthTokensResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import { isSessionLive } from '../../domain/session-lifetime';
import { decodeRefreshToken, type RefreshTokenClaims } from '../../domain/tokens';
import { AuthKeys } from '../../infrastructure/auth-keys';
import { SessionEntity } from '../../infrastructure/entities/session.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { IdentityEvent, SecurityNotice, USER_AGGREGATE } from '../notifications/identity-events';
import type { RequestOrigin } from '../shared/request-origin';
import { SessionIssuer } from './session-issuer';
import { SessionRevoker } from './session-revoker';

export interface RefreshSessionCommand {
  readonly refreshToken: string;
  readonly origin: RequestOrigin;
}

/**
 * Refresh-token rotation. ACC-019, ACC-020, ACC-024.
 *
 * Single use: rotation is a conditional `UPDATE ... WHERE refresh_generation
 * = presented`, so of any number of concurrent requests with one token,
 * exactly one moves the generation on.
 *
 * A token with a valid MAC and an older generation has already been used.
 * Either the legitimate client or a thief is replaying it, and the server
 * cannot tell which, so the whole family is revoked: both are signed out, the
 * account holder is told by email, and the legitimate one signs in again. A
 * request that loses the rotation race is treated the same way, because from
 * here it is indistinguishable from a replay.
 */
@Injectable()
export class RefreshSessionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly keys: AuthKeys,
    private readonly sessions: SessionIssuer,
    private readonly revoker: SessionRevoker,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async execute(command: RefreshSessionCommand): Promise<AuthTokensResponse> {
    const claims = decodeRefreshToken(this.keys.refreshTokenKey, command.refreshToken);
    if (!claims) {
      throw unauthenticated();
    }

    const session = await this.dataSource.getRepository(SessionEntity).findOneBy({
      id: claims.sessionId,
    });
    // Anyone holding a genuine token for a family revoked by reuse detection
    // gets the specific answer, consistently, so a client can tell the person
    // why they were signed out. The MAC has already proven the token genuine.
    if (session?.revocationReason === SessionRevocationReason.RefreshTokenReuse) {
      throw reuseDetected();
    }
    if (
      !session ||
      !isSessionLive(session, this.clock.now(), this.config.auth.sessionIdleTimeoutSeconds)
    ) {
      throw unauthenticated();
    }

    if (claims.generation < session.refreshGeneration) {
      await this.revokeFamily(session, claims, command.origin);
      throw reuseDetected();
    }
    if (claims.generation > session.refreshGeneration) {
      // A MAC-valid token from the future was never issued by this database.
      throw unauthenticated();
    }

    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: session.userId });
    if (user?.status !== UserStatus.Active) {
      throw unauthenticated();
    }

    const rotated = await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(SessionEntity)
        .set({
          refreshGeneration: () => 'refresh_generation + 1',
          lastRefreshedAt: this.clock.now(),
        })
        .where('id = :id AND refresh_generation = :generation AND status = :active', {
          id: session.id,
          generation: claims.generation,
          active: 'active',
        })
        .execute();
      return result.affected === 1 ? this.sessions.tokensFor(session, claims.generation + 1) : null;
    });

    if (!rotated) {
      await this.revokeFamily(session, claims, command.origin);
      throw reuseDetected();
    }
    return rotated;
  }

  /**
   * Revokes, audits and notifies in one transaction of its own: the refusal
   * that follows must not roll any of it back, and only the request that
   * actually revoked the family raises the alarm.
   */
  private async revokeFamily(
    session: SessionEntity,
    claims: RefreshTokenClaims,
    origin: RequestOrigin,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const revoked = await this.revoker.revoke(
        manager,
        session.id,
        SessionRevocationReason.RefreshTokenReuse,
      );
      if (!revoked) {
        return;
      }
      await this.audit.record(
        {
          action: AuditAction.AuthTokenReuseDetected,
          actorType: 'system',
          actorId: null,
          targetType: 'session',
          targetId: session.id,
          sourceIp: origin.sourceAddress,
          reason: 'A consumed refresh token was presented again',
          metadata: {
            userId: session.userId,
            presentedGeneration: claims.generation,
            currentGeneration: session.refreshGeneration,
          },
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: USER_AGGREGATE,
          aggregateId: session.userId,
          eventType: IdentityEvent.SecurityNoticeRaised,
          payload: { notice: SecurityNotice.RefreshTokenReuse },
        },
        manager,
      );
    });
  }
}

function unauthenticated(): AppError {
  return new AppError(ErrorCode.UNAUTHENTICATED);
}

function reuseDetected(): AppError {
  return new AppError(
    ErrorCode.TOKEN_REUSE_DETECTED,
    'This sign-in was ended for your security. Sign in again.',
  );
}
