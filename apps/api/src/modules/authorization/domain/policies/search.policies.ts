import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsRole, isNotImpersonated } from './rules';

type SearchAction = 'search_promotion.create' | 'search_promotion.list' | 'search_promotion.end';

/**
 * Paid placement is sold and ended by platform administrators only
 * (SEA-021, SEA-022). An organization cannot promote its own listing, so
 * nothing in an organization's hands changes another's ranking. Searching
 * itself is public and has no policy: it reads only what is already public.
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
};
