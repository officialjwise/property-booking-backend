import type { IsoDateTime, Uuid } from './common/branded';
import type { OrganizationType, VerificationSubjectType } from './enums';
import type { QueueClaimView, VerificationLevel } from './verification';

/**
 * Moderation and trust signals. TRU-022 to TRU-033. Every path below is
 * relative to `/api/v1`. Moderators act on what is published: listings,
 * media, reviews and profiles. They never reach identity evidence, payment
 * details or anyone's location.
 */

/** What can be reported. Only profiles exist in phase 2; the rest arrive with their phases. */
export const ModeratedContentType = {
  Listing: 'listing',
  Media: 'media',
  Review: 'review',
  Profile: 'profile',
} as const;
export type ModeratedContentType = (typeof ModeratedContentType)[keyof typeof ModeratedContentType];

/** Why something was reported. Each carries a severity (TRU-027). */
export const ReportReason = {
  Fraud: 'fraud',
  IllegalContent: 'illegal_content',
  PersonalData: 'personal_data',
  Misleading: 'misleading',
  Offensive: 'offensive',
  Spam: 'spam',
  Other: 'other',
} as const;
export type ReportReason = (typeof ReportReason)[keyof typeof ReportReason];

export const ModerationSeverity = {
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  Critical: 'critical',
} as const;
export type ModerationSeverity = (typeof ModerationSeverity)[keyof typeof ModerationSeverity];

export const FlagStatus = {
  Open: 'open',
  Actioned: 'actioned',
  Dismissed: 'dismissed',
} as const;
export type FlagStatus = (typeof FlagStatus)[keyof typeof FlagStatus];

/** TRU-028: what a moderator may do. `restore` is the outcome of an overturned appeal. */
export const ModerationAction = {
  Dismiss: 'dismiss',
  TakeDown: 'take_down',
  Restore: 'restore',
} as const;
export type ModerationAction = (typeof ModerationAction)[keyof typeof ModerationAction];

export const AppealStatus = {
  Pending: 'pending',
  Upheld: 'upheld',
  Overturned: 'overturned',
} as const;
export type AppealStatus = (typeof AppealStatus)[keyof typeof AppealStatus];

/** `POST /content-reports`. Anyone signed in. Reports of one open item collect on one flag. */
export interface ContentReportRequest {
  readonly contentType: ModeratedContentType;
  readonly contentId: Uuid;
  readonly reason: ReportReason;
  /** Up to 1000 characters. */
  readonly details?: string;
}

/**
 * The reporter learns that the report was received, and nothing about the
 * flag or its outcome. A second report of the same item by the same person,
 * while it waits for a moderator, is received and changes nothing.
 */
export interface ContentReportReceipt {
  readonly status: 'received';
  readonly receivedAt: IsoDateTime;
}

/** One entry in `GET /moderation-queue`. Moderators only; never who reported it. */
export interface ModerationFlagView {
  readonly id: Uuid;
  readonly contentType: ModeratedContentType;
  readonly contentId: Uuid;
  readonly organizationId: Uuid;
  readonly severity: ModerationSeverity;
  readonly reasons: readonly ReportReason[];
  readonly status: FlagStatus;
  readonly reportCount: number;
  readonly firstReportedAt: IsoDateTime;
  readonly lastReportedAt: IsoDateTime;
  readonly claim: QueueClaimView | null;
}

/** A report as a moderator sees it: what and when, never who. */
export interface ModerationReportView {
  readonly reason: ReportReason;
  readonly details: string | null;
  readonly reportedAt: IsoDateTime;
}

/** `GET /moderation-flags/{id}`. Moderators only: the flag and its latest fifty reports. */
export interface ModerationFlagDetailView extends ModerationFlagView {
  readonly reports: readonly ModerationReportView[];
}

/** `POST /moderation-flags/{id}/decisions`. The moderator holding the flag. */
export interface ModerationDecisionRequest {
  readonly action: typeof ModerationAction.Dismiss | typeof ModerationAction.TakeDown;
  /** Shown to the content's owner (TRU-029). 3 to 500 characters. */
  readonly reason: string;
}

/**
 * `POST /moderation-takedowns`. ADM-019: a platform administrator or a
 * moderator takes published content down at once, without waiting for a
 * report. It is a decision like any other: the organization is told the
 * category and the reason, and may appeal it once, to someone else
 * (ADM-022, TRU-030). Overturned, the content is restored (ADM-023). An open
 * report of the same content is decided by it.
 */
export interface DirectTakedownRequest {
  readonly contentType: ModeratedContentType;
  readonly contentId: Uuid;
  /** The category the organization is told (ADM-019, ADM-022). */
  readonly reasonCode: ReportReason;
  /** Shown to the content's owner (TRU-029). 3 to 500 characters. */
  readonly reason: string;
}

/**
 * A decision about an organization's content, with the reason: what `POST
 * /moderation-flags/{id}/decisions` made, and what `GET
 * /organizations/{id}/moderation-decisions` shows the organization's members
 * (take-downs and restorations; a dismissed report changed nothing, so it is
 * not theirs to see). In `GET /moderation-appeals`, each carries its pending
 * appeal.
 */
export interface ModerationDecisionView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly contentType: ModeratedContentType;
  readonly contentId: Uuid;
  readonly action: ModerationAction;
  readonly reason: string;
  readonly decidedAt: IsoDateTime;
  readonly appeal: AppealView | null;
}

/** `POST /moderation-decisions/{id}/appeals`. One per decision, by the content's administrators. */
export interface AppealRequest {
  /** 3 to 1000 characters. */
  readonly statement: string;
}

export interface AppealView {
  readonly id: Uuid;
  readonly decisionId: Uuid;
  readonly status: AppealStatus;
  readonly statement: string;
  readonly createdAt: IsoDateTime;
  readonly decidedAt: IsoDateTime | null;
  readonly decisionReason: string | null;
}

/**
 * `POST /moderation-appeals/{id}/decisions`. A moderator other than the one
 * who decided (TRU-030). Overturning restores the content at once (TRU-031).
 */
export interface AppealDecisionRequest {
  readonly outcome: typeof AppealStatus.Upheld | typeof AppealStatus.Overturned;
  /** 3 to 500 characters. */
  readonly reason: string;
}

/** A verification that is current, as the public may see it: never evidence or reasons (TRU-022, TRU-023). */
export interface TrustSignal {
  readonly subjectType: VerificationSubjectType;
  readonly level: VerificationLevel;
  readonly validUntil: IsoDateTime;
}

/**
 * `GET /organizations/{id}/public-profile`. Public. Only for an active
 * organization whose profile is not taken down; otherwise 404 (TRU-025,
 * TRU-029). Trust signals are computed when asked, so a lapsed verification's
 * badge is gone at once (TRU-024).
 */
export interface PublicOrganizationProfile {
  readonly id: Uuid;
  readonly displayName: string;
  readonly type: OrganizationType;
  readonly countryCode: string;
  readonly trustSignals: readonly TrustSignal[];
}
