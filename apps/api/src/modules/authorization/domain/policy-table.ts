import { ACCOUNT_POLICIES } from './policies/account.policies';
import { ANALYTICS_POLICIES } from './policies/analytics.policies';
import { ADVERTISING_POLICIES } from './policies/advertising.policies';
import { ADMINISTRATION_POLICIES } from './policies/administration.policies';
import { AUTHORITY_POLICIES } from './policies/authority.policies';
import { CATALOGUE_POLICIES } from './policies/catalogue.policies';
import { ENGAGEMENT_POLICIES } from './policies/engagement.policies';
import { FEE_POLICIES } from './policies/fee.policies';
import { FINANCE_POLICIES } from './policies/finance.policies';
import { MODERATION_POLICIES } from './policies/moderation.policies';
import { ORGANIZATION_POLICIES } from './policies/organization.policies';
import { PARTNER_POLICIES } from './policies/partner.policies';
import { PAYOUT_POLICIES } from './policies/payout.policies';
import { SEARCH_POLICIES } from './policies/search.policies';
import { SETTING_POLICIES } from './policies/setting.policies';
import { STAY_POLICIES } from './policies/stay.policies';
import { STOREFRONT_POLICIES } from './policies/storefront.policies';
import { SUBSCRIPTION_POLICIES } from './policies/subscription.policies';
import { SUPPORT_POLICIES } from './policies/support.policies';
import { VERIFICATION_POLICIES } from './policies/verification.policies';
import type { PolicyTable } from './policy';

/**
 * Every policy, composed from the area files. Adding an action without a
 * policy fails to compile here; adding an area is one more spread.
 */
export const POLICIES: PolicyTable = {
  ...ACCOUNT_POLICIES,
  ...ADMINISTRATION_POLICIES,
  ...SUPPORT_POLICIES,
  ...SETTING_POLICIES,
  ...ORGANIZATION_POLICIES,
  ...STOREFRONT_POLICIES,
  ...ADVERTISING_POLICIES,
  ...VERIFICATION_POLICIES,
  ...AUTHORITY_POLICIES,
  ...MODERATION_POLICIES,
  ...CATALOGUE_POLICIES,
  ...SEARCH_POLICIES,
  ...ENGAGEMENT_POLICIES,
  ...STAY_POLICIES,
  ...FINANCE_POLICIES,
  ...PAYOUT_POLICIES,
  ...FEE_POLICIES,
  ...SUBSCRIPTION_POLICIES,
  ...PARTNER_POLICIES,
  ...ANALYTICS_POLICIES,
};
