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
  | 'unit.archive'
  | 'listing.create'
  | 'listing.list'
  | 'listing.read'
  | 'listing.update'
  | 'listing.submit'
  | 'listing.publish'
  | 'listing.pause'
  | 'listing.withdraw'
  | 'listing.complete'
  | 'listing.archive'
  | 'listing_revision.list';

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
  // Listings (PROP-010 to PROP-024): the publishing organization's
  // administrators and agents act on them; its members and support read them.
  'listing.create': (subject, organization) => edit(subject, organization.id),
  'listing.list': (subject, organization) => read(subject, organization.id),
  'listing.read': (subject, listing) => read(subject, listing.organizationId),
  'listing.update': (subject, listing) => edit(subject, listing.organizationId),
  'listing.submit': (subject, listing) => edit(subject, listing.organizationId),
  'listing.publish': (subject, listing) => edit(subject, listing.organizationId),
  'listing.pause': (subject, listing) => edit(subject, listing.organizationId),
  'listing.withdraw': (subject, listing) => edit(subject, listing.organizationId),
  'listing.complete': (subject, listing) => edit(subject, listing.organizationId),
  'listing.archive': (subject, listing) => edit(subject, listing.organizationId),
  'listing_revision.list': (subject, listing) => read(subject, listing.organizationId),
};
