import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsRole, isNotImpersonated, isOwner, isOwnerActingInPerson } from './rules';

type SearchAction =
  | 'search_promotion.create'
  | 'search_promotion.list'
  | 'search_promotion.end'
  | 'saved_listing.list'
  | 'saved_listing.change';

/**
 * Paid placement is sold and ended by platform administrators only
 * (SEA-021, SEA-022). An organization cannot promote its own listing, so
 * nothing in an organization's hands changes another's ranking. Searching
 * itself is public and has no policy: it reads only what is already public.
 * A shortlist is its own person's, to read and to change (SEA-034).
 */
const PROMOTERS = [PlatformRole.Administrator];

export const SEARCH_POLICIES: AreaPolicies<SearchAction> = {
  'search_promotion.create': (subject) =>
    firstDenial(
      () => holdsRole(subject, PROMOTERS),
      () => isNotImpersonated(subject),
    ),
  'search_promotion.list': (subject) => holdsRole(subject, PROMOTERS),
  'search_promotion.end': (subject) =>
    firstDenial(
      () => holdsRole(subject, PROMOTERS),
      () => isNotImpersonated(subject),
    ),
  'saved_listing.list': (subject, user) => isOwner(subject, user.id),
  'saved_listing.change': (subject, user) => isOwnerActingInPerson(subject, user.id),
};
