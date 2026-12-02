import type { MfaSummary, PlatformRole } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { notFound } from '@/common/errors/app-error';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';

/** What `GET /me` and `PATCH /me` present. */
export interface AccountView {
  readonly user: UserEntity;
  readonly platformRoles: readonly PlatformRole[];
  readonly mfa: MfaSummary;
}

export async function loadAccountView(
  manager: EntityManager,
  userId: string,
): Promise<AccountView> {
  const user = await manager.getRepository(UserEntity).findOneBy({ id: userId });
  if (!user) {
    throw notFound('Account');
  }
  const roles = await manager.getRepository(UserPlatformRoleEntity).findBy({ userId });
  return {
    user,
    platformRoles: roles.map((row) => row.role).sort(),
    mfa: await mfaSummary(manager, userId),
  };
}

async function mfaSummary(manager: EntityManager, userId: string): Promise<MfaSummary> {
  const rows = await manager.query<
    Array<{ is_enabled: boolean; recovery_codes_remaining: number }>
  >(
    `SELECT EXISTS (SELECT 1 FROM mfa_factors
                     WHERE user_id = $1 AND status = 'active') AS is_enabled,
            (SELECT count(*)::int FROM mfa_recovery_codes
              WHERE user_id = $1 AND used_at IS NULL) AS recovery_codes_remaining`,
    [userId],
  );
  return {
    isEnabled: rows[0]?.is_enabled ?? false,
    recoveryCodesRemaining: rows[0]?.recovery_codes_remaining ?? 0,
  };
}
