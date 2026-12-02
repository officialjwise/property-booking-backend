import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ErrorCode,
  UserStatus,
  type AssuranceLevel,
  type AuthenticationMethod,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import {
  MembershipResolverRegistry,
  userSubject,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccessTokenService } from './access-token.service';

interface SessionStateRow {
  readonly session_status: string;
  readonly expires_at: Date;
  readonly assurance_level: AssuranceLevel;
  readonly authentication_methods: AuthenticationMethod[];
  readonly authenticated_at: Date;
  readonly step_up_at: Date | null;
  readonly user_status: UserStatus;
  readonly roles: PlatformRole[];
}

/**
 * Turns a bearer token into a subject, on every request.
 *
 * The token proves who signed in and which session they hold. Everything
 * that can change afterwards (whether the session is still live, whether the
 * account is still active, which roles it holds) is read from the database
 * now. So a revoked session, a suspension or a removed role takes effect on
 * the very next request rather than when the token happens to expire, which
 * is a stronger guarantee than ACC-022 asks for.
 */
@Injectable()
export class AuthenticateAccessTokenUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly accessTokens: AccessTokenService,
    private readonly memberships: MembershipResolverRegistry,
  ) {}

  async execute(token: string): Promise<UserSubject> {
    const claims = this.accessTokens.verify(token);

    const rows = await this.dataSource.query<SessionStateRow[]>(
      `SELECT s.status AS session_status, s.expires_at, s.assurance_level,
              s.authentication_methods, s.authenticated_at, s.step_up_at,
              u.status AS user_status,
              COALESCE(array_agg(r.role ORDER BY r.role) FILTER (WHERE r.role IS NOT NULL),
                       '{}') AS roles
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN user_platform_roles r ON r.user_id = s.user_id
        WHERE s.id = $1 AND s.user_id = $2
        GROUP BY s.id, u.id`,
      [claims.sessionId, claims.userId],
    );
    const state = rows[0];
    if (
      !state ||
      state.session_status !== 'active' ||
      state.expires_at.getTime() <= this.clock.nowMs() ||
      state.user_status !== UserStatus.Active
    ) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }

    return userSubject({
      userId: claims.userId,
      sessionId: claims.sessionId,
      userStatus: state.user_status,
      assignedPlatformRoles: state.roles,
      memberships: await this.memberships.membershipsOf(claims.userId),
      authentication: {
        assuranceLevel: state.assurance_level,
        methods: state.authentication_methods,
        authenticatedAt: state.authenticated_at,
        stepUpAt: state.step_up_at,
      },
    });
  }
}
