import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type AdvertisingAction =
  'ad_campaign.create' | 'ad_campaign.read' | 'ad_campaign.update' | 'ad_placement_rate.create';

/** Who commits the organization's money to advertising: its administrators. */
const ADVERTISERS = [OrganizationRole.Administrator];

/** Staff who see any organization's campaigns as it does: to run, bill or support them. */
const ADVERTISING_STAFF = [
  PlatformRole.Administrator,
  PlatformRole.FinanceOperator,
  PlatformRole.SupportAgent,
];

/**
 * Advertising (ADS-008 to ADS-017).
 *
 * - An organization's administrators create and change its campaigns, in
 *   person: each commits its money.
 * - Its members see its campaigns, their delivery, spend and bills; nobody
 *   outside it does, so no advertiser sees another's (ADS-016). Platform
 *   administrators, finance and support see any organization's.
 * - Platform administrators price the slots, in person (ADS-010).
 *
 * Serving a promoted listing and counting a click need no action: they are
 * public, and decided by the campaign's own row.
 */
export const ADVERTISING_POLICIES: AreaPolicies<AdvertisingAction> = {
  'ad_campaign.create': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, ADVERTISERS),
      () => isNotImpersonated(subject),
    ),
  'ad_campaign.read': (subject, organization) =>
    staffOr(subject, ADVERTISING_STAFF, () => isMemberOf(subject, organization.id)),
  'ad_campaign.update': (subject, organization) =>
    firstDenial(
      () => holdsOrganizationRole(subject, organization.id, ADVERTISERS),
      () => isNotImpersonated(subject),
    ),
  'ad_placement_rate.create': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
};
