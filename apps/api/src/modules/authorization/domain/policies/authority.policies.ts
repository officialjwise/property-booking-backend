import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DenialReason, deny, firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { MandateResource } from '../resources';
import type { UserSubject } from '../subject';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type AuthorityAction =
  | 'mandate.grant'
  | 'mandate.read'
  | 'mandate.accept'
  | 'mandate.revise'
  | 'mandate.revoke'
  | 'commercial_terms.read'
  | 'commercial_terms.set'
  | 'authority.read';

const ADMINISTRATOR = [OrganizationRole.Administrator];
const MANDATE_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];
const TERMS_STAFF = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

/**
 * Authority over property: mandates (ORG-016 to ORG-023), an organization's
 * commercial terms (ORG-024 to ORG-028), and whether it may act on a
 * property. A mandate is visible to both parties and to nobody else; the
 * owner that granted it alone revises or revokes it, and the holder alone
 * accepts it. Nothing here is open to an impersonating support agent.
 */
export const AUTHORITY_POLICIES: AreaPolicies<AuthorityAction> = {
  'mandate.grant': (subject, granting) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, granting.id, ADMINISTRATOR),
    ),
  'mandate.read': (subject, mandate) =>
    staffOr(subject, MANDATE_READERS, () => partyOf(subject, mandate)),
  'mandate.accept': (subject, mandate) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => partyAdministrator(subject, mandate, mandate.receivingOrganizationId),
    ),
  'mandate.revise': (subject, mandate) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => partyAdministrator(subject, mandate, mandate.grantingOrganizationId),
    ),
  // ORG-017: the owner, at any time.
  'mandate.revoke': (subject, mandate) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => partyAdministrator(subject, mandate, mandate.grantingOrganizationId),
    ),
  'commercial_terms.read': (subject, organization) =>
    staffOr(subject, TERMS_STAFF, () =>
      holdsOrganizationRole(subject, organization.id, [
        OrganizationRole.Administrator,
        OrganizationRole.Finance,
      ]),
    ),
  'commercial_terms.set': (subject) =>
    firstDenial(
      () => holdsRole(subject, TERMS_STAFF),
      () => isNotImpersonated(subject),
    ),
  'authority.read': (subject, organization) => isMemberOf(subject, organization.id),
};

/** A member of either party sees the mandate; to anyone else it does not exist. */
function partyOf(subject: UserSubject, mandate: MandateResource): Decision {
  const granting = isMemberOf(subject, mandate.grantingOrganizationId);
  return granting.allowed ? granting : isMemberOf(subject, mandate.receivingOrganizationId);
}

/**
 * The administrator of the party that acts. A member of either party who is
 * not is refused openly, since they can see the mandate; anyone else is told
 * nothing exists.
 */
function partyAdministrator(
  subject: UserSubject,
  mandate: MandateResource,
  actingOrganizationId: string,
): Decision {
  const decision = holdsOrganizationRole(subject, actingOrganizationId, ADMINISTRATOR);
  if (decision.allowed || !decision.concealExistence) {
    return decision;
  }
  return partyOf(subject, mandate).allowed ? deny(DenialReason.NotPermitted) : decision;
}
