import { AppealStatus, FlagStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { waitingSince, type WaitingFigures } from '@/common/database/figures';
import { OrganizationScope } from '@/modules/authorization/public';
import { ModerationTables } from '../infrastructure/moderation-tables';

/** The flags no moderator has decided, claimed or not, for the staff overview (ADM-008). */
export function moderationWaiting(manager: EntityManager): Promise<WaitingFigures> {
  return waitingSince(
    ModerationTables.flags
      .createQueryBuilder(manager, OrganizationScope.forSystem('staff-overview'), 'flag')
      .andWhere('flag.status = :open', { open: FlagStatus.Open }),
    'flag',
    'firstReportedAt',
  );
}

/** Every appeal awaiting a decision, whoever may take it. */
export function appealsWaiting(manager: EntityManager): Promise<WaitingFigures> {
  return waitingSince(
    ModerationTables.appeals
      .createQueryBuilder(manager, OrganizationScope.forSystem('staff-overview'), 'appeal')
      .andWhere('appeal.status = :pending', { pending: AppealStatus.Pending }),
    'appeal',
    'createdAt',
  );
}
