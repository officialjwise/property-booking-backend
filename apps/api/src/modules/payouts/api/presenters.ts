import {
  asIsoDateTime,
  type PayoutBeneficiaryView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { BeneficiaryStanding } from '../application/beneficiaries';

/** The account number is never here: the platform does not have it. */
export function presentBeneficiary({
  beneficiary,
  verified,
}: BeneficiaryStanding): PayoutBeneficiaryView {
  return {
    organizationId: beneficiary.organizationId as Uuid,
    version: beneficiary.version,
    method: beneficiary.method,
    accountHolder: beneficiary.accountHolder,
    institutionCode: beneficiary.institutionCode,
    accountEnding: beneficiary.accountEnding,
    createdAt: asIsoDateTime(beneficiary.createdAt),
    payoutsSuspended: !verified,
  };
}
