import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  API_BASE_PATH,
  type AuthTokensResponse,
  type LegalNoticesResponse,
  type MfaChallengeResponse,
  type MfaFactorActivationResponse,
  type PlatformRole,
  type TotpEnrolmentResponse,
} from '@officialjwise/property-booking-contracts';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { createApp } from '../../src/bootstrap/create-app';
import { MembershipResolverRegistry } from '../../src/modules/authorization/application/membership-resolver.registry';
import { base32Decode, totp } from '../../src/modules/identity/domain/totp';
import type { OrganizationMembership } from '../../src/modules/authorization/domain/subject';
import { EMAIL_SENDER } from '../../src/modules/identity/domain/ports';
import type { MemoryEmailSender } from '../../src/modules/identity/infrastructure/email-senders';
import { OutboxRelayService } from '../../src/modules/outbox/application/outbox-relay.service';
import { drainOutbox } from './outbox';
import { getTestDataSource, truncateAll } from '../database-harness';
import { PASSWORD } from './identity-flows';
import { latestLinkToken } from './identity-harness';

/**
 * The production application over HTTP, assembled by the same `createApp()`
 * that `main.ts` uses. Nothing is overridden: emails go to the in-memory
 * driver because the test configuration selects it.
 */
export interface HttpHarness {
  readonly app: NestExpressApplication;
  readonly mail: MemoryEmailSender;
  readonly http: () => TestAgent;
  deliverOutbox(): Promise<void>;
  /**
   * Gives users organization memberships, as the organizations module will
   * from phase 2, so cross-organization denial can be exercised now.
   */
  setMemberships(memberships: ReadonlyMap<string, readonly OrganizationMembership[]>): void;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export interface HttpBootOptions {
  /**
   * Boots with the dormant guest-payment path on (ADR-0010), for the specs
   * that still prove it. The configuration is read once, at boot, so the
   * variable is set only for that moment and put back.
   */
  readonly guestPayments?: boolean;
  /** `FEATURE_PARTNER_FEED`: on unless a suite turns it off, whatever the local `.env` says. */
  readonly partnerFeed?: boolean;
  /** `FEATURE_REFERRAL_TRACKING`: on unless a suite turns it off. */
  readonly referralTracking?: boolean;
  /** `CORS_ORIGINS`, for a suite whose result depends on it; otherwise the environment's. */
  readonly corsOrigins?: string;
}

export async function bootHttp(options: HttpBootOptions = {}): Promise<HttpHarness> {
  const previous = process.env.FEATURE_GUEST_PAYMENTS;
  const previousFeed = process.env.FEATURE_PARTNER_FEED;
  const previousReferrals = process.env.FEATURE_REFERRAL_TRACKING;
  const previousOrigins = process.env.CORS_ORIGINS;
  if (options.corsOrigins !== undefined) process.env.CORS_ORIGINS = options.corsOrigins;
  process.env.FEATURE_GUEST_PAYMENTS = options.guestPayments === true ? 'true' : 'false';
  process.env.FEATURE_PARTNER_FEED = options.partnerFeed === false ? 'false' : 'true';
  process.env.FEATURE_REFERRAL_TRACKING = options.referralTracking === false ? 'false' : 'true';
  let created: Awaited<ReturnType<typeof createApp>>;
  try {
    created = await createApp();
  } finally {
    if (previous === undefined) delete process.env.FEATURE_GUEST_PAYMENTS;
    else process.env.FEATURE_GUEST_PAYMENTS = previous;
    if (previousFeed === undefined) delete process.env.FEATURE_PARTNER_FEED;
    else process.env.FEATURE_PARTNER_FEED = previousFeed;
    if (previousReferrals === undefined) delete process.env.FEATURE_REFERRAL_TRACKING;
    else process.env.FEATURE_REFERRAL_TRACKING = previousReferrals;
    if (previousOrigins === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = previousOrigins;
  }
  const { app } = created;
  await app.init();

  const relay = app.get(OutboxRelayService);
  const mail = app.get<MemoryEmailSender>(EMAIL_SENDER);
  let memberships: ReadonlyMap<string, readonly OrganizationMembership[]> = new Map();
  app
    .get(MembershipResolverRegistry)
    .register((userId) => Promise.resolve(memberships.get(userId) ?? []));

  return {
    app,
    mail,
    http: () => request(app.getHttpServer()),
    deliverOutbox: () => drainOutbox(relay),
    setMemberships(next) {
      memberships = next;
    },
    async reset() {
      await truncateAll(await getTestDataSource());
      mail.clear();
      memberships = new Map();
    },
    close: () => app.close(),
  };
}

export const api = (path: string): string => `${API_BASE_PATH}${path}`;

export async function legalNotices(harness: HttpHarness): Promise<LegalNoticesResponse> {
  const response = await harness.http().get(api('/legal-notices')).expect(200);
  return response.body as LegalNoticesResponse;
}

/** Registers and completes verification over HTTP. */
export async function registerOverHttp(
  harness: HttpHarness,
  email: string,
  password = PASSWORD,
): Promise<void> {
  await harness.http().post(api('/auth/registrations')).send({ email }).expect(202);
  await harness.deliverOutbox();
  const notices = await legalNotices(harness);
  await harness
    .http()
    .post(api('/auth/email-verifications'))
    .send({
      token: latestLinkToken(harness.mail, email, 'email_verification'),
      password,
      displayName: 'Test Person',
      acceptedTermsVersion: notices.termsOfService.version,
      acceptedPrivacyVersion: notices.privacyNotice.version,
    })
    .expect(204);
}

/** A token response, and the refresh cookie it set. */
export interface SignedInOverHttp extends AuthTokensResponse {
  /** `pmtp_refresh=…`, as a `Cookie` header sends it. */
  readonly refreshCookie: string;
}

export async function signInOverHttp(
  harness: HttpHarness,
  email: string,
  password = PASSWORD,
): Promise<SignedInOverHttp> {
  const response = await harness
    .http()
    .post(api('/auth/sessions'))
    .send({ email, password })
    .expect(201);
  return { ...(response.body as AuthTokensResponse), refreshCookie: refreshCookieFrom(response) };
}

/** Every `Set-Cookie` line of a response. */
export function setCookies(response: { headers: Record<string, unknown> }): string[] {
  const header = response.headers['set-cookie'];
  return Array.isArray(header) ? header.map(String) : typeof header === 'string' ? [header] : [];
}

/** The `pmtp_refresh` cookie a token response set, as a `Cookie` header sends it. */
export function refreshCookieFrom(response: { headers: Record<string, unknown> }): string {
  const line = setCookies(response).find((cookie) => cookie.startsWith('pmtp_refresh='));
  if (line === undefined) {
    throw new Error('The response set no pmtp_refresh cookie');
  }
  return line.split(';')[0]!;
}

export const bearer = (tokens: Pick<AuthTokensResponse, 'accessToken'>): string =>
  `Bearer ${tokens.accessToken}`;

/* --------------------------------------------------------------------- MFA */

export interface HttpAuthenticator {
  readonly factorId: string;
  readonly secret: Buffer;
  readonly recoveryCodes: readonly string[];
}

/**
 * The authenticator code `steps` time steps from now, by the real clock the
 * application runs on. A step ahead is inside the drift window and later than
 * any code accepted so far, so it works exactly once per test.
 */
export const codeAt = (secret: Buffer, steps = 0): string =>
  totp(secret, Math.floor(Date.now() / 1_000) + steps * 30);

/** Sets up and confirms an authenticator from a freshly signed-in session. */
export async function enableTotpOverHttp(
  harness: HttpHarness,
  tokens: Pick<AuthTokensResponse, 'accessToken'>,
): Promise<HttpAuthenticator> {
  const enrolment = (
    await harness
      .http()
      .post(api('/me/mfa-factors'))
      .set('Authorization', bearer(tokens))
      .send({})
      .expect(201)
  ).body as TotpEnrolmentResponse;
  const secret = base32Decode(enrolment.secret);
  const activation = (
    await harness
      .http()
      .post(api(`/me/mfa-factors/${enrolment.factor.id}/activations`))
      .set('Authorization', bearer(tokens))
      .send({ code: codeAt(secret) })
      .expect(201)
  ).body as MfaFactorActivationResponse;
  return { factorId: enrolment.factor.id, secret, recoveryCodes: activation.recoveryCodes };
}

/** The password step of an account with two-step verification: a 202 challenge. */
export async function challengeOverHttp(
  harness: HttpHarness,
  email: string,
  password = PASSWORD,
): Promise<MfaChallengeResponse> {
  const response = await harness
    .http()
    .post(api('/auth/sessions'))
    .send({ email, password })
    .expect(202);
  return response.body as MfaChallengeResponse;
}

/** Both steps of signing in, the second with a code one step ahead. */
export async function signInWithTotpOverHttp(
  harness: HttpHarness,
  email: string,
  secret: Buffer,
): Promise<AuthTokensResponse> {
  const challenge = await challengeOverHttp(harness, email);
  const response = await harness
    .http()
    .post(api('/auth/mfa-verifications'))
    .send({ challengeToken: challenge.challengeToken, code: codeAt(secret, 1) })
    .expect(201);
  return response.body as AuthTokensResponse;
}

/** A staff role inserted as a bootstrap script would; the account must have an authenticator. */
export async function grantRoleDirectly(userId: string, role: PlatformRole): Promise<void> {
  await (
    await getTestDataSource()
  ).query(
    `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
     VALUES ($1, $2, now(), NULL)`,
    [userId, role],
  );
}

export async function userIdOf(
  harness: HttpHarness,
  tokens: Pick<AuthTokensResponse, 'accessToken'>,
): Promise<string> {
  const response = await harness
    .http()
    .get(api('/me'))
    .set('Authorization', bearer(tokens))
    .expect(200);
  return (response.body as { id: string }).id;
}
