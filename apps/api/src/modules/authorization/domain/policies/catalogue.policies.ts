import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { UserSubject } from '../subject';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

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
  | 'listing_revision.list'
  | 'media.create'
  | 'media.upload'
  | 'media.list'
  | 'media.remove'
  | 'listing_review_queue.read'
  | 'listing_review.claim'
  | 'listing_review.decide';

/** Who reviews a listing before it is public. */
const MODERATORS = [PlatformRole.Moderator];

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
 * A property's record carries its precise address and coordinates, which
 * nobody reads while viewing the site as someone (ADM-026). Staff read it in
 * their own right. Someone outside the organization is still told nothing
 * exists, before the refusal could say otherwise.
 */
function readProperty(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => read(subject, organizationId),
    () => isNotImpersonated(subject),
  );
}

/**
 * Properties and units (PROP-001 to PROP-009). The organization's
 * administrators and agents describe its stock; any member reads it. Only an
 * administrator archives a property, because that withdraws its listings.
 * An outsider is told nothing exists; nothing is written while impersonating.
 */
export const CATALOGUE_POLICIES: AreaPolicies<CatalogueAction> = {
  'property.create': (subject, organization) => edit(subject, organization.id),
  'property.list': (subject, organization) => readProperty(subject, organization.id),
  'property.read': (subject, property) => readProperty(subject, property.organizationId),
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
  // Media (PROP-025 to PROP-033): the listing organization's administrators
  // and agents add, upload and remove it; its members and support see it.
  'media.create': (subject, listing) => edit(subject, listing.organizationId),
  'media.upload': (subject, media) => edit(subject, media.organizationId),
  'media.list': (subject, listing) => read(subject, listing.organizationId),
  'media.remove': (subject, media) => edit(subject, media.organizationId),
  // Listing reviews (PROP-015, gate condition 7): moderators, and nobody
  // while impersonating. Holding the review's claim is checked by the
  // use-case, which answers QUEUE_ITEM_CLAIMED rather than a bare 403.
  'listing_review_queue.read': (subject) => holdsRole(subject, MODERATORS),
  'listing_review.claim': (subject) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
    ),
  'listing_review.decide': (subject) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
    ),
};
