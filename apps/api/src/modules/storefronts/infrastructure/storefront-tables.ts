import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  StorefrontAssetEntity,
  StorefrontEntity,
  StorefrontRevisionEntity,
  StorefrontSlugEntity,
} from './storefront.entities';

/**
 * The only handles on this module's organization-owned tables. Each is
 * scoped: every query made through one carries the caller's
 * `OrganizationScope` (ADR-0008). The content standards belong to no
 * organization and are read through the entity manager.
 */
export const StorefrontTables = {
  storefronts: new TenantScopedRepository(StorefrontEntity),
  slugs: new TenantScopedRepository(StorefrontSlugEntity),
  assets: new TenantScopedRepository(StorefrontAssetEntity),
  revisions: new TenantScopedRepository(StorefrontRevisionEntity),
} as const;
