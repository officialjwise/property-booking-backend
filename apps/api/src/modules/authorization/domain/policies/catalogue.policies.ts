import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { UserSubject } from '../subject';
import { holdsOrganizationRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type CatalogueAction =
  | 'property.create'
  | 'property.list'
  | 'property.read'
  | 'property.update'
  | 'property.archive'
  | 'unit.create'
  | 'unit.list'
  | 'unit.read'
  | 'unit.update'
  | 'unit.archive';

/** Members who describe the organization's stock. */
const EDITORS = [OrganizationRole.Administrator, OrganizationRole.Agent];

/**
 * Staff who may read any organization's stock. Not moderators: a property
 * carries its precise location and, for land, its title reference, and a
 * moderator reads neither (SRS 3.1, INV-D7).
 */
const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

function edit(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => isNotImpersonated(subject),
    () => holdsOrganizationRole(subject, organizationId, EDITORS),
  );
}

function read(subject: UserSubject, organizationId: string): Decision {
  return staffOr(subject, STAFF_READERS, () => isMemberOf(subject, organizationId));
}

/**
 * Properties and units (PROP-001 to PROP-009). The organization's
 * administrators and agents describe its stock; any member reads it. Only an
 * administrator archives a property, because that withdraws its listings.
 * An outsider is told nothing exists; nothing is written while impersonating.
 */
export const CATALOGUE_POLICIES: AreaPolicies<CatalogueAction> = {
  'property.create': (subject, organization) => edit(subject, organization.id),
  'property.list': (subject, organization) => read(subject, organization.id),
  'property.read': (subject, property) => read(subject, property.organizationId),
  'property.update': (subject, property) => edit(subject, property.organizationId),
  'property.archive': (subject, property) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () =>
        holdsOrganizationRole(subject, property.organizationId, [OrganizationRole.Administrator]),
    ),
  'unit.create': (subject, property) => edit(subject, property.organizationId),
  'unit.list': (subject, property) => read(subject, property.organizationId),
  'unit.read': (subject, unit) => read(subject, unit.organizationId),
  'unit.update': (subject, unit) => edit(subject, unit.organizationId),
  'unit.archive': (subject, unit) => edit(subject, unit.organizationId),
};
