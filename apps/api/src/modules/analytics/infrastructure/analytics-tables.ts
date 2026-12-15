import { TenantScopedRepository } from '@/modules/authorization/public';
import { AnalyticsEventEntity } from './analytics.entities';

/**
 * The only handle on analytics events. Every read and write carries an
 * `OrganizationScope`, as a transactional read does (ANL-019, ORG-006,
 * ADR-0008): an organization's figures are counted from its own events and
 * no others.
 */
export const AnalyticsTables = {
  events: new TenantScopedRepository(AnalyticsEventEntity),
} as const;
