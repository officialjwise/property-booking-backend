import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  asIsoDateTime,
  asUuid,
  type AssuranceLevel,
  type AuthTokensResponse,
  type AuthenticationMethod,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { buildAccessTokenClaims, encodeRefreshToken } from '../../domain/tokens';
import { AuthKeys } from '../../infrastructure/auth-keys';
import { SessionEntity } from '../../infrastructure/entities/session.entity';
import type { RequestOrigin } from '../shared/request-origin';
import { AccessTokenService } from './access-token.service';

export interface SessionTokenSubject {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly assuranceLevel: AssuranceLevel;
}

export interface OpenSessionInput {
  readonly userId: string;
  readonly methods: readonly AuthenticationMethod[];
  readonly assuranceLevel: AssuranceLevel;
  readonly origin: RequestOrigin;
}

const USER_AGENT_MAX = 512;

/**
 * Opens sessions and mints their tokens. ACC-018.
 *
 * Every sign-in gets a fresh, server-generated session id, so a session can
 * never be fixed in advance by an attacker. A session's lifetime is absolute:
 * refreshing rotates the token but never extends `expires_at`.
 */
/**
 * A session's tokens inside the API. The refresh token never leaves in a
 * response body: the controller sends it as an HttpOnly cookie, so no script
 * on the page can read it (`refresh-cookie.ts`).
 */
export interface IssuedTokens extends AuthTokensResponse {
  readonly refreshToken: string;
}

@Injectable()
export class SessionIssuer {
  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly keys: AuthKeys,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async open(manager: EntityManager, input: OpenSessionInput): Promise<IssuedTokens> {
    const now = this.clock.now();
    const session: SessionTokenSubject = {
      id: randomUUID(),
      userId: input.userId,
      expiresAt: new Date(now.getTime() + this.config.auth.refreshTtlSeconds * 1_000),
      assuranceLevel: input.assuranceLevel,
    };

    await manager.getRepository(SessionEntity).insert({
      id: session.id,
      userId: session.userId,
      status: 'active',
      assuranceLevel: session.assuranceLevel,
      authenticationMethods: [...input.methods],
      authenticatedAt: now,
      stepUpAt: null,
      refreshGeneration: 0,
      lastRefreshedAt: null,
      createdAt: now,
      expiresAt: session.expiresAt,
      revokedAt: null,
      revocationReason: null,
      userAgent: input.origin.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
      sourceAddress: input.origin.sourceAddress,
    });

    return this.tokensFor(session, 0);
  }

  /** The access token and the refresh token for one generation of a session. */
  tokensFor(session: SessionTokenSubject, generation: number): IssuedTokens {
    const claims = buildAccessTokenClaims({
      userId: session.userId,
      sessionId: session.id,
      issuedAt: this.clock.now(),
      ttlSeconds: this.config.auth.accessTtlSeconds,
      sessionExpiresAt: session.expiresAt,
    });
    return {
      outcome: 'authenticated',
      tokenType: 'Bearer',
      accessToken: this.accessTokens.sign(claims),
      accessTokenExpiresInSeconds: claims.exp - claims.iat,
      refreshToken: encodeRefreshToken(this.keys.refreshTokenKey, {
        sessionId: session.id,
        generation,
      }),
      refreshTokenExpiresAt: asIsoDateTime(session.expiresAt),
      sessionId: asUuid(session.id),
      assuranceLevel: session.assuranceLevel,
    };
  }
}
