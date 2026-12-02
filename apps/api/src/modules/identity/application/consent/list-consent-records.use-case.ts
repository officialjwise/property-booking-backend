import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { decodeCursor, invalidCursor, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ConsentRecordEntity } from '../../infrastructure/entities/consent-record.entity';

/**
 * `GET /me/consent-records`. ACC-035: every decision the person has made,
 * newest first, exactly as recorded. Paged by insertion order, the same
 * order that decides which record is current.
 */
@Injectable()
export class ListConsentRecordsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<ConsentRecordEntity>> {
    this.authorization.ensure(subject, Action.ConsentRead, { type: 'user', id: subject.userId });

    const limit = pageLimit(query);
    const builder = this.dataSource
      .getRepository(ConsentRecordEntity)
      .createQueryBuilder('record')
      .where('record.userId = :userId', { userId: subject.userId })
      .orderBy('record.sequence', 'DESC')
      .limit(limit + 1);
    if (query.cursor) {
      // The keyset is the sequence number, carried in the cursor's id slot.
      builder.andWhere('record.sequence < :after', { after: decodeSequence(query.cursor) });
    }

    return toCursorPage(
      await builder.getMany(),
      limit,
      (row) => ({ at: row.recordedAt, id: row.sequence }),
      (row) => row,
    );
  }
}

function decodeSequence(cursor: string): string {
  const { id } = decodeCursor(cursor);
  if (!/^\d{1,19}$/.test(id)) {
    throw invalidCursor();
  }
  return id;
}
