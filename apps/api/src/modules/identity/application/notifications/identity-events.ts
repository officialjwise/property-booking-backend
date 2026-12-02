/**
 * Domain events the identity module publishes through the outbox.
 *
 * Payloads carry identifiers only. A token never appears in a payload: the
 * outbox is a database table, and ACC-006 allows a token to be stored only as
 * a digest. Handlers rebuild what they need from the identifiers.
 */
export const IdentityEvent = {
  /** `{ tokenId }`. Email the verification link. */
  EmailVerificationRequested: 'identity.email_verification_requested',
  /** `{ tokenId }`. Email the password reset link. */
  PasswordResetRequested: 'identity.password_reset_requested',
  /** `{}` on the user aggregate. Tell the owner someone tried to register their address. */
  ExistingAccountRegistrationAttempted: 'identity.existing_account_registration_attempted',
  /** `{ notice }` on the user aggregate. Tell the person something happened to their account. */
  SecurityNoticeRaised: 'identity.security_notice_raised',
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
} as const;
export type SecurityNotice = (typeof SecurityNotice)[keyof typeof SecurityNotice];

export const USER_AGGREGATE = 'user';
