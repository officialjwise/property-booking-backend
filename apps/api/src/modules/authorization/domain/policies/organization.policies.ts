import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DenialReason, allow, deny, firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import {
  holdsOrganizationRole,
  holdsRole,
  isMemberOf,
  isNotImpersonated,
  isOwner,
  isOwnerActingInPerson,
  staffOr,
} from './rules';

type OrganizationAction =
  | 'organization.create'
  | 'organization.read'
  | 'organization.notices.read'
  | 'organization.suspend'
  | 'organization.reinstate'
  | 'organization.close'
  | 'membership.list'
  | 'membership.change_role'
  | 'membership.remove'
  | 'invitation.create'
  | 'invitation.revoke'
  | 'invitation.list_own'
  | 'invitation.accept'
  | 'agent_profile.write'
  | 'branch.create'
  | 'branch.list'
  | 'organization_logo.update'
  | 'organization_logo.remove';

const ADMINISTRATOR = [OrganizationRole.Administrator];
/** Staff who may look at any organization: to support it, verify it or police it. */
const ORGANIZATION_READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.VerificationOfficer,
];
/** Staff who may suspend and reinstate an organization, as they may an account. */
const ORGANIZATION_ENFORCERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/**
 * Organizations, their members and their profiles. ORG-001 to ORG-015.
 *
 * An organization's resources are its members' business. To anyone else they
 * do not exist (`404`), unless the caller is platform staff with a reason to
 * look. Inside the organization, the administrator role governs membership,
 * invitations and branches; every member may read. Nothing here can be done
 * by an impersonating support agent.
 *
 * Organization roles govern organization resources only. They give no power
 * over a member's personal account, which stays in the account area.
 */
export const ORGANIZATION_POLICIES: AreaPolicies<OrganizationAction> = {
  'organization.create': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'organization.read': (subject, organization) =>
    staffOr(subject, ORGANIZATION_READERS, () => isMemberOf(subject, organization.id)),
  'organization.notices.read': (subject, organization) => isMemberOf(subject, organization.id),
  'organization.suspend': (subject) =>
    firstDenial(
      () => holdsRole(subject, ORGANIZATION_ENFORCERS),
      () => isNotImpersonated(subject),
    ),
  'organization.reinstate': (subject) =>
    firstDenial(
      () => holdsRole(subject, ORGANIZATION_ENFORCERS),
      () => isNotImpersonated(subject),
    ),
  // Final, so administrators only.
  'organization.close': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  'membership.list': (subject, organization) =>
    staffOr(subject, ORGANIZATION_READERS, () => isMemberOf(subject, organization.id)),
  'membership.change_role': (subject, membership) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        staffOr(subject, [PlatformRole.Administrator], () =>
          holdsOrganizationRole(subject, membership.organizationId, ADMINISTRATOR),
        ),
    ),
  // ORG-012. Any member may leave; administrators remove others; staff who
  // police organizations may remove anyone. ORG-011 is the use-case's.
  'membership.remove': (subject, membership) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        subject.userId === membership.userId
          ? isMemberOf(subject, membership.organizationId)
          : staffOr(subject, ORGANIZATION_ENFORCERS, () =>
              holdsOrganizationRole(subject, membership.organizationId, ADMINISTRATOR),
            ),
    ),
  'invitation.create': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, organization.id, ADMINISTRATOR),
    ),
  'invitation.revoke': (subject, invitation) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, invitation.organizationId, ADMINISTRATOR),
    ),
  'invitation.list_own': (subject, user) => isOwner(subject, user.id),
  // An invitation addressed to someone else does not exist, as far as the
  // caller can tell.
  'invitation.accept': (subject, invitation) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        invitation.isAddressedToSubject
          ? allow()
          : deny(DenialReason.NotPermitted, { conceal: true }),
    ),
  // An agent keeps their own licence details; an administrator keeps anyone's.
  'agent_profile.write': (subject, profile) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        subject.userId === profile.userId
          ? isMemberOf(subject, profile.organizationId)
          : holdsOrganizationRole(subject, profile.organizationId, ADMINISTRATOR),
    ),
  'branch.create': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, organization.id, ADMINISTRATOR),
    ),
  'branch.list': (subject, organization) =>
    staffOr(subject, ORGANIZATION_READERS, () => isMemberOf(subject, organization.id)),
  // The organization's own face to the public: its administrators set it.
  'organization_logo.update': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, organization.id, ADMINISTRATOR),
    ),
  'organization_logo.remove': (subject, organization) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, organization.id, ADMINISTRATOR),
    ),
};
