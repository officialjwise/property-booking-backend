import type { IsoDateTime, Uuid } from './common/branded';
import type { CursorPageQuery } from './common/pagination';

/* ----------------------------------------------------------------- settings */

/**
 * ADM-028, ADM-030: what may be changed without a deployment. Each has its
 * value from the environment until an administrator changes it, and can be
 * set back to follow the environment at any time.
 */
export const SettingKey = {
  /** How long a reservation request holds its nights for the host's answer. */
  ReservationResponseHours: 'reservations.response_hours',
  /** How long a held stay keeps its nights before it lapses (BOOK-014). */
  BookingHoldTtlSeconds: 'bookings.hold_ttl_seconds',
  /** The most holds one guest may have at once (BOOK-014). */
  BookingHoldLimitPerGuest: 'bookings.hold_limit_per_guest',
  /** The first response a lead is due by, where its organization set none. */
  LeadFirstResponseMinutes: 'leads.first_response_minutes',
  /** The most of a search page that paid placement may take. */
  SearchPromotedMaxPercent: 'search.promoted_max_percent',
  /** Staff seats an organization holds without a subscription that grants more. `null` is unlimited. */
  SubscriptionBaselineStaffSeats: 'subscriptions.baseline_staff_seats',
  /** How long a viewing's raw positions are kept before they are purged. */
  TrackingRawRetentionHours: 'tracking.raw_retention_hours',
  /** A runtime switch for `FEATURE_REFERRAL_TRACKING`. */
  ReferralTrackingSwitch: 'features.referral_tracking',
  /** A runtime switch for `FEATURE_PARTNER_FEED`. */
  PartnerFeedSwitch: 'features.partner_feed',
  /** A runtime switch for `FEATURE_CHANNEL_SYNC`. */
  ChannelSyncSwitch: 'features.channel_sync',
} as const;
export type SettingKey = (typeof SettingKey)[keyof typeof SettingKey];

/**
 * `number` is a whole number in its unit. A `feature_switch` reads `true`
 * while it follows the environment and `false` while it keeps its feature
 * off: it never turns on a feature the environment has off.
 */
export const SettingKind = {
  Number: 'number',
  FeatureSwitch: 'feature_switch',
} as const;
export type SettingKind = (typeof SettingKind)[keyof typeof SettingKind];

/** ADM-032: a change to `money`, `retention` or `legal_compliance` needs a second administrator. */
export const SettingCategory = {
  Operations: 'operations',
  Money: 'money',
  Retention: 'retention',
  LegalCompliance: 'legal_compliance',
} as const;
export type SettingCategory = (typeof SettingCategory)[keyof typeof SettingCategory];

export const SettingChangeState = {
  /** Waiting for a second administrator. */
  Pending: 'pending',
  /** In force from `decidedAt`, as `version`, until a later version. */
  Applied: 'applied',
  /** Refused or withdrawn. It never took effect. */
  Refused: 'refused',
} as const;
export type SettingChangeState = (typeof SettingChangeState)[keyof typeof SettingChangeState];

/** A setting's value: a number, `null` where the setting allows it, or a switch's `true` or `false`. */
export type SettingValue = number | boolean | null;

/** One setting, as it stands. */
export interface SettingView {
  readonly key: SettingKey;
  readonly kind: SettingKind;
  readonly category: SettingCategory;
  readonly description: string;
  /** `hours`, `minutes`, `percent`, `seats`; `null` for a switch. */
  readonly unit: string | null;
  readonly minimum: number | null;
  readonly maximum: number | null;
  /** Whether `null` is a value it takes. */
  readonly nullable: boolean;
  /** The value from the environment. */
  readonly environmentValue: SettingValue;
  /** The value in force: the environment's, or the latest applied change's. */
  readonly value: SettingValue;
  /** True when no change is in force and the value is the environment's. */
  readonly followsEnvironment: boolean;
  /**
   * For a switch, whether the feature is on now: on in the environment and
   * not switched off. Always the same as `value` for a number.
   */
  readonly effective: SettingValue;
  /** The applied change in force, `0` when none. */
  readonly version: number;
  readonly changedBy: Uuid | null;
  readonly changedAt: IsoDateTime | null;
  /** Whether a change to it, as asked now, would need a second administrator. */
  readonly secondPersonRequired: boolean;
  readonly pendingChange: SettingChangeView | null;
}

/** One change, in a setting's history. Nothing in it is ever edited but its decision. */
export interface SettingChangeView {
  readonly id: Uuid;
  readonly key: SettingKey;
  /** The value asked for. `null` with `followsEnvironment` means the environment's. */
  readonly value: SettingValue;
  readonly followsEnvironment: boolean;
  readonly reason: string;
  readonly requestedBy: Uuid;
  readonly requestedAt: IsoDateTime;
  readonly secondPersonRequired: boolean;
  readonly state: SettingChangeState;
  readonly decidedBy: Uuid | null;
  readonly decidedAt: IsoDateTime | null;
  readonly decisionReason: string | null;
  /** The version it became when applied. */
  readonly version: number | null;
  /** The earlier applied change whose value it restores. */
  readonly restoresChangeId: Uuid | null;
}

/**
 * Exactly one of `value`, `followEnvironment: true` or `restoresChangeId`:
 * a new value, the environment's, or an earlier applied change's (ADM-029).
 * A feature switch takes `value: false` alone, to turn its feature off;
 * `followEnvironment: true` turns it back to what the environment says.
 */
export interface SettingChangeRequest {
  readonly value?: SettingValue;
  readonly followEnvironment?: true;
  readonly restoresChangeId?: Uuid;
  readonly reason: string;
}

export interface SettingChangeDecisionRequest {
  readonly reason: string;
}

export interface SettingChangesQuery extends CursorPageQuery {
  readonly state?: SettingChangeState;
  readonly key?: SettingKey;
}

/* ------------------------------------------------------------ feature flags */

/** ADM-030: every `FEATURE_*` the API reads, first-class. */
export const FeatureFlag = {
  LiveTracking: 'live_tracking',
  Payments: 'payments',
  GuestPayments: 'guest_payments',
  PartnerFeed: 'partner_feed',
  ChannelSync: 'channel_sync',
  ReferralTracking: 'referral_tracking',
  ThirdPartyAdTracking: 'third_party_ad_tracking',
} as const;
export type FeatureFlag = (typeof FeatureFlag)[keyof typeof FeatureFlag];

export interface FeatureFlagView {
  readonly flag: FeatureFlag;
  /** The environment variable that turns it on. */
  readonly variable: string;
  readonly description: string;
  /** The gate that must clear before production may turn it on, such as `GATE-PSP`; `null` for none. */
  readonly gate: string | null;
  /** Whether production refuses to start with it on. */
  readonly refusedInProduction: boolean;
  /** On in this deployment's environment. */
  readonly environmentEnabled: boolean;
  /** The setting that switches it off at runtime; `null` when only a deployment changes it. */
  readonly switchKey: SettingKey | null;
  /** On now: on in the environment and not switched off. */
  readonly enabled: boolean;
  readonly switchedBy: Uuid | null;
  readonly switchedAt: IsoDateTime | null;
}
