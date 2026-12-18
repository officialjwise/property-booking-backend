import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { CursorPageQuery } from './common/pagination';
import type {
  BookingStatus,
  ListingIntent,
  ListingStatus,
  OrganizationStatus,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  UserStatus,
} from './enums';
import type { ListingPrice } from './listings';

/**
 * The platform's own staff looking across it. ADM-001, ADM-008, ADM-033.
 *
 * Every read here is for named staff roles in a two-step session, and each
 * is read only. What staff may change keeps its own route: suspending an
 * account, closing an organization, cancelling a booking. Every path is
 * relative to `/api/v1`.
 *
 * Counts are of rows now, never a trend, and never add two kinds of thing
 * together. Money is not here: revenue is `GET /admin/analytics/revenue`.
 */

/** How many have one value of something. Every value is present, zero included. */
export interface ValueCount<Value extends string = string> {
  readonly value: Value;
  readonly count: number;
}

/** The queues staff work. */
export const StaffQueue = {
  /** `GET /verification-queue`. */
  Verification: 'verification',
  /** `GET /listing-reviews`. */
  ListingReview: 'listing_review',
  /** `GET /moderation-queue`. */
  Moderation: 'moderation',
  /** `GET /moderation-appeals`. */
  ModerationAppeal: 'moderation_appeal',
  /** `GET /storefront-reviews`. */
  StorefrontReview: 'storefront_review',
  /** `GET /admin/fee-reconciliation-items`. */
  FeeReconciliation: 'fee_reconciliation',
  /** `GET /admin/finance-alerts`. */
  FinanceAlert: 'finance_alert',
} as const;
export type StaffQueue = (typeof StaffQueue)[keyof typeof StaffQueue];

/** The work waiting in one queue, claimed or not. ADM-008. */
export interface StaffQueueFigures {
  readonly queue: StaffQueue;
  readonly waiting: number;
  /** When the oldest item still waiting arrived. Null when nothing waits. */
  readonly oldestAt: IsoDateTime | null;
}

/** `GET /admin/overview`. Any staff role, the read-only analyst included. */
export interface PlatformOverviewView {
  readonly asOf: IsoDateTime;
  /**
   * ADM-033: where these figures come from, to be shown unmistakably, so a
   * test environment is never taken for production or the reverse.
   */
  readonly environment: {
    /** `development`, `test` or `production`. */
    readonly name: string;
    /** `sandbox`: no real money moves. */
    readonly paymentProvider: string;
    /** Whether listing fees can be collected at all. */
    readonly feeCollection: boolean;
  };
  readonly people: {
    readonly total: number;
    readonly byStatus: ReadonlyArray<ValueCount<UserStatus>>;
  };
  readonly organizations: {
    readonly total: number;
    readonly byStatus: ReadonlyArray<ValueCount<OrganizationStatus>>;
    readonly byType: ReadonlyArray<ValueCount<OrganizationType>>;
  };
  readonly listings: {
    readonly total: number;
    readonly byStatus: ReadonlyArray<ValueCount<ListingStatus>>;
    /** Published listings only. */
    readonly publishedByIntent: ReadonlyArray<ValueCount<ListingIntent>>;
  };
  readonly reservations: {
    readonly total: number;
    readonly byStatus: ReadonlyArray<ValueCount<BookingStatus>>;
  };
  readonly queues: readonly StaffQueueFigures[];
}

/** `GET /admin/users`. Platform administrators and support agents. Newest first. */
export interface PeopleQuery extends CursorPageQuery {
  /** Part of a name or an address, or a whole account id. */
  readonly query?: string;
  readonly status?: UserStatus;
  /** People holding this staff role. */
  readonly role?: PlatformRole;
}

