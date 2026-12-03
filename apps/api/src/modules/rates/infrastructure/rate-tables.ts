import { TenantScopedRepository } from '@/modules/authorization/public';
import { AvailabilityDayEntity, CancellationPolicyEntity, RatePlanEntity } from './rate.entities';

/**
 * The only handles on this module's organization-owned tables. Each is
 * scoped: every query made through one carries an `OrganizationScope`.
 * ORG-006, ADR-0008. Tax rules are the platform's and carry no organization.
 */
export const RateTables = {
  policies: new TenantScopedRepository(CancellationPolicyEntity),
  ratePlans: new TenantScopedRepository(RatePlanEntity),
  availability: new TenantScopedRepository(AvailabilityDayEntity),
} as const;
