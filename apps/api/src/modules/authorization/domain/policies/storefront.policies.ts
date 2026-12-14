import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type StorefrontAction =
  | 'storefront.create'
  | 'storefront.update'
  | 'storefront.read'
  | 'storefront_review_queue.read'
  | 'storefront_review.decide'
  | 'storefront_content_standard.create';

/** Who speaks for the organization in public: its administrators. */
const PUBLISHERS = [OrganizationRole.Administrator];

/** Staff who see any organization's storefront as it does: to moderate, support or run it. */
const STOREFRONT_STAFF = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.Moderator,
];

/** Who reviews a storefront's content before it is public. */
const MODERATORS = [PlatformRole.Moderator];

/**
 * Storefronts (ADS-001 to ADS-006).
 *
 * - The organization's administrators create its storefront, change its slug,
 *   upload its branding and submit its content, in person.
 * - Any member, and moderators and support, see whether it is live and why not.
 * - Moderators review content before it is public, in person.
 * - Platform administrators add a content standard version, in person: it is
 *   counsel's wording (ADS-006, `[GATE-LEGAL]`).
 *
 * Reading a live storefront needs no action: it is public.
 */
export const STOREFRONT_POLICIES: AreaPolicies<StorefrontAction> = {
  'storefront.create': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, PUBLISHERS),
      () => isNotImpersonated(subject),
    ),
  'storefront.update': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, PUBLISHERS),
      () => isNotImpersonated(subject),
    ),
  'storefront.read': (subject, organization) =>
    staffOr(subject, STOREFRONT_STAFF, () => isMemberOf(subject, organization.id)),
  'storefront_review_queue.read': (subject) => holdsRole(subject, MODERATORS),
  'storefront_review.decide': (subject) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
    ),
  'storefront_content_standard.create': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
};
