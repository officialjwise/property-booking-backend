import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { decodeCursor, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';

/** `GET /me/mfa-factors`: the caller's active and pending factors, newest first. */
@Injectable()
export class ListMfaFactorsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<MfaFactorEntity>> {
    this.authorization.ensure(subject, Action.MfaRead, { type: 'user', id: subject.userId });

    const limit = pageLimit(query);
    const builder = this.dataSource
      .getRepository(MfaFactorEntity)
      .createQueryBuilder('factor')
      .where('factor.userId = :userId', { userId: subject.userId })
      .andWhere('factor.status <> :removed', { removed: 'removed' })
      .orderBy('factor.createdAt', 'DESC')
      .addOrderBy('factor.id', 'DESC')
      .limit(limit + 1);
    if (query.cursor) {
      const after = decodeCursor(query.cursor);
      builder.andWhere('(factor.createdAt, factor.id) < (:at, :id)', {
        at: after.at,
        id: after.id,
      });
    }

    return toCursorPage(
      await builder.getMany(),
      limit,
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
