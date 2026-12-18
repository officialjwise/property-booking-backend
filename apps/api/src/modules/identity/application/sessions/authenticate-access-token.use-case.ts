import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AssuranceLevel,
  ErrorCode,
  PlatformRole,
  UserStatus,
  type AuthenticationMethod,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import {
  MembershipResolverRegistry,
  userSubject,
  type UserSubject,
} from '@/modules/authorization/public';
import type { VerifiedImpersonationToken } from '../../domain/tokens';
import { AccessTokenService } from './access-token.service';
import { ImpersonationGrounds } from './impersonation-grounds';

/** Who may view the site as someone else, now: ADM-025. */
const IMPERSONATING_ROLES: readonly PlatformRole[] = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
];

/** A request's bearer, once authenticated. */
export interface AuthenticatedBearer {
  readonly subject: UserSubject;
  /** Set when the bearer is an impersonation token (ADM-025). */
  readonly impersonation: {
    readonly id: string;
    readonly userId: string;
    readonly staffUserId: string;
    readonly expiresAt: Date;
  } | null;
}

interface ImpersonationStateRow {
  readonly staff_ok: boolean;
  readonly user_status: UserStatus;
  readonly user_roles: number;
}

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
    private readonly impersonations: ImpersonationGrounds,
  ) {}

  /**
   * An access token or an impersonation token: the HTTP guard's entry. Every
   * other reader of bearer tokens calls `execute`, which refuses an
   * impersonation token.
   */
  async authenticateBearer(token: string): Promise<AuthenticatedBearer> {
    const bearer = this.accessTokens.verifyBearer(token);
    if (bearer.kind === 'impersonation') {
      return this.impersonating(bearer.token);
    }
    return { subject: await this.execute(token), impersonation: null };
  }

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

  /**
   * ADM-025, on every request: the impersonation still stands (its owner
   * says so), the member of staff is still in the session that started it,
   * still active and still support or an administrator, and the user is still
   * active and still holds no staff role. The subject is the user's, with no
   * staff role, no step-up, and the member of staff as its impersonator, so
   * every policy that refuses impersonation refuses it.
   */
  private async impersonating(claims: VerifiedImpersonationToken): Promise<AuthenticatedBearer> {
    const now = this.clock.now();
    const ground = await this.impersonations.resolve(claims.impersonationId, now);
    if (
      !ground ||
      ground.userId !== claims.userId ||
      ground.startedBy !== claims.staffUserId ||
      ground.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    const rows = await this.dataSource.query<ImpersonationStateRow[]>(
      `SELECT EXISTS (
                SELECT 1
                  FROM sessions s
                  JOIN users u ON u.id = s.user_id
                 WHERE s.id = $1 AND s.user_id = $2
                   AND s.status = 'active' AND s.expires_at > $4
                   AND s.assurance_level = $5
                   AND u.status = $6
                   AND EXISTS (SELECT 1 FROM user_platform_roles r
                                WHERE r.user_id = u.id AND r.role = ANY($7))
              ) AS staff_ok,
              t.status AS user_status,
              (SELECT count(*)::int FROM user_platform_roles r WHERE r.user_id = t.id) AS user_roles
         FROM users t
        WHERE t.id = $3`,
      [
        ground.staffSessionId,
        ground.startedBy,
        ground.userId,
        now,
        AssuranceLevel.MultiFactor,
        UserStatus.Active,
        IMPERSONATING_ROLES,
      ],
    );
    const state = rows[0];
    if (
      !state ||
      !state.staff_ok ||
      state.user_status !== UserStatus.Active ||
      state.user_roles > 0
    ) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    return {
      subject: userSubject({
        userId: ground.userId,
        sessionId: claims.impersonationId,
        userStatus: UserStatus.Active,
        assignedPlatformRoles: [],
        memberships: await this.memberships.membershipsOf(ground.userId),
        authentication: {
          assuranceLevel: AssuranceLevel.SingleFactor,
          methods: [],
          authenticatedAt: now,
          stepUpAt: null,
        },
        impersonatorId: ground.startedBy,
      }),
      impersonation: {
        id: claims.impersonationId,
        userId: ground.userId,
        staffUserId: ground.startedBy,
        expiresAt: ground.expiresAt,
      },
    };
  }
}
