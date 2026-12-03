import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  ViewingAssignmentEntity,
  ViewingEntity,
  ViewingSettingsEntity,
  ViewingTravelEventEntity,
} from './viewing.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries an `OrganizationScope`. ORG-006, ADR-0008.
 */
export const ViewingTables = {
  settings: new TenantScopedRepository(ViewingSettingsEntity),
  viewings: new TenantScopedRepository(ViewingEntity),
  assignments: new TenantScopedRepository(ViewingAssignmentEntity),
  travel: new TenantScopedRepository(ViewingTravelEventEntity),
} as const;
