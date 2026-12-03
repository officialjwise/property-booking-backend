import { TenantScopedRepository } from '@/modules/authorization/public';
import { MediaItemEntity, MediaVariantEntity } from './media.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries the caller's `OrganizationScope`. ORG-006, ADR-0008.
 */
export const MediaTables = {
  items: new TenantScopedRepository(MediaItemEntity),
  variants: new TenantScopedRepository(MediaVariantEntity),
} as const;
