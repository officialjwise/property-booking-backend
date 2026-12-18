import type { OutboxEventEntity } from '@/modules/outbox/public';
/**
 * Domain events the identity module publishes through the outbox.
 *
 * Payloads carry identifiers only. A token never appears in a payload: the
 * outbox is a database table, and ACC-006 allows a token to be stored only as
 * a digest. Handlers rebuild what they need from the identifiers.
 *
 * The one exception is `AccountClosed`, which carries the address because the
 * same transaction erases it from the account. It is published to be erased
 * on delivery, so the outbox holds the address only until the email is sent.
 */
export const IdentityEvent = {
  /** `{ tokenId }`. Email the verification link. */
  EmailVerificationRequested: 'identity.email_verification_requested',
  /** `{ tokenId }`. Email the password reset link. */
  PasswordResetRequested: 'identity.password_reset_requested',
  /** `{}` on the user aggregate. Tell the owner someone tried to register their address. */
  ExistingAccountRegistrationAttempted: 'identity.existing_account_registration_attempted',
  /**
   * `{ organizationName, accountEnding }` on the user aggregate, one per
   * administrator. PAY-049: an organization's payout details changed. Told
   * by email, away from the session that made the change, so a change from
   * a stolen session does not go unnoticed.
   */
  PayoutDetailsChanged: 'organization.payout_details_changed',
  /** A provider capture arrived after the guest’s hold ended. */
  LatePaymentNotice: 'booking.late_payment',
  /**
   * `{ reference, respondBy }` on the user aggregate, one per front-desk
   * member of the listing organization. A guest asked for a stay; it must be
   * answered by `respondBy` or it expires (BOOK-045).
   */
  ReservationRequested: 'booking.reservation_requested',
  /**
   * `{ reference, arrival, departure, respondBy? }` on the user aggregate,
   * one per front-desk member of the listing organization. The guest moved
   * a free reservation's dates; a request still needs its answer by
   * `respondBy`, which never moves (CR-001).
   */
  ReservationAmended: 'booking.reservation_amended',
  /** `{ reference }` on the guest. The listing organization accepted the stay (BOOK-046). */
  ReservationAccepted: 'booking.reservation_accepted',
  /** `{ reference, reason }` on the guest. The listing organization declined it (BOOK-046). */
  ReservationDeclined: 'booking.reservation_declined',
  /** `{ reference }` on the guest. Nobody answered in time (BOOK-046). */
  ReservationExpired: 'booking.reservation_expired',
  /** `{ notice }` on the user aggregate. Tell the person something happened to their account. */
  SecurityNoticeRaised: 'identity.security_notice_raised',
  /**
   * `{ email }` on the user aggregate, erased on delivery. Tell the person
   * their account was closed, at the address it had until the closure erased
   * it, so a closure from a stolen session does not go unnoticed.
   */
  AccountClosed: 'identity.account_closed',
} as const;
export type IdentityEvent = (typeof IdentityEvent)[keyof typeof IdentityEvent];

/**
 * What a security notice is about. OWASP asks that a person be told about
 * changes to their credentials and about suspicious activity on their
 * account, so they can act if it was not them.
 */
export const SecurityNotice = {
  RefreshTokenReuse: 'refresh_token_reuse',
  PasswordReset: 'password_reset',
  PasswordChanged: 'password_changed',
  AuthenticatorAdded: 'authenticator_added',
  AuthenticatorRemoved: 'authenticator_removed',
  RecoveryCodesRegenerated: 'recovery_codes_regenerated',
  RecoveryCodeUsed: 'recovery_code_used',
  CodeReplayed: 'code_replayed',
  PlatformRoleGranted: 'platform_role_granted',
  PlatformRoleRevoked: 'platform_role_revoked',
  AccountSuspended: 'account_suspended',
  AccountReinstated: 'account_reinstated',
  /** ACC-030: staff asked for the account's two-step verification to be reset. */
  MfaResetRequested: 'mfa_reset_requested',
  /** ACC-030: a second administrator completed it. */
  MfaReset: 'mfa_reset',
  /** ACC-030: the request was refused or withdrawn, and nothing changed. */
  MfaResetRefused: 'mfa_reset_refused',
  /** ADM-019, ADM-022: staff warned the account's owner. Details: warningId, reasonCode. */
  AccountWarned: 'account_warned',
  /** ADM-023: the warning was withdrawn. Details: warningId. */
  WarningWithdrawn: 'warning_withdrawn',
  /**
   * ADM-027: a member of support began viewing the site as the account's
   * owner, under their consent on a support case. Details: caseId,
   * impersonationId, expiresAt.
   */
  ImpersonationStarted: 'impersonation_started',
} as const;
export type SecurityNotice = (typeof SecurityNotice)[keyof typeof SecurityNotice];

export const USER_AGGREGATE = 'user';

/** The strings a notice carries beside its name, such as a warning's reason code. */
export function noticeDetailsOf(event: OutboxEventEntity): Readonly<Record<string, string>> {
  const details = event.payload['details'];
  if (typeof details !== 'object' || details === null) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(details).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}
