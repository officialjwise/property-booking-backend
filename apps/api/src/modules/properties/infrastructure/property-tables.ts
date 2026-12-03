import { TenantScopedRepository } from '@/modules/authorization/public';
import { PropertyEntity, PropertyImageEntity, UnitEntity } from './property.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries the caller's `OrganizationScope`. ORG-006, ADR-0008.
 */
export const PropertyTables = {
  properties: new TenantScopedRepository(PropertyEntity),
  units: new TenantScopedRepository(UnitEntity),
  images: new TenantScopedRepository(PropertyImageEntity),
} as const;
