import { Injectable } from '@nestjs/common';
import type { ModeratedContentType } from '@officialjwise/property-booking-contracts';
import { In, IsNull, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { ModerationTables } from '../infrastructure/moderation-tables';

/**
 * What public surfaces ask before they serve content (TRU-029): is it taken
 * down now. Read from `content_takedowns` at the moment of asking, so a
 * take-down is unavailable from the instant it commits and a restoration is
 * available again from the instant that commits, with nothing to expire or
 * invalidate. Direct links read it today (the public profile); public search
 * and partner feeds must read it, and react to `ModerationEvent`, when they
 * are built.
 */
@Injectable()
export class ModerationQueries {
  async isTakenDown(
    manager: EntityManager,
    contentType: ModeratedContentType,
    contentId: string,
  ): Promise<boolean> {
    return (
      (await ModerationTables.takedowns.count(manager, OrganizationScope.forSystem('public-read'), {
        contentType,
        contentId,
        restoredAt: IsNull(),
      })) > 0
    );
  }

  /** Which of `contentIds` are taken down now: for a surface serving many at once. */
  async takenDownAmong(
    manager: EntityManager,
    contentType: ModeratedContentType,
    contentIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (contentIds.length === 0) {
      return new Set();
    }
    const rows = await ModerationTables.takedowns.find(
      manager,
      OrganizationScope.forSystem('public-read'),
      { where: { contentType, contentId: In([...contentIds]), restoredAt: IsNull() } },
    );
    return new Set(rows.map((row) => row.contentId));
  }
}
