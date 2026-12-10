import { TenantScopedRepository } from '@/modules/authorization/public';
import { PayoutBeneficiaryEntity } from './payout.entities';

/** The only handle on this module's organization-owned table. ORG-006, ADR-0008. */
export const PayoutTables = {
  beneficiaries: new TenantScopedRepository(PayoutBeneficiaryEntity),
} as const;
