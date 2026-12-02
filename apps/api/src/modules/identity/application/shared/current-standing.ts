import {
  ErrorCode,
  UserStatus,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { userSubject, type UserSubject } from '@/modules/authorization/public';

/** The staff roles an account holds now. */
export async function platformRolesOf(
  manager: EntityManager,
  userId: string,
): Promise<PlatformRole[]> {
  const rows = await manager.query<Array<{ role: PlatformRole }>>(
    `SELECT role FROM user_platform_roles WHERE user_id = $1 ORDER BY role`,
    [userId],
  );
  return rows.map((row) => row.role);
}

/**
 * The subject as it stands now: status and roles re-read inside the caller's
 * transaction, the session and its assurance level as authenticated.
 *
 * A request is authenticated when it arrives, but a decision that must hold
 * against concurrent changes is made later, under a lock. Re-reading here,
 * after the lock, means the decision sees whatever committed first: a role
 * granted, an account suspended. An account no longer active is refused as
 * unauthenticated, since its sessions ended with the change.
 */
export async function currentStanding(
  manager: EntityManager,
  subject: UserSubject,
): Promise<UserSubject> {
  const rows = await manager.query<Array<{ status: UserStatus }>>(
    `SELECT status FROM users WHERE id = $1`,
    [subject.userId],
  );
  if (rows[0]?.status !== UserStatus.Active) {
    throw new AppError(ErrorCode.UNAUTHENTICATED);
  }
  return userSubject({
    userId: subject.userId,
    sessionId: subject.sessionId,
    userStatus: UserStatus.Active,
    assignedPlatformRoles: await platformRolesOf(manager, subject.userId),
    memberships: subject.memberships,
    authentication: subject.authentication,
    impersonatorId: subject.impersonatorId,
  });
}
