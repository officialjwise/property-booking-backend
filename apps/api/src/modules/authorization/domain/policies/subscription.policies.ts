import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type SubscriptionAction =
  | 'subscription_plan.manage'
  | 'subscription.read'
  | 'subscription.manage'
  | 'subscription_invoice.pay';

/** Who commits the organization to a monthly charge: its administrators. */
const SUBSCRIBERS = [OrganizationRole.Administrator];

/** Who pays the organization's bills: its administrators and finance members. */
const PAYERS = [OrganizationRole.Administrator, OrganizationRole.Finance];

/** Staff who see any organization's subscription: finance for the money, support for a complaint. */
const SUBSCRIPTION_STAFF = [
  PlatformRole.Administrator,
  PlatformRole.FinanceOperator,
  PlatformRole.SupportAgent,
];

/**
 * Subscriptions (ADS-020 to ADS-026).
 *
 * - Platform administrators create plans and publish their versions, in
 *   person and freshly re-authenticated (`STEP_UP_ACTIONS`). Anyone reads
 *   the plans on offer, so that has no action.
 * - An organization's administrators subscribe, cancel and change its
 *   plan, in person: each commits its money. Its administrators and finance
 *   members pay its invoices, in person.
 * - Its members see its subscription, entitlements and invoices; so do
 *   platform administrators, finance and support. Nobody else does.
 */
export const SUBSCRIPTION_POLICIES: AreaPolicies<SubscriptionAction> = {
  'subscription_plan.manage': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  'subscription.read': (subject, organization) =>
    staffOr(subject, SUBSCRIPTION_STAFF, () => isMemberOf(subject, organization.id)),
  'subscription.manage': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, SUBSCRIBERS),
      () => isNotImpersonated(subject),
    ),
  'subscription_invoice.pay': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, PAYERS),
      () => isNotImpersonated(subject),
    ),
};
