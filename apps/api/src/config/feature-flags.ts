import { FeatureFlag } from '@officialjwise/property-booking-contracts';
import type { AppConfig } from './app-config';

/** A `FEATURE_*` variable, and what it set in the configuration. */
export interface FeatureFlagEnvironment {
  readonly variable: string;
  readonly enabled: (config: AppConfig) => boolean;
}

/**
 * Each feature flag's variable and its value in the configuration, for the
 * back office's list of flags (ADM-030). Reporting a flag decides nothing:
 * whatever acts on one reads `config.features`, or a runtime switch through
 * the settings module, itself. Kept here, beside the schema that reads the
 * variables, so a flag nothing may act on (ADS-019) is still named only in
 * the configuration.
 */
export const FEATURE_FLAG_ENVIRONMENT: Readonly<Record<FeatureFlag, FeatureFlagEnvironment>> = {
  [FeatureFlag.LiveTracking]: {
    variable: 'FEATURE_LIVE_TRACKING',
    enabled: (config) => config.features.liveTracking,
  },
  [FeatureFlag.Payments]: {
    variable: 'FEATURE_PAYMENTS',
    enabled: (config) => config.features.payments,
  },
  [FeatureFlag.GuestPayments]: {
    variable: 'FEATURE_GUEST_PAYMENTS',
    enabled: (config) => config.features.guestPayments,
  },
  [FeatureFlag.PartnerFeed]: {
    variable: 'FEATURE_PARTNER_FEED',
    enabled: (config) => config.features.partnerFeed,
  },
  [FeatureFlag.ChannelSync]: {
    variable: 'FEATURE_CHANNEL_SYNC',
    enabled: (config) => config.features.channelSync,
  },
  [FeatureFlag.ReferralTracking]: {
    variable: 'FEATURE_REFERRAL_TRACKING',
    enabled: (config) => config.features.referralTracking,
  },
  [FeatureFlag.ThirdPartyAdTracking]: {
    variable: 'FEATURE_THIRD_PARTY_AD_TRACKING',
    enabled: (config) => config.features.thirdPartyAdTracking,
  },
};