/** An account as staff see it. Never its phone number, sessions or credentials. */
export interface PersonView {
  readonly id: Uuid;
  /** Null until the address is verified, and once the account is closed. */
  readonly displayName: string | null;
  /** Null once the account is closed. */
  readonly email: string | null;
  readonly status: UserStatus;
  readonly emailVerifiedAt: IsoDateTime | null;
  readonly platformRoles: readonly PlatformRole[];
  readonly hasTwoStepVerification: boolean;
  readonly createdAt: IsoDateTime;
  readonly suspendedAt: IsoDateTime | null;
  readonly closedAt: IsoDateTime | null;
}

/**
 * `GET /admin/users/{userId}`: one account as staff see it, for a page that
 * must survive a reload. The same roles as `GET /admin/users`.
 */
export interface PersonDetailView extends PersonView {
  /** The last time it signed in, by password or the second factor. Null if never. */
  readonly lastSignedInAt: IsoDateTime | null;
  /** Sessions open now. */
  readonly openSessions: number;
}

/**
 * `GET /admin/organizations`. Platform administrators, support agents and
 * verification officers. Newest first.
 */
export interface OrganizationsQuery extends CursorPageQuery {
  /** Part of a legal or display name, or a whole organization id. */
  readonly query?: string;
  readonly status?: OrganizationStatus;
  readonly type?: OrganizationType;
  /** Organizations this person is an active member of. */
  readonly memberId?: string;
}

/** One line of the list. `GET /organizations/{organizationId}` has the rest. */
export interface OrganizationListItem {
  readonly id: Uuid;
  readonly type: OrganizationType;
  readonly status: OrganizationStatus;
  readonly legalName: string;
  readonly displayName: string;
  readonly countryCode: string;
  readonly ownerKind: OwnerKind | null;
  /** Active members. */
  readonly memberCount: number;
  readonly createdAt: IsoDateTime;
  readonly activatedAt: IsoDateTime | null;
  readonly suspendedAt: IsoDateTime | null;
  readonly closedAt: IsoDateTime | null;
}

/** `GET /admin/listings`. Platform administrators and support agents. Newest first. */
export interface ListingsQuery extends CursorPageQuery {
  /** Part of a title, or a whole listing id. */
  readonly query?: string;
  readonly status?: ListingStatus;
  readonly intent?: ListingIntent;
  /** Listings this organization publishes. */
  readonly organizationId?: string;
}

/** One line of the list. `GET /listings/{listingId}` has the rest. */
export interface ListingListItem {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly organizationName: string | null;
  readonly propertyId: Uuid;
  readonly unitId: Uuid | null;
  readonly intent: ListingIntent;
  readonly status: ListingStatus;
  readonly title: string;
  readonly price: ListingPrice | null;
  readonly createdAt: IsoDateTime;
  readonly publishedAt: IsoDateTime | null;
  readonly expiresAt: IsoDateTime | null;
}

/**
 * `GET /admin/bookings`. Platform administrators, support agents and finance
 * operators. Newest first.
 */
export interface ReservationsQuery extends CursorPageQuery {
  /** The start of a reservation's reference, or a whole booking id. */
  readonly query?: string;
  readonly status?: BookingStatus;
  /** Stays this organization listed or hosts. */
  readonly organizationId?: string;
  readonly guestUserId?: string;
  /** Arriving on or after this date. */
  readonly arrivalFrom?: string;
  /** Arriving before this date. */
  readonly arrivalUntil?: string;
}

/** One line of the list. `GET /bookings/{bookingId}` has the rest. */
export interface ReservationListItem {
  readonly id: Uuid;
  readonly reference: string;
  readonly status: BookingStatus;
  readonly listingId: Uuid;
  readonly listingTitle: string;
  /** The organization that listed the stay, and answers for it. */
  readonly organizationId: Uuid;
  readonly organizationName: string | null;
  readonly guestUserId: Uuid;
  /** Null once the guest's account is closed. */
  readonly guestName: string | null;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly guests: number;
  readonly total: Money;
  readonly createdAt: IsoDateTime;
}

