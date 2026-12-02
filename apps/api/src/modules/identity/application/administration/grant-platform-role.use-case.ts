import { Inject, Injectable } from '@nestjs/common';
import {
  AuditAction,
  UserStatus,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { SecondFactorVerifier } from '../mfa/second-factor-verifier';
import { SecurityNotice } from '../notifications/identity-events';
import { lockAccountForChange } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { StaffActions } from './staff-actions';

/**
 * `POST /admin/users/{userId}/platform-roles`. ADM-001, ADM-002, ACC-025.
 *
 * Administrators only, from a multi-factor session with a fresh step-up, and
 * never to themselves. The person must already have two-step verification
 * on: a staff role stands on a second factor from the moment it exists. The
 * database refuses the grant otherwise, too.
 */
@Injectable()
export class GrantPlatformRoleUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
    private readonly secondFactors: SecondFactorVerifier,
  ) {}

  execute(
    subject: UserSubject,
    userId: string,
    role: PlatformRole,
    origin: RequestOrigin,
  ): Promise<UserPlatformRoleEntity> {
    return this.staff.run(subject, async (manager, actor) => {
      this.authorization.ensure(actor, Action.PlatformRoleGrant, {
        type: 'platform_role_assignment',
        userId,
        role,
      });
      const user = await lockAccountForChange(manager, userId);
      if (!user) {
        throw notFound('Account');
      }
      if (user.status !== UserStatus.Active) {
        throw conflict('Only an active account can hold a staff role.');
      }
      if (!(await this.secondFactors.isEnrolled(manager, userId))) {
        throw conflict(
          'The person must turn on two-step verification before they can hold a staff role.',
        );
      }
      const roles = manager.getRepository(UserPlatformRoleEntity);
      if (await roles.existsBy({ userId, role })) {
        throw conflict('The person already holds this role.');
      }

      const assignment: UserPlatformRoleEntity = {
        userId,
        role,
        grantedAt: this.clock.now(),
        grantedBy: actor.userId,
      };
      await roles.insert(assignment);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.UserPlatformRoleGranted,
        targetUserId: userId,
        notice: SecurityNotice.PlatformRoleGranted,
        origin,
        metadata: { role },
      });
      return assignment;
    });
  }
}
