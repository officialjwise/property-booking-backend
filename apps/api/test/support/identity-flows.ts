import type {
  AuthTokensResponse,
  MfaChallengeResponse,
  PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { DataSource } from 'typeorm';
import { RetireSmsConsent1797590000000 } from '../../src/infrastructure/database/migrations/1797590000000-RetireSmsConsent';
import { ActivateMfaFactorUseCase } from '../../src/modules/identity/application/mfa/activate-mfa-factor.use-case';
import { StartTotpEnrolmentUseCase } from '../../src/modules/identity/application/mfa/start-totp-enrolment.use-case';
import { RegisterAccountUseCase } from '../../src/modules/identity/application/registration/register-account.use-case';
import { VerifyEmailUseCase } from '../../src/modules/identity/application/registration/verify-email.use-case';
import { AuthenticateAccessTokenUseCase } from '../../src/modules/identity/application/sessions/authenticate-access-token.use-case';
import { CompleteMfaSignInUseCase } from '../../src/modules/identity/application/sessions/complete-mfa-sign-in.use-case';
import type { IssuedTokens } from '../../src/modules/identity/application/sessions/session-issuer';
import { SignInUseCase } from '../../src/modules/identity/application/sessions/sign-in.use-case';
import { base32Decode, totp } from '../../src/modules/identity/domain/totp';
import { UserEntity } from '../../src/modules/identity/infrastructure/entities/user.entity';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { ORIGIN, latestLinkToken, type ApplicationHarness } from './identity-harness';

/** Long, uncommon and free of the address: passes the password policy. */
export const PASSWORD = 'tangerine osprey velvet harbour';

/** Registers and verifies through the real use-cases. Returns the user id. */
export async function createActiveUser(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
  extras: { marketingEmailConsent?: boolean } = {},
): Promise<string> {
  await harness.moduleRef.get(RegisterAccountUseCase).execute({ email, origin: ORIGIN });
  await harness.deliverOutbox();
  await harness.moduleRef.get(VerifyEmailUseCase).execute({
    token: latestLinkToken(harness.mail, email, 'email_verification'),
    password,
    displayName: 'Test Person',
    acceptedTermsVersion: harness.config.legal.termsOfServiceVersion,
    acceptedPrivacyVersion: harness.config.legal.privacyNoticeVersion,
    ...extras,
    origin: ORIGIN,
  });
  const user = await harness.dataSource
    .getRepository(UserEntity)
    .findOneByOrFail({ emailNormalized: email.toLowerCase() });
  return user.id;
}

/** Registers without completing verification. Returns the user id. */
export async function createPendingUser(
  harness: ApplicationHarness,
  email: string,
): Promise<string> {
  await harness.moduleRef.get(RegisterAccountUseCase).execute({ email, origin: ORIGIN });
  const user = await harness.dataSource
    .getRepository(UserEntity)
    .findOneByOrFail({ emailNormalized: email.toLowerCase() });
  return user.id;
}

/** The password step of signing in, whatever it answers. */
export function passwordStep(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
): Promise<IssuedTokens | MfaChallengeResponse> {
  return harness.moduleRef.get(SignInUseCase).execute({ email, password, origin: ORIGIN });
}

/** Signs in an account without two-step verification. */
export async function signIn(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
): Promise<IssuedTokens> {
  const response = await passwordStep(harness, email, password);
  if (response.outcome !== 'authenticated') {
    throw new Error(`Expected a session for ${email}, got a second-factor challenge`);
  }
  return response;
}

/** The password step of an account with two-step verification. */
export async function challengeFor(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
): Promise<MfaChallengeResponse> {
  const response = await passwordStep(harness, email, password);
  if (response.outcome !== 'mfa_required') {
    throw new Error(`Expected a second-factor challenge for ${email}, got a session`);
  }
  return response;
}

export function subjectOf(harness: ApplicationHarness, accessToken: string): Promise<UserSubject> {
  return harness.moduleRef.get(AuthenticateAccessTokenUseCase).execute(accessToken);
}

/* --------------------------------------------------------------------- MFA */

export interface Authenticator {
  readonly factorId: string;
  readonly secret: Buffer;
  readonly recoveryCodes: readonly string[];
}

/** The code an authenticator shows at the harness clock's current instant. */
export function codeNow(harness: ApplicationHarness, secret: Buffer): string {
  return totp(secret, Math.floor(harness.clock.nowMs() / 1_000));
}

/**
 * The code for the next time step. Moves the clock on thirty seconds first,
 * as a person waiting for the next code would, so no code is ever reused.
 */
export function nextCode(harness: ApplicationHarness, secret: Buffer): string {
  harness.clock.advanceSeconds(30);
  return codeNow(harness, secret);
}

/** Enrols and confirms an authenticator through the use-cases, from a fresh session. */
export async function enableTotp(
  harness: ApplicationHarness,
  tokens: Pick<AuthTokensResponse, 'accessToken'>,
): Promise<Authenticator> {
  const subject = await subjectOf(harness, tokens.accessToken);
  const enrolment = await harness.moduleRef.get(StartTotpEnrolmentUseCase).execute(subject, ORIGIN);
  const secret = base32Decode(enrolment.secret);
  const activation = await harness.moduleRef
    .get(ActivateMfaFactorUseCase)
    .execute(subject, enrolment.factor.id, codeNow(harness, secret), ORIGIN);
  return { factorId: enrolment.factor.id, secret, recoveryCodes: activation.recoveryCodes };
}

/** Both steps of signing in with an authenticator. */
export async function signInWithTotp(
  harness: ApplicationHarness,
  email: string,
  secret: Buffer,
  password = PASSWORD,
): Promise<IssuedTokens> {
  const challenge = await challengeFor(harness, email, password);
  return harness.moduleRef.get(CompleteMfaSignInUseCase).execute({
    challengeToken: challenge.challengeToken,
    code: nextCode(harness, secret),
    origin: ORIGIN,
  });
}

export interface StaffMember {
  readonly userId: string;
  readonly authenticator: Authenticator;
  /** A multi-factor session, freshly authenticated. */
  readonly tokens: IssuedTokens;
}

/**
 * An account with two-step verification and staff roles, signed in with both
 * factors. Roles are inserted as a bootstrap script would: `granted_by` null.
 */
export async function createStaffMember(
  harness: ApplicationHarness,
  email: string,
  roles: readonly PlatformRole[],
): Promise<StaffMember> {
  const userId = await createActiveUser(harness, email);
  const authenticator = await enableTotp(harness, await signIn(harness, email));
  for (const role of roles) {
    await harness.dataSource.query(
      `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
       VALUES ($1, $2, now(), NULL)`,
      [userId, role],
    );
  }
  return {
    userId,
    authenticator,
    tokens: await signInWithTotp(harness, email, authenticator.secret),
  };
}

/**
 * A grant of marketing by SMS, as a database holds one from before CR-002
 * retired it: written with the retirement's constraint reverted, then the
 * migration applied over it, exactly as it ran on a populated database. One
 * transaction, so no other test ever sees the constraint missing.
 */
export async function grantSmsMarketingBeforeRetirement(
  dataSource: DataSource,
  userId: string,
): Promise<void> {
  const migration = new RetireSmsConsent1797590000000();
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    await migration.down(runner);
    await runner.query(
      `INSERT INTO consent_records (user_id, purpose, decision, lawful_basis, notice_version,
                                    capture_mechanism, recorded_at, correlation_id)
       VALUES ($1, 'marketing_sms', 'granted', 'consent', '2026-12-01', 'registration_form',
               now(), 'before-retirement')`,
      [userId],
    );
    await migration.up(runner);
    await runner.commitTransaction();
  } catch (error) {
    await runner.rollbackTransaction();
    throw error;
  } finally {
    await runner.release();
  }
}
