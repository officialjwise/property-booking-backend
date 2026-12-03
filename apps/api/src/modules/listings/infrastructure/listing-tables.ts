import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  ListingAddressReleaseEntity,
  ListingEntity,
  ListingPublicationEntity,
  ListingReviewEntity,
  ListingRevisionEntity,
} from './listing.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries the caller's `OrganizationScope`. ORG-006, ADR-0008.
 */
export const ListingTables = {
  listings: new TenantScopedRepository(ListingEntity),
  publications: new TenantScopedRepository(ListingPublicationEntity),
  revisions: new TenantScopedRepository(ListingRevisionEntity),
  reviews: new TenantScopedRepository(ListingReviewEntity),
  releases: new TenantScopedRepository(ListingAddressReleaseEntity),
} as const;