/** `GET /admin/audit-events`. Platform administrators. Newest first. ADM-004. */
export interface AuditEventsQuery extends CursorPageQuery {
  /** A whole action, such as `auth.login.failed`, or an area of them, such as `auth`. */
  readonly action?: string;
  readonly actorId?: string;
  readonly organizationId?: string;
  readonly targetType?: string;
  readonly targetId?: string;
  /** At or after this instant. */
  readonly from?: string;
  /** Before this instant. */
  readonly until?: string;
}

/**
 * One entry of the audit trail: who did what, to what, when and why. The
 * trail is append-only, whatever the role. The caller's address and the
 * entry's free-form details are not shown.
 */
export interface AuditEventView {
  readonly id: Uuid;
  readonly occurredAt: IsoDateTime;
  /** A value of `AuditAction`. */
  readonly action: string;
  readonly actor: {
    /** `user`, `partner`, `system` or `support`. */
    readonly type: string;
    readonly id: Uuid | null;
    /** A person's name now. Null for the system, a partner or a closed account. */
    readonly displayName: string | null;
    /** The staff role they acted in, when it was a staff action that records one. */
    readonly role: string | null;
  };
  /** The support agent who acted as the person, if one did. */
  readonly impersonatorId: Uuid | null;
  readonly organizationId: Uuid | null;
  readonly target: { readonly type: string; readonly id: string };
  readonly reason: string | null;
  /** Finds everything one request did. */
  readonly correlationId: string;
}

/* ----------------------------------------------- resetting two-step verification */

/**
 * ACC-030: where a staff reset of someone's two-step verification stands.
 * `pending` waits for a second administrator; `expired` is a pending request
 * nobody completed within a day, and is read as such from that moment.
 */
export const MfaResetStatus = {
  Pending: 'pending',
  Completed: 'completed',
  Refused: 'refused',
  Expired: 'expired',
} as const;
export type MfaResetStatus = (typeof MfaResetStatus)[keyof typeof MfaResetStatus];

/**
 * `POST /admin/users/{userId}/mfa-resets`. An administrator or support agent,
 * freshly re-authenticated, asks for the reset. Nothing changes on the
 * account yet; its owner is told at once, at the account's own address.
 */
export interface MfaResetRequest {
  /** Why, for the audit trail: the support case, and what the person said. 3 to 500 characters. */
  readonly reason: string;
}

/**
 * `POST /admin/mfa-resets/{resetId}/approvals`. A different administrator,
 * freshly re-authenticated, who has checked the person's identity out of
 * band, completes the reset.
 */
export interface MfaResetApproval {
  /** How the identity was checked, and when: a video call, an identity document seen. 3 to 500 characters. */
  readonly identityCheck: string;
}

/** `POST /admin/mfa-resets/{resetId}/refusals`. Any administrator, or the support agent who asked. */
export interface MfaResetRefusal {
  /** 3 to 500 characters. */
  readonly reason: string;
}

/** `GET /admin/mfa-resets`. Pending first by default, oldest first. */
export interface MfaResetsQuery extends CursorPageQuery {
  readonly status?: MfaResetStatus;
  readonly userId?: Uuid;
}

/** A reset request, as staff see it. Never a secret, a code or a factor. */
export interface MfaResetView {
  readonly id: Uuid;
  /** Whose two-step verification. */
  readonly userId: Uuid;
  readonly status: MfaResetStatus;
  readonly reason: string;
  readonly requestedBy: Uuid;
  readonly requestedAt: IsoDateTime;
  /** A pending request lapses at this instant. */
  readonly expiresAt: IsoDateTime;
  /** Who completed or refused it. Null while pending, and for a request that lapsed. */
  readonly decidedBy: Uuid | null;
  readonly decidedAt: IsoDateTime | null;
  /** How the second administrator checked the person. Set when completed. */
  readonly identityCheck: string | null;
  /** Why it was refused. Set when refused. */
  readonly refusalReason: string | null;
}
