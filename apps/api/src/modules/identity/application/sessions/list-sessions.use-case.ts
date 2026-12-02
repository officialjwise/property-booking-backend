import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { decodeCursor, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { SessionEntity } from '../../infrastructure/entities/session.entity';

/**
 * The caller's live sessions, newest first. ACC-021.
 *
 * "Live" means what `isSessionLive` means: unrevoked, within its absolute
 * lifetime and within its idle timeout. The filter is the same rule written
 * as SQL, so the list never shows a session that refresh would refuse.
 */
@Injectable()
export class ListSessionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<SessionEntity>> {
    this.authorization.ensure(subject, Action.SessionList, { type: 'user', id: subject.userId });

    const now = this.clock.now();
    const limit = pageLimit(query);
    const builder = this.dataSource
      .getRepository(SessionEntity)
      .createQueryBuilder('session')
      .where('session.userId = :userId', { userId: subject.userId })
      .andWhere('session.status = :active', { active: 'active' })
      .andWhere('session.expiresAt > :now', { now })
      .andWhere('COALESCE(session.lastRefreshedAt, session.createdAt) > :idleCutoff', {
        idleCutoff: new Date(now.getTime() - this.config.auth.sessionIdleTimeoutSeconds * 1_000),
      })
      .orderBy('session.createdAt', 'DESC')
      .addOrderBy('session.id', 'DESC')
      .limit(limit + 1);
    if (query.cursor) {
      const after = decodeCursor(query.cursor);
      builder.andWhere('(session.createdAt, session.id) < (:at, :id)', {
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
