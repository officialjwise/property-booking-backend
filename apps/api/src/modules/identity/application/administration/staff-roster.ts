import { Injectable } from '@nestjs/common';
import { UserStatus, type PlatformRole } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { platformRolesOf } from '../shared/current-standing';

/**
 * Whether an account is staff now, for a module that gives work to staff:
 * a support case is assigned only to someone who can work it.
 */
@Injectable()
export class StaffRoster {
  async holdsRole(
    manager: EntityManager,
    userId: string,
    roles: readonly PlatformRole[],
  ): Promise<boolean> {
    const user = await manager
      .getRepository(UserEntity)
      .findOne({ where: { id: userId }, select: { id: true, status: true } });
    if (user?.status !== UserStatus.Active) {
      return false;
    }
    const held = await platformRolesOf(manager, userId);
    return held.some((role) => roles.includes(role));
  }
}
