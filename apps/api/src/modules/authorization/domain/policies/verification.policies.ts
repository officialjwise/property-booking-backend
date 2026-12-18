import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type VerificationAction =
  | 'verification_case.open'
  | 'verification_case.read'
  | 'verification_case.submit'
  | 'verification_evidence.upload'
  | 'verification_evidence.list'
  | 'verification_queue.read'
  | 'verification_case.claim'
  | 'verification_case.decide'
  | 'verification_evidence.access';

/** Who decides: TRU-007 requires a person holding this role, never an automated path. */
const OFFICERS = [PlatformRole.VerificationOfficer];
const ADMINISTRATOR = [OrganizationRole.Administrator];

/**
 * Verification. TRU-001 to TRU-016, ADM-006 to ADM-010.
 *
 * An organization's administrators open and submit its cases and upload its
 * evidence; its members may follow them. Verification officers, and nobody
 * else on the platform, work the queue, decide, and reach evidence content.
 * Every other staff role, a moderator included, is refused all of it: to
 * them a case does not exist, and the evidence never does (INV-D7, SRS
 * section 3.1). An impersonating support agent can do none of it.
 */
export const VERIFICATION_POLICIES: AreaPolicies<VerificationAction> = {
  'verification_case.open': (subject, verificationCase) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, verificationCase.organizationId, ADMINISTRATOR),
    ),
  'verification_case.read': (subject, verificationCase) =>
    staffOr(subject, OFFICERS, () => isMemberOf(subject, verificationCase.organizationId)),
  'verification_case.submit': (subject, verificationCase) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, verificationCase.organizationId, ADMINISTRATOR),
    ),
  'verification_evidence.upload': (subject, verificationCase) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, verificationCase.organizationId, ADMINISTRATOR),
    ),
  // What was uploaded and how its scan went; never the content.
  // ADM-026: never while viewing the site as someone.
  'verification_evidence.list': (subject, verificationCase) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => staffOr(subject, OFFICERS, () => isMemberOf(subject, verificationCase.organizationId)),
    ),
  'verification_queue.read': (subject) => holdsRole(subject, OFFICERS),
  'verification_case.claim': (subject) =>
    firstDenial(
      () => holdsRole(subject, OFFICERS),
      () => isNotImpersonated(subject),
    ),
  // Holding the case's claim is checked by the use-case, which answers
  // QUEUE_ITEM_CLAIMED or VERIFICATION_STATE_INVALID rather than a bare 403.
  'verification_case.decide': (subject) =>
    firstDenial(
      () => holdsRole(subject, OFFICERS),
      () => isNotImpersonated(subject),
    ),
  'verification_evidence.access': (subject) =>
    firstDenial(
      () => holdsRole(subject, OFFICERS),
      () => isNotImpersonated(subject),
    ),
};
