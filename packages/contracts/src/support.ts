import type { IsoDateTime, Uuid } from './common/branded';
import type { CursorPageQuery } from './common/pagination';
import type { ReportReason } from './moderation';

/* ------------------------------------------------------------ support cases */

/**
 * ADM-024: what a support case is about, broadly. `appeal` asks for an
 * enforcement action to be looked at again; its subject is the warning
 * (ADM-022).
 */
export const SupportCaseCategory = {
  Account: 'account',
  Booking: 'booking',
  Listing: 'listing',
  Billing: 'billing',
  Safety: 'safety',
  Appeal: 'appeal',
  Other: 'other',
} as const;
export type SupportCaseCategory = (typeof SupportCaseCategory)[keyof typeof SupportCaseCategory];

/**
 * Where a case stands. `waiting_on_requester` is set by staff when they need
 * an answer; the requester's next message opens it again. A message from the
 * requester on a `resolved` case opens it again too.
 */
export const SupportCaseState = {
  Open: 'open',
  WaitingOnRequester: 'waiting_on_requester',
  Resolved: 'resolved',
} as const;
export type SupportCaseState = (typeof SupportCaseState)[keyof typeof SupportCaseState];

/**
 * What a case is about, by reference. The requester may name only something
 * that is theirs: their own account, an organization they belong to, a
 * reservation they made or that their organization received, or a warning
 * they were given.
 */
export const SupportCaseSubjectType = {
  Account: 'account',
  Organization: 'organization',
  Booking: 'booking',
  Warning: 'warning',
} as const;
export type SupportCaseSubjectType =
  (typeof SupportCaseSubjectType)[keyof typeof SupportCaseSubjectType];

export interface SupportCaseSubject {
  readonly type: SupportCaseSubjectType;
  readonly id: Uuid;
}

/**
 * `POST /support-cases`. Anyone signed in opens a case about something of
 * theirs. An appeal (`category: appeal`) names a warning as its subject, and
 * a warning has one open appeal at a time.
 */
export interface OpenSupportCaseRequest {
  readonly category: SupportCaseCategory;
  /** Defaults to the requester's own account. An appeal must name its warning. */
  readonly subject?: SupportCaseSubject;
  /** 3 to 200 characters. */
  readonly title: string;
  /** The first message. 1 to 5,000 characters. */
  readonly message: string;
}

/** A support case. The requester and staff see the same case; only staff see who on staff is assigned. */
export interface SupportCaseView {
  readonly id: Uuid;
  readonly requesterId: Uuid;
  readonly category: SupportCaseCategory;
  readonly subject: SupportCaseSubject;
  readonly title: string;
  readonly state: SupportCaseState;
  /** The member of staff who has it. Null when nobody does, and always null for the requester. */
  readonly assigneeId: Uuid | null;
  readonly createdAt: IsoDateTime;
  /** The last message, or the last change of state or assignee. */
  readonly lastActivityAt: IsoDateTime;
  /** Set while resolved. */
  readonly resolvedAt: IsoDateTime | null;
}

/** `GET /me/support-cases`. The requester's own cases, newest first. */
export interface MySupportCasesQuery extends CursorPageQuery {
  readonly state?: SupportCaseState;
}

/** `GET /admin/support-cases`. Oldest first: the queue. */
export interface SupportCasesQuery extends CursorPageQuery {
  readonly state?: SupportCaseState;
  readonly category?: SupportCaseCategory;
  readonly assigneeId?: Uuid;
  /** `true`: only cases nobody has. */
  readonly unassigned?: boolean;
  readonly requesterId?: Uuid;
  readonly subjectType?: SupportCaseSubjectType;
  readonly subjectId?: Uuid;
}

/**
 * `PATCH /admin/support-cases/{caseId}`. Staff move a case and give it to
 * someone. An assignee holds the support agent or platform administrator
 * role; `null` takes it back.
 */
export interface UpdateSupportCaseRequest {
  readonly state?: SupportCaseState;
  readonly assigneeId?: Uuid | null;
}

/**
 * One thing in a case's history, which is never edited or removed (ADM-024).
 * A `note` is staff's own, and the requester never sees one. An `event` is a
 * change of state or of assignee, with no text.
 */
export const SupportCaseEntryKind = {
  Message: 'message',
  Note: 'note',
  Event: 'event',
} as const;
export type SupportCaseEntryKind = (typeof SupportCaseEntryKind)[keyof typeof SupportCaseEntryKind];

export const SupportCaseEvent = {
  /** `details`: state, the state it moved to. */
  StateChanged: 'state_changed',
  /** `details`: assigneeId. Staff only: the requester never sees who on staff has a case. */
  Assigned: 'assigned',
  /** Staff only. */
  Unassigned: 'unassigned',
} as const;
export type SupportCaseEvent = (typeof SupportCaseEvent)[keyof typeof SupportCaseEvent];

