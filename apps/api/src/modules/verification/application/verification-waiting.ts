import { VerificationStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { waitingSince, type WaitingFigures } from '@/common/database/figures';
import { OrganizationScope } from '@/modules/authorization/public';
import { VerificationTables } from '../infrastructure/verification-tables';

/** The cases no officer has decided, claimed or not, for the staff overview (ADM-008). */
export function verificationWaiting(manager: EntityManager): Promise<WaitingFigures> {
  return waitingSince(
    VerificationTables.cases
      .createQueryBuilder(manager, OrganizationScope.forSystem('staff-overview'), 'waitingCase')
      .andWhere('waitingCase.status IN (:...undecided)', {
        undecided: [VerificationStatus.Submitted, VerificationStatus.InReview],
      }),
    'waitingCase',
    'submittedAt',
  );
}
