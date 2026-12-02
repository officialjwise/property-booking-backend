import {
  ErrorCode,
  Header,
  UserStatus,
  type AuthTokensResponse,
  type CurrentUserResponse,
  type CursorPage,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import { PASSWORD } from '../support/identity-flows';
import { latestLinkToken } from '../support/identity-harness';
import {
  api,
  bearer,
  bootHttp,
  legalNotices,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/**
 * The account journey as a client lives it: register, verify, sign in,
 * refresh, use a protected route, sign out. ACC-001 to ACC-023.
 */
describe('identity journey (e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('registers, verifies, signs in, refreshes, uses the account and signs out', async () => {
    const http = harness.http;

    // Register: accepted, and a link goes to the inbox.
    await http()
      .post(api('/auth/registrations'))
      .send({ email: 'journey@example.test' })
      .expect(202, {
        status: 'accepted',
      });
    await harness.deliverOutbox();
    const token = latestLinkToken(harness.mail, 'journey@example.test', 'email_verification');

    // Verify: the inbox owner sets the password, profile and consents.
    const notices = await legalNotices(harness);
    await http()
      .post(api('/auth/email-verifications'))
      .send({
        token,
        password: PASSWORD,
        displayName: 'Ama Mensah',
        phone: '+233201234567',
        acceptedTermsVersion: notices.termsOfService.version,
        acceptedPrivacyVersion: notices.privacyNotice.version,
        marketingEmailConsent: true,
      })
      .expect(204);

    // Sign in.
    const signIn = await http()
      .post(api('/auth/sessions'))
      .send({ email: 'Journey@Example.test', password: PASSWORD })
      .expect(201);
    expect(signIn.headers['cache-control']).toBe('no-store');
    const first = signIn.body as AuthTokensResponse;
    expect(first).toMatchObject({
      outcome: 'authenticated',
      tokenType: 'Bearer',
      accessTokenExpiresInSeconds: 900,
      assuranceLevel: 'aal1',
    });

    // Refresh: a new pair; the old refresh token is spent.
    const refreshed = await http()
      .post(api('/auth/tokens'))
      .send({ refreshToken: first.refreshToken })
      .expect(201);
    const second = refreshed.body as AuthTokensResponse;
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.refreshToken).not.toBe(first.refreshToken);

    // A protected route, with the refreshed access token.
    const me = await http().get(api('/me')).set('Authorization', bearer(second)).expect(200);
    expect(me.body as CurrentUserResponse).toEqual({
      id: expect.any(String),
      status: UserStatus.Active,
      email: 'journey@example.test',
      emailVerifiedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      displayName: 'Ama Mensah',
      phone: '+233201234567',
      locale: 'en-GH',
      timeZone: 'Africa/Accra',
      acceptedTermsVersion: notices.termsOfService.version,
      acceptedPrivacyVersion: notices.privacyNotice.version,
      platformRoles: [],
      mfa: { isEnabled: false, recoveryCodesRemaining: 0 },
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });

    // Update the profile.
    const updated = await http()
      .patch(api('/me'))
      .set('Authorization', bearer(second))
      .send({ displayName: 'Ama K. Mensah', phone: null, timeZone: 'Europe/London' })
      .expect(200);
    expect(updated.body).toMatchObject({
      displayName: 'Ama K. Mensah',
      phone: null,
      timeZone: 'Europe/London',
    });

    // The session list shows this session as current.
    const sessions = await http()
      .get(api('/me/sessions'))
      .set('Authorization', bearer(second))
      .expect(200);
    const page = sessions.body as CursorPage<SessionView>;
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: first.sessionId,
      isCurrent: true,
      assuranceLevel: 'aal1',
    });
    expect(page.pageInfo).toEqual({ nextCursor: null, hasNextPage: false, limit: 20 });

    // Sign out: both tokens stop working at once.
    await http()
      .delete(api('/me/sessions/current'))
      .set('Authorization', bearer(second))
      .expect(204);
    await http().get(api('/me')).set('Authorization', bearer(second)).expect(401);
    await http().post(api('/auth/tokens')).send({ refreshToken: second.refreshToken }).expect(401);
  });

  it('kills the session family when a used refresh token is presented again (ACC-020)', async () => {
    await registerOverHttp(harness, 'replay@example.test');
    const first = await signInOverHttp(harness, 'replay@example.test');
    const second = (
      await harness
        .http()
        .post(api('/auth/tokens'))
        .send({ refreshToken: first.refreshToken })
        .expect(201)
    ).body as AuthTokensResponse;

    const replay = await harness
      .http()
      .post(api('/auth/tokens'))
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    expect(replay.body.error.code).toBe(ErrorCode.TOKEN_REUSE_DETECTED);

    await harness.http().get(api('/me')).set('Authorization', bearer(second)).expect(401);
    const successor = await harness
      .http()
      .post(api('/auth/tokens'))
      .send({ refreshToken: second.refreshToken })
      .expect(401);
    expect(successor.body.error.code).toBe(ErrorCode.TOKEN_REUSE_DETECTED);
  });

  it('paginates the session list with an opaque cursor', async () => {
    await registerOverHttp(harness, 'many@example.test');
    const sessions: AuthTokensResponse[] = [];
    for (let n = 0; n < 3; n += 1) {
      sessions.push(await signInOverHttp(harness, 'many@example.test'));
    }
    const auth = bearer(sessions[2]!);

    const firstPage = (
      await harness.http().get(api('/me/sessions?limit=2')).set('Authorization', auth).expect(200)
    ).body as CursorPage<SessionView>;
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.pageInfo.hasNextPage).toBe(true);

    const secondPage = (
      await harness
        .http()
        .get(api(`/me/sessions?limit=2&cursor=${firstPage.pageInfo.nextCursor ?? ''}`))
        .set('Authorization', auth)
        .expect(200)
    ).body as CursorPage<SessionView>;
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.pageInfo.hasNextPage).toBe(false);

    const seen = [...firstPage.items, ...secondPage.items].map((item) => item.id).sort();
    expect(seen).toEqual(sessions.map((tokens) => tokens.sessionId).sort());
  });

  it('rejects a page size above the maximum rather than clamping it', async () => {
    await registerOverHttp(harness, 'limit@example.test');
    const tokens = await signInOverHttp(harness, 'limit@example.test');

    const response = await harness
      .http()
      .get(api('/me/sessions?limit=101'))
      .set('Authorization', bearer(tokens))
      .expect(422);
    expect(response.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    await harness
      .http()
      .get(api('/me/sessions?colour=blue'))
      .set('Authorization', bearer(tokens))
      .expect(422);
  });

  it('rejects unknown fields instead of ignoring them', async () => {
    const response = await harness
      .http()
      .post(api('/auth/registrations'))
      .send({ email: 'fields@example.test', isAdmin: true })
      .expect(422);

    expect(response.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'isAdmin' })]),
    );
  });

  it('refuses a profile update that would blank the display name', async () => {
    await registerOverHttp(harness, 'blank@example.test');
    const tokens = await signInOverHttp(harness, 'blank@example.test');

    for (const displayName of [null, '', '   ']) {
      await harness
        .http()
        .patch(api('/me'))
        .set('Authorization', bearer(tokens))
        .send({ displayName })
        .expect(422);
    }
  });

  it('never returns a credential, hash or internal column', async () => {
    await registerOverHttp(harness, 'leak@example.test');
    const tokens = await signInOverHttp(harness, 'leak@example.test');

    const me = await harness
      .http()
      .get(api('/me'))
      .set('Authorization', bearer(tokens))
      .expect(200);
    const serialised = JSON.stringify(me.body);

    expect(serialised).not.toMatch(
      /argon2|password|hash|email_normalized|emailNormalized|updatedAt/i,
    );
    expect(me.headers[Header.CorrelationId]).toBeDefined();
  });

  it('serves the legal notice versions without authentication', async () => {
    const notices = await legalNotices(harness);

    expect(notices).toEqual({
      termsOfService: { version: expect.any(String) },
      privacyNotice: { version: expect.any(String) },
      marketing: { version: expect.any(String) },
    });
  });
});
