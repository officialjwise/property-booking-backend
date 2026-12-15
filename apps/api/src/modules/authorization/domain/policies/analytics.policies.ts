import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, holdsRole } from './rules';

type AnalyticsAction = 'organization_analytics.read' | 'platform_revenue.read';

/**
 * Analytics (ANL-014, ANL-015, ANL-019).
 *
 * - An organization's administrators see the whole organization's figures,
 *   and nobody else does: not its other members, not another organization,
 *   not platform staff through this route. An agent's own view (ANL-015) is
 *   not built.
 * - The platform's revenue, from the ledger: platform administrators and
 *   finance.
 */
export const ANALYTICS_POLICIES: AreaPolicies<AnalyticsAction> = {
  'organization_analytics.read': (subject, organization) =>
    holdsOrganizationRole(subject, organization.id, [OrganizationRole.Administrator]),
  'platform_revenue.read': (subject) =>
    holdsRole(subject, [PlatformRole.Administrator, PlatformRole.FinanceOperator]),
};
