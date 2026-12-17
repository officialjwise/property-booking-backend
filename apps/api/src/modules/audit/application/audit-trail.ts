import { Injectable } from '@nestjs/common';
import {
  isUuid,
  type AuditEventsQuery,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { decodeCursor, invalidCursor, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditEventEntity } from '../infrastructure/audit-event.entity';

/**
 * Reads the audit trail, newest first. Whoever asks has been authorized for
 * `audit_event.read` already.
 *
 * An entry's time is the database's, to the microsecond, and a cursor's is to
 * the millisecond: continuing from the cursor's own time would pass over
 * entries written within the same millisecond. So the page continues from
 * the entry the cursor names. The trail is append-only, so it is there.
 */
@Injectable()
export class AuditTrail {
  async page(
    manager: EntityManager,
    query: AuditEventsQuery,
  ): Promise<CursorPage<AuditEventEntity>> {
    const builder = manager.getRepository(AuditEventEntity).createQueryBuilder('event');
    builder.where('true');
    if (query.action !== undefined) {
      builder.andWhere('(event.action = :action OR starts_with(event.action, :area))', {
        action: query.action,
        area: `${query.action}.`,
      });
    }
    if (query.actorId !== undefined) {
      builder.andWhere('event.actorId = :actorId', { actorId: query.actorId });
    }
    if (query.organizationId !== undefined) {
      builder.andWhere('event.organizationId = :organizationId', {
        organizationId: query.organizationId,
      });
    }
    if (query.targetType !== undefined) {
      builder.andWhere('event.targetType = :targetType', { targetType: query.targetType });
    }
    if (query.targetId !== undefined) {
      builder.andWhere('event.targetId = :targetId', { targetId: query.targetId });
    }
    if (query.from !== undefined) {
      builder.andWhere('event.occurredAt >= :from', { from: new Date(query.from) });
    }
    if (query.until !== undefined) {
      builder.andWhere('event.occurredAt < :until', { until: new Date(query.until) });
    }
    if (query.cursor !== undefined) {
      const { id } = decodeCursor(query.cursor);
      if (!isUuid(id)) {
        throw invalidCursor();
      }
      builder.andWhere(
        `(event.occurredAt, event.id) <
           (SELECT last.occurred_at, last.id FROM audit_events last WHERE last.id = :lastId)`,
        { lastId: id },
      );
    }
    const rows = await builder
      .orderBy('event.occurredAt', 'DESC')
      .addOrderBy('event.id', 'DESC')
      .limit(pageLimit(query) + 1)
      .getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.occurredAt, id: row.id }),
      (row) => row,
    );
  }
}
