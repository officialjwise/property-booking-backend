import type { IsoDateTime, Uuid } from './common/branded';
import type { AssuranceLevel, AuthenticationMethod, PlatformRole, UserStatus } from './enums';

/**
 * Identity and session contracts.
 *
 * Every path below is relative to `/api/v1`. Tokens and secrets appear in
 * request and response bodies only, never in a URL, because a URL ends up in
 * proxy logs, browser history and `Referer` headers.
 */

/* ----------------------------------------------------------- legal notices */

export interface LegalNoticeVersion {
  readonly version: string;
}

/**
 * `GET /legal-notices`. The notice versions in force. A client shows the text
 * for these versions and sends the same strings back when the person accepts,
 * so an acceptance is always of a version the server knows was current.
 */
export interface LegalNoticesResponse {
  readonly termsOfService: LegalNoticeVersion;
  readonly privacyNotice: LegalNoticeVersion;
  readonly marketing: LegalNoticeVersion;
}

/* ------------------------------------------------------------ registration */

/**
 * `POST /auth/registrations`. Reserves the address and emails a link to it.
 *
 * Deliberately carries no password: the password, the profile and the consents
 * are set by whoever completes the emailed link, which proves they control the
 * inbox. A stranger who registers someone else's address first therefore has
 * nothing to hijack.
 */
export interface RegistrationRequest {
  readonly email: string;
  /** BCP 47 tag, for example `en-GH`. Defaults to `en-GH`. */
  readonly locale?: string;
  /** IANA zone, for example `Africa/Accra`. Defaults to the platform zone. */
  readonly timeZone?: string;
}

/**
 * The answer to every request whose outcome must not reveal whether an
 * address is registered: registration and password reset.
 */
export interface AcceptedResponse {
  readonly status: 'accepted';
}

/**
 * `POST /auth/email-verifications`. Completes registration. The token is the
 * one from the emailed link; the account becomes active on success.
 */
export interface EmailVerificationRequest {
  readonly token: string;
  /** 12 to 128 characters, not a known breached password. */
  readonly password: string;
  readonly displayName: string;
  /** E.164, for example `+233201234567`. */
  readonly phone?: string;
  /** Must equal `GET /legal-notices` → `termsOfService.version`. */
  readonly acceptedTermsVersion: string;
  /** Must equal `GET /legal-notices` → `privacyNotice.version`. */
  readonly acceptedPrivacyVersion: string;
  /** Opt-in. Absent or false records nothing. */
  readonly marketingEmailConsent?: boolean;
  /** Opt-in. Absent or false records nothing. */
  readonly marketingSmsConsent?: boolean;
}

/* ---------------------------------------------------------------- sessions */

/** `POST /auth/sessions`. Signs in with a password. */
export interface LoginRequest {
  readonly email: string;
  readonly password: string;
}

export const LoginOutcome = {
  Authenticated: 'authenticated',
  MfaRequired: 'mfa_required',
} as const;
export type LoginOutcome = (typeof LoginOutcome)[keyof typeof LoginOutcome];

/** `201` from `POST /auth/sessions` and `POST /auth/tokens`. */
export interface AuthTokensResponse {
  readonly outcome: 'authenticated';
  readonly tokenType: 'Bearer';
  /** Send as `Authorization: Bearer <accessToken>`. Short-lived. */
  readonly accessToken: string;
  readonly accessTokenExpiresInSeconds: number;
  /**
   * Single use. Exchange it at `POST /auth/tokens` for a new pair and discard
   * it. Presenting a used one again revokes the whole session, so a client
   * must never send two refreshes at once.
   */
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: IsoDateTime;
  readonly sessionId: Uuid;
  readonly assuranceLevel: AssuranceLevel;
}

/** `POST /auth/tokens`. Rotates the refresh token. */
export interface TokenRefreshRequest {
  readonly refreshToken: string;
}

/** One entry in `GET /me/sessions`. */
export interface SessionView {
  readonly id: Uuid;
  /** True for the session the request was made with. */
  readonly isCurrent: boolean;
  readonly assuranceLevel: AssuranceLevel;
  readonly authenticationMethods: readonly AuthenticationMethod[];
  readonly createdAt: IsoDateTime;
  readonly lastRefreshedAt: IsoDateTime | null;
  readonly expiresAt: IsoDateTime;
  readonly userAgent: string | null;
  readonly sourceAddress: string | null;
}

/* ---------------------------------------------------------------- recovery */

/**
 * `POST /auth/password-resets`. Emails a reset link if the address belongs to
 * an active account. Always answered `202`, identically.
 */
export interface PasswordResetRequest {
  readonly email: string;
}

/**
 * `POST /auth/password-resets/confirmations`. Sets a new password from the
 * emailed link, then ends every session on the account. It does not lift a
 * sign-in lock: a lock runs its course.
 */
export interface PasswordResetConfirmationRequest {
  readonly token: string;
  readonly newPassword: string;
}

/* ----------------------------------------------------------------- step-up */

/**
 * `POST /me/step-ups`. Re-authenticates the current session before a
 * sensitive operation: changing a credential, ending another session,
 * exporting personal data.
 */
export interface StepUpRequest {
  readonly password: string;
}

export interface StepUpResponse {
  /** Sensitive operations are allowed in this session until this instant. */
  readonly stepUpValidUntil: IsoDateTime;
}

/**
 * `PUT /me/password`. Needs a recent step-up and the current password. Every
 * other session on the account is ended; this one continues.
 */
export interface PasswordChangeRequest {
  readonly currentPassword: string;
  readonly newPassword: string;
}

/* ----------------------------------------------------------------- account */

/** `GET /me` and `PATCH /me`. */
export interface CurrentUserResponse {
  readonly id: Uuid;
  readonly status: UserStatus;
  readonly email: string;
  readonly emailVerifiedAt: IsoDateTime;
  readonly displayName: string;
  readonly phone: string | null;
  readonly locale: string;
  readonly timeZone: string;
  readonly acceptedTermsVersion: string;
  readonly acceptedPrivacyVersion: string;
  /** Roles held on the account. Staff roles only take effect in a multi-factor session. */
  readonly platformRoles: readonly PlatformRole[];
  readonly createdAt: IsoDateTime;
}

/**
 * `PATCH /me`. Absent means unchanged. `phone: null` removes the number. The
 * email address is not editable here.
 */
export interface UpdateProfileRequest {
  readonly displayName?: string;
  readonly phone?: string | null;
  readonly locale?: string;
  readonly timeZone?: string;
}
