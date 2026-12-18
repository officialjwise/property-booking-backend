import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, isNotImpersonated, staffOr } from './rules';

type PayoutAction = 'payout_beneficiary.read' | 'payout_beneficiary.set';

/** Staff who pay organizations out, and so must see where the money goes. */
const FINANCE = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

/**
 * PAY-049: where an organization's payouts go. Its administrators and its
 * finance members read the details; only an administrator, in person and
 * freshly re-authenticated (`STEP_UP_ACTIONS`), changes them. Platform
 * finance staff read them and never change them: the organization says
 * where its money goes.
 */
export const PAYOUT_POLICIES: AreaPolicies<PayoutAction> = {
  // ADM-026: where money goes is not read while viewing the site as someone.
  'payout_beneficiary.read': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        staffOr(subject, FINANCE, () =>
          holdsOrganizationRole(subject, organization.id, [
            OrganizationRole.Administrator,
            OrganizationRole.Finance,
          ]),
        ),
    ),
  'payout_beneficiary.set': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, organization.id, [OrganizationRole.Administrator]),
    ),
};
