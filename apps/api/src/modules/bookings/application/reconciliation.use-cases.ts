import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ReconciliationItemEntity } from '../infrastructure/booking.entities';

/**
 * `GET /reconciliation-items`: money and bookings that disagree, newest
 * first, for finance to settle (BOOK-013, BOOK-041, INV-B5). Read only:
 * an item is a record of what happened, and is never edited.
 */
@Injectable()
export class ListReconciliationItemsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<ReconciliationItemEntity>> {
    this.authorization.ensure(subject, Action.ReconciliationRead, { type: 'platform_setting' });
    const builder = this.dataSource
      .getRepository(ReconciliationItemEntity)
      .createQueryBuilder('item');
    const rows = await keysetPage(builder, 'item', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