export interface SupportCaseEntryView {
  readonly id: Uuid;
  readonly kind: SupportCaseEntryKind;
  /** True for anything staff wrote or did. */
  readonly fromStaff: boolean;
  /**
   * Who wrote it. The requester sees their own id and never a member of
   * staff's: staff entries read as from the support team.
   */
  readonly authorId: Uuid | null;
  /** The words of a message or a note. Null for an event. */
  readonly body: string | null;
  /** Null unless `kind` is `event`. */
  readonly event: SupportCaseEvent | null;
  readonly details: Readonly<Record<string, string>>;
  readonly createdAt: IsoDateTime;
}

/** `GET /support-cases/{caseId}/entries`. Oldest first. */
export type SupportCaseEntriesQuery = CursorPageQuery;

/**
 * `POST /support-cases/{caseId}/entries`. The requester or staff write a
 * message; staff may write a note instead, which the requester never sees.
 */
export interface SupportCaseMessageRequest {
  /** 1 to 5,000 characters. */
  readonly body: string;
  /** Staff only: `true` writes a note the requester never sees. */
  readonly internal?: boolean;
}

/* ---------------------------------------------------------------- warnings */

/**
 * `POST /admin/users/{userId}/warnings`. ADM-019's lightest enforcement
 * action: a recorded warning, with a required reason code. The account is
 * not restricted. Its owner is told the category and how to appeal
 * (ADM-022), in the app and by email.
 */
export interface AccountWarningRequest {
  readonly reasonCode: ReportReason;
  /** Written to the person, who reads it. 3 to 500 characters. */
  readonly reason: string;
}

/** `POST /admin/warnings/{warningId}/withdrawals`. ADM-023: reversed in the record, never deleted. */
export interface AccountWarningWithdrawalRequest {
  /** 3 to 500 characters. */
  readonly reason: string;
}

/** A warning, as staff see it. */
export interface AccountWarningView {
  readonly id: Uuid;
  readonly userId: Uuid;
  readonly reasonCode: ReportReason;
  readonly reason: string;
  readonly issuedBy: Uuid;
  readonly issuedAt: IsoDateTime;
  /** Set once withdrawn. A withdrawn warning stays in the record. */
  readonly withdrawnAt: IsoDateTime | null;
  readonly withdrawnBy: Uuid | null;
  readonly withdrawalReason: string | null;
}

/**
 * A warning, as the person given it sees it: no member of staff is named.
 * To appeal, they open a support case with `category: appeal` and
 * `subject: { type: 'warning', id }`.
 */
export interface MyWarningView {
  readonly id: Uuid;
  readonly reasonCode: ReportReason;
  readonly reason: string;
  readonly issuedAt: IsoDateTime;
  readonly withdrawnAt: IsoDateTime | null;
  readonly withdrawalReason: string | null;
}

/** `GET /admin/warnings`. Newest first. */
export interface AccountWarningsQuery extends CursorPageQuery {
  readonly userId?: Uuid;
  /** `false`: only warnings still standing. */
  readonly withdrawn?: boolean;
}

/** `GET /me/warnings`. Newest first. */
export type MyWarningsQuery = CursorPageQuery;

/* --------------------------------------------------- viewing the site as a user */

/** ADM-025: an impersonation lasts at most this long, and the database refuses longer. */
export const IMPERSONATION_MAX_MINUTES = 30;
/** How long an impersonation lasts when `minutes` is not given. */
export const IMPERSONATION_DEFAULT_MINUTES = 15;

/**
 * `POST /support-cases/{caseId}/impersonation-consent`, by the case's
 * requester alone (ADM-025). Support may then view the site as them, for this
 * case, while the case is open and until they withdraw it with
 * `DELETE /support-cases/{caseId}/impersonation-consent`.
 */
export interface ImpersonationConsentView {
  readonly caseId: Uuid;
  readonly grantedAt: IsoDateTime;
}

/** `POST /support-cases/{caseId}/impersonations`: support staff, with a fresh step-up. */
export interface StartImpersonationRequest {
  /** Recorded in the audit trail. 3 to 500 characters. */
  readonly reason: string;
  /** 1 to `IMPERSONATION_MAX_MINUTES`. `IMPERSONATION_DEFAULT_MINUTES` if absent. */
  readonly minutes?: number;
}

/** An impersonation, as the member of staff who started it sees it. */
export interface ImpersonationView {
  readonly id: Uuid;
  readonly caseId: Uuid;
  /** Whose view of the site it is: the case's requester. */
  readonly userId: Uuid;
  readonly startedBy: Uuid;
  readonly startedAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
  /** Set once ended early. An impersonation past `expiresAt` has ended too. */
  readonly endedAt: IsoDateTime | null;
}

/**
 * The answer to starting one. `accessToken` is a bearer token for the user's
 * view of the site, shown once. It reads and never writes: anything but a
 * `GET` answers `403 IMPERSONATION_READ_ONLY`. It is refused by the live
 * channel, cannot be refreshed, and stops working at `expiresAt`, when it is
 * ended, when the case is resolved, when the consent is withdrawn, or when
 * the member of staff loses their session or their role. Every response to it
 * carries `x-impersonation-id` and `x-impersonation-expires-at`.
 */
export interface StartedImpersonation extends ImpersonationView {
  readonly accessToken: string;
}
