import { Injectable } from '@nestjs/common';
import { AuditAction, type PlatformRole } from '@officialjwise/property-booking-contracts';
import { notFound } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { SecurityNotice } from '../notifications/identity-events';
import { lockAccountForChange } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { StaffActions } from './staff-actions';

/**
 * `DELETE /admin/users/{userId}/platform-roles/{role}`. ADM-001.
 *
 * Takes effect on the person's next request: roles are read per request,
 * never carried in a token. An administrator cannot revoke their own role,
 * and the staff-actions lock stops two administrators revoking each other at
 * once, so the platform is never left without one.
 */
@Injectable()
export class RevokePlatformRoleUseCase {
  constructor(
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    userId: string,
    role: PlatformRole,
    origin: RequestOrigin,
  ): Promise<void> {
    return this.staff.run(subject, async (manager, actor) => {
      this.authorization.ensure(actor, Action.PlatformRoleRevoke, {
        type: 'platform_role_assignment',
        userId,
        role,
      });
      if (!(await lockAccountForChange(manager, userId))) {
        throw notFound('Account');
      }
      const removed = await manager.getRepository(UserPlatformRoleEntity).delete({ userId, role });
      if (removed.affected !== 1) {
        throw notFound('Role assignment');
      }
      await this.staff.record(manager, {
        actor,
        action: AuditAction.UserPlatformRoleRevoked,
        targetUserId: userId,
        notice: SecurityNotice.PlatformRoleRevoked,
        origin,
        metadata: { role },
      });
    });
  }
}
