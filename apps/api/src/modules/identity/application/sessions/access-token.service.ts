import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import {
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_ISSUER,
  readAccessTokenClaims,
  readImpersonationTokenClaims,
  tokenTypeOf,
  type AccessTokenClaims,
  type ImpersonationTokenClaims,
  type VerifiedAccessToken,
  type VerifiedImpersonationToken,
} from '../../domain/tokens';

/**
 * Signs and verifies access tokens.
 *
 * HS256 is pinned on both sides, so a token claiming `alg: none` or an
 * asymmetric algorithm is refused rather than negotiated. Expiry is checked
 * against the injected clock, never the process clock.
 */
@Injectable()
export class AccessTokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  sign(claims: AccessTokenClaims | ImpersonationTokenClaims): string {
    // The claims already carry iat and exp from the clock; jsonwebtoken uses
    // them as given rather than reading Date.now().
    return this.jwt.sign(
      { ...claims },
      { secret: this.config.auth.accessSecret, algorithm: 'HS256' },
    );
  }

  /** Throws `TOKEN_EXPIRED` for an expired token and `UNAUTHENTICATED` for anything else wrong. */
  verify(token: string): VerifiedAccessToken {
    const verified = readAccessTokenClaims(this.verifiedPayload(token));
    if (!verified) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    return verified;
  }

  /**
   * One of the two kinds of bearer token the API issues. An impersonation
   * token comes back as such and nowhere else: `verify` refuses it.
   */
  verifyBearer(
    token: string,
  ):
    | { readonly kind: 'access'; readonly token: VerifiedAccessToken }
    | { readonly kind: 'impersonation'; readonly token: VerifiedImpersonationToken } {
    const payload = this.verifiedPayload(token);
    if (tokenTypeOf(payload) === 'impersonation') {
      const impersonation = readImpersonationTokenClaims(payload);
      if (impersonation) {
        return { kind: 'impersonation', token: impersonation };
      }
    } else {
      const access = readAccessTokenClaims(payload);
      if (access) {
        return { kind: 'access', token: access };
      }
    }
    throw new AppError(ErrorCode.UNAUTHENTICATED);
  }

  private verifiedPayload(token: string): unknown {
    let payload: unknown;
    try {
      payload = this.jwt.verify<object>(token, {
        secret: this.config.auth.accessSecret,
        algorithms: ['HS256'],
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
        clockTimestamp: Math.floor(this.clock.nowMs() / 1_000),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TokenExpiredError') {
        throw new AppError(ErrorCode.TOKEN_EXPIRED, 'The access token has expired. Refresh it.');
      }
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    return payload;
  }
}
