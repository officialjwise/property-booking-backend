import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsRole, isNotImpersonated } from './rules';

type PartnerAction = 'partner.manage' | 'partner.read';

/**
 * Partners (PRT-001 to PRT-007, PRT-024).
 *
 * - Platform administrators register partners, record their contracts and
 *   limits, approve their scopes, and issue and revoke their credentials:
 *   in person and freshly re-authenticated (`STEP_UP_ACTIONS`), and every
 *   change audited (PRT-006).
 * - Platform administrators read the registry, the credentials (never a
 *   secret), the access log and the channel adapters' state.
 * - Nobody else does: an organization has no partner, and a partner reads
 *   only its feed, with its own key, never through these routes.
 */
export const PARTNER_POLICIES: AreaPolicies<PartnerAction> = {
  'partner.manage': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  'partner.read': (subject) => holdsRole(subject, [PlatformRole.Administrator]),
};
