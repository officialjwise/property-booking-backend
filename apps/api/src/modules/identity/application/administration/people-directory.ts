import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  isUuid,
  type CursorPage,
  type PeopleQuery,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { countByValue } from '@/common/database/figures';
import { notFound } from '@/common/errors/app-error';
import { containing } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { SessionEntity } from '../../infrastructure/entities/session.entity';
import { UserPlatformRoleEntity } from '../../infrastructure/entities/user-platform-role.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';

export interface PersonRecord {
  readonly user: UserEntity;
  readonly platformRoles: readonly PlatformRole[];
  readonly hasTwoStepVerification: boolean;
}

export interface PersonDetailRecord extends PersonRecord {
  readonly lastSignedInAt: Date | null;
  readonly openSessions: number;
}

/**
 * `GET /admin/users`. Every account, newest first, for the staff who handle
 * them. ADM-001. Read only: what staff may do to an account is
 * `administration.policies.ts`'s to say, account by account.
 */
@Injectable()
export class PeopleDirectory {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async list(subject: UserSubject, query: PeopleQuery): Promise<CursorPage<PersonRecord>> {
    this.authorization.ensure(subject, Action.PersonDirectoryRead, { type: 'platform_setting' });
    const manager = this.dataSource.manager;
    const builder = manager.getRepository(UserEntity).createQueryBuilder('person').where('true');
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('person.id = :id', { id: query.query });
      } else {
        builder.andWhere('(person.displayName ILIKE :text OR person.emailNormalized ILIKE :text)', {
          text: containing(query.query),
        });
      }
    }
    if (query.status !== undefined) {
      builder.andWhere('person.status = :status', { status: query.status });
    }
    if (query.role !== undefined) {
      builder.andWhere(
        'EXISTS (SELECT 1 FROM user_platform_roles held WHERE held.user_id = person.id AND held.role = :role)',
        { role: query.role },
      );
    }
    const people = await keysetPage(builder, 'person', 'createdAt', query).getMany();
    const ids = people.map((person) => person.id);
    const [held, factors] = await Promise.all([
      manager.getRepository(UserPlatformRoleEntity).find({ where: { userId: In(ids) } }),
      manager.getRepository(MfaFactorEntity).find({
        where: { userId: In(ids), status: 'active' },
        select: { id: true, userId: true },
      }),
    ]);
    return toCursorPage(
      people,
      pageLimit(query),
      (person) => ({ at: person.createdAt, id: person.id }),
      (user) => ({
        user,
        platformRoles: held
          .filter((role) => role.userId === user.id)
          .map((role) => role.role)
          .sort(),
        hasTwoStepVerification: factors.some((factor) => factor.userId === user.id),
      }),
    );
  }

  /**
   * `GET /admin/users/{userId}`: one account, to the same staff as the list.
   * An unknown id is 404: the caller may list every account, so saying none
   * exists reveals nothing. A session is open while it is active and unexpired.
   */
  async findOne(subject: UserSubject, userId: string): Promise<PersonDetailRecord> {
    this.authorization.ensure(subject, Action.PersonDirectoryRead, { type: 'platform_setting' });
    const manager = this.dataSource.manager;
    const user = await manager.getRepository(UserEntity).findOne({ where: { id: userId } });
    if (!user) {
      throw notFound('Account');
    }
    const [held, factor, sessions] = await Promise.all([
      manager.getRepository(UserPlatformRoleEntity).find({ where: { userId } }),
      manager.getRepository(MfaFactorEntity).exists({ where: { userId, status: 'active' } }),
      manager
        .getRepository(SessionEntity)
        .createQueryBuilder('session')
        .select('max(session.authenticatedAt)', 'lastSignedInAt')
        .addSelect(
          "count(*) FILTER (WHERE session.status = 'active' AND session.expiresAt > now())::int",
          'openSessions',
        )
        .where('session.userId = :userId', { userId })
        .getRawOne<{ lastSignedInAt: Date | null; openSessions: number }>(),
    ]);
    return {
      user,
      platformRoles: held.map((role) => role.role).sort(),
      hasTwoStepVerification: factor,
      lastSignedInAt: sessions?.lastSignedInAt ?? null,
      openSessions: sessions?.openSessions ?? 0,
    };
  }

  /** How many accounts are in each status. The overview authorizes its caller. */
  async countByStatus(manager: EntityManager): Promise<ReadonlyMap<string, number>> {
    return countByValue(
      manager.getRepository(UserEntity).createQueryBuilder('person'),
      'person',
      'status',
    );
  }
}
