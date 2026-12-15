import { Injectable } from '@nestjs/common';
import { UserStatus } from '@officialjwise/property-booking-contracts';
import { In, type EntityManager } from 'typeorm';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';

/**
 * What other modules may learn about an account, and no more: the one
 * address a person has proved they control, and the name they chose to show.
 * Organizations use it to match an invitation to the person accepting it and
 * to put names on a member list. Nothing here reveals whether an address is
 * registered: both answers start from an account id the caller already holds.
 */
@Injectable()
export class AccountDirectory {
  /** The verified, normalised address of an active account; null otherwise. */
  async verifiedEmailOf(manager: EntityManager, userId: string): Promise<string | null> {
    const user = await manager.getRepository(UserEntity).findOne({
      where: { id: userId, status: UserStatus.Active },
      select: { id: true, emailNormalized: true, emailVerifiedAt: true },
    });
    return user?.emailVerifiedAt ? user.emailNormalized : null;
  }

  /** Which of `userIds` are active accounts now: not suspended, closed or unverified. */
  async activeAmong(
    manager: EntityManager,
    userIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (userIds.length === 0) {
      return new Set();
    }
    const users = await manager.getRepository(UserEntity).find({
      where: { id: In([...new Set(userIds)]), status: UserStatus.Active },
      select: { id: true },
    });
    return new Set(users.map((user) => user.id));
  }

  /**
   * Whether the account holds a platform role: staff, whose own traffic and
   * conversions no partner is credited for (PRT-022). Says nothing of which.
   */
  async holdsPlatformRole(manager: EntityManager, userId: string): Promise<boolean> {
    return (await manager.getRepository(UserPlatformRoleEntity).count({ where: { userId } })) > 0;
  }

  /** Display names by account id. A closed account has none, and is absent. */
  async displayNamesOf(
    manager: EntityManager,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const users = await manager.getRepository(UserEntity).find({
      where: { id: In([...new Set(userIds)]) },
      select: { id: true, displayName: true },
    });
    return new Map(
      users
        .filter((user): user is UserEntity & { displayName: string } => user.displayName !== null)
        .map((user) => [user.id, user.displayName]),
    );
  }
}
