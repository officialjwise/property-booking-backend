import {
  FeatureFlag,
  SettingCategory,
  SettingKey,
  SettingKind,
} from '@officialjwise/property-booking-contracts';
import type { AppConfig } from '@/config/app-config';
import { FEATURE_FLAG_ENVIRONMENT } from '@/config/feature-flags';

/** The features a runtime switch can turn off, by their name in `AppConfig['features']`. */
export type SwitchableFeature = 'referralTracking' | 'partnerFeed' | 'channelSync';

/** A whole number the platform reads, in its unit. */
export interface NumberSettingDefinition {
  readonly key: SettingKey;
  readonly kind: typeof SettingKind.Number;
  readonly category: SettingCategory;
  readonly description: string;
  readonly unit: string;
  readonly minimum: number;
  readonly maximum: number;
  /** Whether `null`, no limit, is a value it takes. */
  readonly nullable: boolean;
  /** The environment variable its value comes from until it is changed. */
  readonly variable: string;
  readonly environment: (config: AppConfig) => number | null;
}

/** A runtime switch that turns a feature off, and never on. */
export interface SwitchSettingDefinition {
  readonly key: SettingKey;
  readonly kind: typeof SettingKind.FeatureSwitch;
  readonly category: SettingCategory;
  readonly description: string;
  readonly feature: SwitchableFeature;
}

export type SettingDefinition = NumberSettingDefinition | SwitchSettingDefinition;

/**
 * ADM-032: a change to one of these needs a second administrator. Every
 * change, either way: switching a feature off included.
 */
const TWO_PERSON_CATEGORIES: ReadonlySet<SettingCategory> = new Set([
  SettingCategory.Money,
  SettingCategory.Retention,
  SettingCategory.LegalCompliance,
]);

export function needsSecondPerson(definition: SettingDefinition): boolean {
  return TWO_PERSON_CATEGORIES.has(definition.category);
}

/**
 * Every setting changed without a deployment (ADM-028), in the order the
 * back office lists them. The database's `pmtp_setting_value_valid` holds the
 * same keys and ranges, and `catalogue.spec.ts` holds the two
 * together. Adding one is a migration as well as a line here.
 */
export const SETTINGS: readonly SettingDefinition[] = [
  {
    key: SettingKey.ReservationResponseHours,
    kind: SettingKind.Number,
    category: SettingCategory.Operations,
    description:
      'How long the listing organization has to answer a reservation request before it expires and its nights go back (BOOK-045). Applies to requests made after the change.',
    unit: 'hours',
    minimum: 1,
    maximum: 168,
    nullable: false,
    variable: 'RESERVATION_RESPONSE_HOURS',
    environment: (config) => config.domain.reservationResponseSeconds / 3_600,
  },
  {
    key: SettingKey.BookingHoldTtlSeconds,
    kind: SettingKind.Number,
    category: SettingCategory.Operations,
    description:
      'How long a held stay keeps its nights before the hold lapses. Applies to holds made after the change.',
    unit: 'seconds',
    minimum: 60,
    maximum: 3_600,
    nullable: false,
    variable: 'BOOKING_HOLD_TTL_SECONDS',
    environment: (config) => config.domain.holdTtlSeconds,
  },
  {
    key: SettingKey.BookingHoldLimitPerGuest,
    kind: SettingKind.Number,
    category: SettingCategory.Operations,
    description:
      'The most holds one guest may have at once, so nobody floods inventory (BOOK-014). Lowering it ends no hold.',
    unit: 'holds',
    minimum: 1,
    maximum: 20,
    nullable: false,
    variable: 'BOOKING_HOLD_LIMIT',
    environment: (config) => config.domain.holdLimitPerGuest,
  },
  {
    key: SettingKey.LeadFirstResponseMinutes,
    kind: SettingKind.Number,
    category: SettingCategory.Operations,
    description:
      'When a new lead is due its first response, for an organization that set no time of its own. Applies to leads that arrive after the change.',
    unit: 'minutes',
    minimum: 5,
    maximum: 10_080,
    nullable: false,
    variable: 'LEAD_FIRST_RESPONSE_MINUTES',
    environment: (config) => config.leads.firstResponseMinutes,
  },
  {
    key: SettingKey.SearchPromotedMaxPercent,
    kind: SettingKind.Number,
    category: SettingCategory.Money,
    description:
      'The most of a search page that promoted listings, the platform’s and advertisers’, may take (SEA-022, ADS-012). Zero shows none.',
    unit: 'percent',
    minimum: 0,
    maximum: 50,
    nullable: false,
    variable: 'SEARCH_PROMOTED_MAX_PERCENT',
    environment: (config) => config.search.promotedMaxPercent,
  },
  {
    key: SettingKey.SubscriptionBaselineStaffSeats,
    kind: SettingKind.Number,
    category: SettingCategory.Money,
    description:
      'The staff seats an organization holds with no subscription that grants more (ADS-020). No limit when null. Lowering it removes nobody; it stops new invitations past it.',
    unit: 'seats',
    minimum: 1,
    maximum: 100_000,
    nullable: true,
    variable: 'SUBSCRIPTION_BASELINE_STAFF_SEATS',
    environment: (config) => config.fees.baselineStaffSeats,
  },
  {
    key: SettingKey.TrackingRawRetentionHours,
    kind: SettingKind.Number,
    category: SettingCategory.Retention,
    description:
      'How long a viewing’s raw positions are kept after its session ends, before they are deleted. Twenty-four hours at most (TRK-037).',
    unit: 'hours',
    minimum: 1,
    maximum: 24,
    nullable: false,
    variable: 'TRACKING_RAW_RETENTION_HOURS',
    environment: (config) => config.domain.trackingRawRetentionHours,
  },
  {
    key: SettingKey.ReferralTrackingSwitch,
    kind: SettingKind.FeatureSwitch,
    category: SettingCategory.LegalCompliance,
    description:
      'Turns referral arrivals, claims, attribution and the referral report off (PRT-015 to PRT-020). It never turns them on: only FEATURE_REFERRAL_TRACKING does.',
    feature: 'referralTracking',
  },
  {
    key: SettingKey.PartnerFeedSwitch,
    kind: SettingKind.FeatureSwitch,
    category: SettingCategory.LegalCompliance,
    description:
      'Turns the partner feed off for every partner, and its sync job with it (PRT-005). It never turns it on: only FEATURE_PARTNER_FEED does.',
    feature: 'partnerFeed',
  },
  {
    key: SettingKey.ChannelSyncSwitch,
    kind: SettingKind.FeatureSwitch,
    category: SettingCategory.LegalCompliance,
    description:
      'Turns channel sync off (PRT-023). Nothing is built behind it yet. It never turns it on: only FEATURE_CHANNEL_SYNC does.',
    feature: 'channelSync',
  },
];

const BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTINGS.map((definition) => [definition.key, definition]),
);

export function settingDefinition(key: string): SettingDefinition | undefined {
  return BY_KEY.get(key);
}

export const SWITCH_KEYS: Readonly<Record<SwitchableFeature, SettingKey>> = {
  referralTracking: SettingKey.ReferralTrackingSwitch,
  partnerFeed: SettingKey.PartnerFeedSwitch,
  channelSync: SettingKey.ChannelSyncSwitch,
};

/** A `FEATURE_*` the API reads (ADM-030). */
export interface FeatureFlagDefinition {
  readonly flag: FeatureFlag;
  readonly variable: string;
  readonly description: string;
  readonly gate: string | null;
  /** Whether `env.schema.ts` refuses production to start with it on; `catalogue.spec.ts` checks. */
  readonly refusedInProduction: boolean;
  readonly environment: (config: AppConfig) => boolean;
  /** The runtime switch that turns it off, or `null` when only a deployment changes it. */
  readonly switchable: SwitchableFeature | null;
}

/**
 * Every `FEATURE_*`, each off unless its environment variable turns it on.
 * Live tracking, payments, guest payments and third-party ad tracking have
 * no runtime switch: turning live tracking off must end every live session
 * (INV-C), and the payment flags drive the fee pause clock, so each is a
 * deployment's decision alone.
 */
export const FEATURE_FLAGS: readonly FeatureFlagDefinition[] = [
  {
    flag: FeatureFlag.LiveTracking,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.LiveTracking].variable,
    description: 'Consented live tracking for physical viewings (TRK).',
    gate: 'GATE-DPIA',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.LiveTracking].enabled,
    switchable: null,
  },
  {
    flag: FeatureFlag.Payments,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.Payments].variable,
    description:
      'Collecting listing fees, subscriptions and advertising through the payment port (ADR-0010).',
    gate: 'GATE-PSP',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.Payments].enabled,
    switchable: null,
  },
  {
    flag: FeatureFlag.GuestPayments,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.GuestPayments].variable,
    description:
      'The dormant path on which guests pay for stays. Guests reserve for free (ADR-0010); production never allows it.',
    gate: null,
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.GuestPayments].enabled,
    switchable: null,
  },
  {
    flag: FeatureFlag.PartnerFeed,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.PartnerFeed].variable,
    description: 'The partner feed and its sync job (PRT-005).',
    gate: 'GATE-PARTNER',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.PartnerFeed].enabled,
    switchable: 'partnerFeed',
  },
  {
    flag: FeatureFlag.ChannelSync,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ChannelSync].variable,
    description: 'Channel sync with marketplaces (PRT-023). No adapter exists.',
    gate: 'GATE-PARTNER',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ChannelSync].enabled,
    switchable: 'channelSync',
  },
  {
    flag: FeatureFlag.ReferralTracking,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ReferralTracking].variable,
    description: 'Referral arrivals, claims and attribution (PRT-015 to PRT-020).',
    gate: 'GATE-DPIA',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ReferralTracking].enabled,
    switchable: 'referralTracking',
  },
  {
    flag: FeatureFlag.ThirdPartyAdTracking,
    variable: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ThirdPartyAdTracking].variable,
    description:
      'A third-party advertising network, tracker or pixel (ADS-019). None is built, and nothing reads it.',
    gate: 'GATE-DPIA',
    refusedInProduction: true,
    environment: FEATURE_FLAG_ENVIRONMENT[FeatureFlag.ThirdPartyAdTracking].enabled,
    switchable: null,
  },
];
