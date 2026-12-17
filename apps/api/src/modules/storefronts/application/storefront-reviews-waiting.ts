import { StorefrontRevisionStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { waitingSince, type WaitingFigures } from '@/common/database/figures';
import { OrganizationScope } from '@/modules/authorization/public';
import { StorefrontTables } from '../infrastructure/storefront-tables';

/** The storefront revisions no moderator has decided, for the staff overview (ADM-008). */
export function storefrontReviewsWaiting(manager: EntityManager): Promise<WaitingFigures> {
  return waitingSince(
    StorefrontTables.revisions
      .createQueryBuilder(manager, OrganizationScope.forSystem('staff-overview'), 'revision')
      .andWhere('revision.status = :submitted', { submitted: StorefrontRevisionStatus.Submitted }),
    'revision',
    'submittedAt',
  );
}
