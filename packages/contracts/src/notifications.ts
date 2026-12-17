import type { IsoDateTime, Uuid } from './common/branded';
import type { CursorPageQuery } from './common/pagination';

/**
 * One person's own notifications, behind the bell. MSG-013, MSG-015, MSG-029.
 *
 * In-app only: whatever is also emailed is emailed regardless. Every path is
 * relative to `/api/v1`. Each kind's trigger, audience and details are in
 * `docs/engineering/notifications.md`.
 */
export const NotificationKind = {
  /** To the front desk: a guest asked for a stay. `details`: reference, respondBy. */
  ReservationRequested: 'reservation_requested',
  /** To the front desk: a guest moved their dates. `details`: reference, arrival, departure, and respondBy while it is still a request. */
  ReservationAmended: 'reservation_amended',
  /** To the guest. `details`: reference. */
  ReservationAccepted: 'reservation_accepted',
  /** To the guest. `details`: reference, reason. */
  ReservationDeclined: 'reservation_declined',
  /** To the guest: nobody answered in time. `details`: reference. */
  ReservationExpired: 'reservation_expired',
  /** To whoever did not cancel it. `details`: reference, cancelledBy (`guest`, `organization` or `platform`). */
  ReservationCancelled: 'reservation_cancelled',
  /** New messages in a conversation: one unread notification however many arrive. Cleared by reading it. */
  MessageReceived: 'message_received',
  /** To the lead's assignee, or the front desk when it has none. `details`: listingId, conversationId. */
  EnquiryReceived: 'enquiry_received',
  /** To the organization: a person asked for a time. `details`: startsAt. */
  ViewingRequested: 'viewing_requested',
  /** To the person: the organization suggested a time. `details`: startsAt. */
  ViewingProposed: 'viewing_proposed',
  /** To the side that had suggested the time. `details`: startsAt. */
  ViewingConfirmed: 'viewing_confirmed',
  /** To the side that did not cancel. `details`: startsAt, reason. */
  ViewingCancelled: 'viewing_cancelled',
  /** Something happened to the account. `details`: notice, such as `password_changed`. */
  Security: 'security',
  /** To an organization's administrators. `details`: notice, a value of `OrganizationNoticeKind`. The text is in `GET /organizations/{organizationId}/notices`. */
  OrganizationNotice: 'organization_notice',
} as const;
export type NotificationKind = (typeof NotificationKind)[keyof typeof NotificationKind];

/** What a notification is about, and so where it should lead. */
export const NotificationSubjectType = {
  Booking: 'booking',
  Conversation: 'conversation',
  Lead: 'lead',
  Viewing: 'viewing',
  Account: 'account',
  Organization: 'organization',
} as const;
export type NotificationSubjectType =
  (typeof NotificationSubjectType)[keyof typeof NotificationSubjectType];

export interface NotificationView {
  readonly id: Uuid;
  readonly kind: NotificationKind;
  readonly subject: { readonly type: NotificationSubjectType; readonly id: Uuid };
  /** The organization it concerns. Null for one about the person's account. */
  readonly organizationId: Uuid | null;
  /** What the kind above says, as text. Never a message's words, a name or an address. */
  readonly details: Readonly<Record<string, string>>;
  readonly createdAt: IsoDateTime;
  /** Null while unread. */
  readonly readAt: IsoDateTime | null;
}

/** `GET /me/notifications`. Newest first. */
export interface NotificationsQuery extends CursorPageQuery {
  /** `true`: only those not read yet. */
  readonly unread?: boolean;
}

/** `GET /me/notifications/unread-count`, and the answer to a read marker. */
export interface UnreadNotificationsView {
  readonly unread: number;
}

/** `PATCH /me/notifications/{notificationId}`. */
export interface UpdateNotificationRequest {
  readonly isRead: boolean;
}

/**
 * `POST /me/notifications/read-markers`: reads that notification and every
 * older one. "Mark all as read" sends the newest one shown, so one that
 * arrived since stays unread.
 */
export interface NotificationReadMarkerRequest {
  readonly lastReadNotificationId: string;
}
