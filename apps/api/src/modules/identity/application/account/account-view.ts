import type { PlatformRole } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { notFound } from '@/common/errors/app-error';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';

/** What `GET /me` and `PATCH /me` present. */
export interface AccountView {
  readonly user: UserEntity;
  readonly platformRoles: readonly PlatformRole[];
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
  return { user, platformRoles: roles.map((row) => row.role).sort() };
}
