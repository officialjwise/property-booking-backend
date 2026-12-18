import type { IsoDateTime, Uuid } from './common/branded';
import type {
  AssuranceLevel,
  AuthenticationMethod,
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  LawfulBasis,
  MfaFactorStatus,
  MfaFactorType,
  PlatformRole,
  RecordedConsentPurpose,
  UserStatus,
} from './enums';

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

/** `201` from `POST /auth/sessions`, `POST /auth/mfa-verifications` and `POST /auth/tokens`. */
export interface AuthTokensResponse {
  readonly outcome: 'authenticated';
  readonly tokenType: 'Bearer';
  /** Send as `Authorization: Bearer <accessToken>`. Short-lived. */
  readonly accessToken: string;
  readonly accessTokenExpiresInSeconds: number;
  /**
   * When the session ends at the latest. The refresh token itself is never in
   * a body: it is the HttpOnly `pmtp_refresh` cookie, which no script can
   * read. Make sign-in, `POST /auth/mfa-verifications`, `POST /auth/tokens`
   * and `DELETE /me/sessions/current` with `credentials: 'include'`, and the
   * browser keeps and sends it. Each refresh token works once, and presenting
   * a used one revokes the whole session, so never send two refreshes at once.
   */
  readonly refreshTokenExpiresAt: IsoDateTime;
  readonly sessionId: Uuid;
  readonly assuranceLevel: AssuranceLevel;
}

/**
 * `202` from `POST /auth/sessions` when the account has a second factor. The
 * password was right; finish signing in at `POST /auth/mfa-verifications`
 * within five minutes. No session exists yet.
 */
export interface MfaChallengeResponse {
  readonly outcome: 'mfa_required';
  readonly challengeToken: string;
  readonly challengeExpiresAt: IsoDateTime;
  readonly methods: readonly AuthenticationMethod[];
}

/** What `POST /auth/sessions` answers. Switch on `outcome`. */
export type LoginResponse = AuthTokensResponse | MfaChallengeResponse;

/**
 * `POST /auth/mfa-verifications`. Completes a sign-in with exactly one of a
 * six-digit authenticator code or a recovery code. A recovery code works once.
 */
export interface MfaVerificationRequest {
  readonly challengeToken: string;
  readonly code?: string;
  readonly recoveryCode?: string;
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
  /** For an account without a second factor. */
  readonly password?: string;
  /** For an account with one: the authenticator code... */
  readonly code?: string;
  /** ...or, without the authenticator, a recovery code. */
  readonly recoveryCode?: string;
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
  readonly mfa: MfaSummary;
  readonly createdAt: IsoDateTime;
}

export interface MfaSummary {
  readonly isEnabled: boolean;
  /** Unused recovery codes left. Regenerate before they run out. */
  readonly recoveryCodesRemaining: number;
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

/* -------------------------------------------------------------------- MFA */

/** One entry in `GET /me/mfa-factors`. */
export interface MfaFactorView {
  readonly id: Uuid;
  readonly type: MfaFactorType;
  readonly status: MfaFactorStatus;
  readonly createdAt: IsoDateTime;
  readonly activatedAt: IsoDateTime | null;
}

/**
 * `POST /me/mfa-factors`. A pending authenticator. The secret is shown here
 * once: render `otpauthUri` as a QR code, or show `secret` for typing. It
 * takes effect only when confirmed at `POST /me/mfa-factors/{id}/activations`.
 */
export interface TotpEnrolmentResponse {
  readonly factor: MfaFactorView;
  readonly secret: string;
  readonly otpauthUri: string;
}

/** `POST /me/mfa-factors/{id}/activations`. The first code from the authenticator. */
export interface MfaFactorActivationRequest {
  readonly code: string;
}

/**
 * The active factor and ten recovery codes, shown this once. Each code is
 * `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`; it is accepted in any case, with or without
 * the hyphens. Tell the person
 * to store the codes somewhere other than the device with the authenticator.
 */
export interface MfaFactorActivationResponse {
  readonly factor: MfaFactorView;
  readonly recoveryCodes: readonly string[];
}

/** `POST /me/mfa-recovery-codes`. A fresh set; every earlier code stops working. */
export interface RecoveryCodesResponse {
  readonly recoveryCodes: readonly string[];
  readonly generatedAt: IsoDateTime;
}

/* ----------------------------------------------------------------- consent */

/** A person's current position on one purpose: their latest decision, if any. */
export interface ConsentState {
  /** Null when the person has never been asked. */
  readonly decision: ConsentDecision | null;
  readonly noticeVersion: string | null;
  readonly decidedAt: IsoDateTime | null;
  readonly lawfulBasis: LawfulBasis;
  /**
   * The notice version in force, which a new decision must name. A granted
   * decision on an older version means the person should be asked again.
   */
  readonly currentNoticeVersion: string;
  /**
   * Whether it can be withdrawn at `POST /me/consent-records`. Marketing can;
   * the terms and the privacy notice end only with the account.
   */
  readonly isWithdrawable: boolean;
}

/**
 * `GET /me/consents`. Every purpose decided on the account. Location sharing
 * is not among them: it is consented per viewing, never account-wide.
 */
export interface ConsentStateResponse {
  readonly termsOfService: ConsentState;
  readonly privacyNotice: ConsentState;
  readonly marketingEmail: ConsentState;
}

/** One entry in `GET /me/consent-records`, newest first. Records are never edited. */
export interface ConsentRecordView {
  readonly id: Uuid;
  /**
   * A retired purpose (`marketing_sms`) appears only in a decision made before
   * it was retired. Show it as history; never offer it.
   */
  readonly purpose: RecordedConsentPurpose;
  readonly decision: ConsentDecision;
  readonly lawfulBasis: LawfulBasis;
  readonly noticeVersion: string;
  readonly captureMechanism: ConsentCaptureMechanism;
  readonly recordedAt: IsoDateTime;
}

/**
 * `POST /me/consent-records`. A new decision, appended beside the earlier
 * ones (ACC-034). Grant or withdraw marketing; accept a newer version of the
 * terms or the privacy notice. `noticeVersion` must be the one in force.
 */
export interface ConsentDecisionRequest {
  readonly purpose: ConsentPurpose;
  readonly decision: ConsentDecision;
  readonly noticeVersion: string;
}

/* ---------------------------------------------------------- administration */

/** `POST /admin/users/{userId}/suspensions` and `/reinstatements`. */
export interface AccountStatusChangeRequest {
  /** Recorded in the audit trail. */
  readonly reason: string;
}

export interface AccountStatusChangeResponse {
  readonly userId: Uuid;
  readonly status: UserStatus;
  readonly changedAt: IsoDateTime;
}

/** `POST /admin/users/{userId}/platform-roles`. The person must have an active second factor. */
export interface PlatformRoleGrantRequest {
  readonly role: PlatformRole;
}

export interface PlatformRoleAssignmentView {
  readonly userId: Uuid;
  readonly role: PlatformRole;
  readonly grantedAt: IsoDateTime;
  readonly grantedBy: Uuid | null;
}
