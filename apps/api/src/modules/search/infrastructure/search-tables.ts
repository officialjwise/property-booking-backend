import { TenantScopedRepository } from '@/modules/authorization/public';
import { SearchDocumentEntity, SearchPromotionEntity } from './search.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries the caller's `OrganizationScope`. ORG-006, ADR-0008.
 */
export const SearchTables = {
  documents: new TenantScopedRepository(SearchDocumentEntity),
  promotions: new TenantScopedRepository(SearchPromotionEntity),
} as const;
