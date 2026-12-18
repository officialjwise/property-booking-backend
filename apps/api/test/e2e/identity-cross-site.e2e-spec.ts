import {
  ErrorCode,
  type CursorPage,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import type { Test } from 'supertest';
import {
  api,
  bearer,
  bootHttp,
  challengeOverHttp,
  codeAt,
  enableTotpOverHttp,
  refreshCookieFrom,
  registerOverHttp,
  setCookies,
  signInOverHttp,
  type HttpHarness,
  type SignedInOverHttp,
} from '../support/http-harness';
import { PASSWORD } from '../support/identity-flows';

/**
 * ACC-024: the routes that set or read the `pmtp_refresh` cookie refuse a
 * request a page on another site makes, whatever `SameSite` the browser
 * honours. A browser names that page in `Origin`, or says
 * `Sec-Fetch-Site: cross-site`, and no script can change either.
 */
const FRONTEND = 'https://app.example.test';
const PREVIEW = 'https://pr-12.preview.example.test';
const API_HOST = 'api.example.test';

describe('the refresh cookie refuses another site (e2e, ACC-024)', () => {
  let harness: HttpHarness;
  const email = 'cross.site@example.test';

  beforeAll(async () => {
    harness = await bootHttp({ corsOrigins: `${FRONTEND},https://*.preview.example.test` });
  });

  beforeEach(async () => {
    await harness.reset();
    await registerOverHttp(harness, email);
  });

  afterAll(async () => {
    await harness.close();
  });

  const refresh = (cookie: string): Test =>
    harness.http().post(api('/auth/tokens')).set('Cookie', cookie);

  const sessions = async (tokens: SignedInOverHttp): Promise<readonly SessionView[]> =>
    (
      (
        await harness
          .http()
          .get(api('/me/sessions'))
          .set('Authorization', bearer(tokens))
          .expect(200)
      ).body as CursorPage<SessionView>
    ).items;

  const refused = (response: { status: number; body: { error: { code: string } } }) => {
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe(ErrorCode.CROSS_SITE_REQUEST_REFUSED);
  };

  it.each([
    ['another site', { Origin: 'https://evil.example' }],
    [
      'a sibling under the same site that it does not trust',
      { Origin: 'https://other.example.test' },
    ],
    ['the trusted name over plain http', { Origin: 'http://app.example.test' }],
    ['a sandboxed frame or a redirect, which says Origin: null', { Origin: 'null' }],
    ['a browser that says cross-site and names no origin', { 'Sec-Fetch-Site': 'cross-site' }],
  ])(
    'refuses a refresh from %s, before reading the cookie, and leaves the session as it was',
    async (_label, headers) => {
      const signedIn = await signInOverHttp(harness, email);

      const response = await refresh(signedIn.refreshCookie).set(headers);
      refused(response);
      expect(setCookies(response)).toEqual([]);

      // The cookie was not used: it still refreshes, once, from the frontend.
      const next = await refresh(signedIn.refreshCookie).set('Origin', FRONTEND).expect(201);
      expect(refreshCookieFrom(next)).not.toBe(signedIn.refreshCookie);
    },
  );

  it.each([
    ['the frontend', { Origin: FRONTEND }],
    ['a preview the pattern trusts', { Origin: PREVIEW }],
    ['a page on the API itself', { Origin: `http://${API_HOST}`, Host: API_HOST }],
    ['the frontend, which says same-site', { Origin: FRONTEND, 'Sec-Fetch-Site': 'same-site' }],
    ['a client that is not a browser, which names no origin', {}],
  ])('refreshes from %s', async (_label, headers) => {
    const signedIn = await signInOverHttp(harness, email);

    const response = await refresh(signedIn.refreshCookie).set(headers).expect(201);
    expect(refreshCookieFrom(response)).not.toBe(signedIn.refreshCookie);
  });

  it('refuses signing in from another site, and opens no session and sets no cookie', async () => {
    const signedIn = await signInOverHttp(harness, email);

    const response = await harness
      .http()
      .post(api('/auth/sessions'))
      .set('Origin', 'https://evil.example')
      .send({ email, password: PASSWORD });
    refused(response);
    expect(setCookies(response)).toEqual([]);
    expect(await sessions(signedIn)).toHaveLength(1);

    await harness
      .http()
      .post(api('/auth/sessions'))
      .set('Origin', FRONTEND)
      .send({ email, password: PASSWORD })
      .expect(201);
    expect(await sessions(signedIn)).toHaveLength(2);
  });

  it('refuses the second factor from another site, and the challenge still works from the frontend', async () => {
    const first = await signInOverHttp(harness, email);
    const { secret } = await enableTotpOverHttp(harness, first);
    const challenge = await challengeOverHttp(harness, email);

    const response = await harness
      .http()
      .post(api('/auth/mfa-verifications'))
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ challengeToken: challenge.challengeToken, code: codeAt(secret, 1) });
    refused(response);
    expect(setCookies(response)).toEqual([]);

    const verified = await harness
      .http()
      .post(api('/auth/mfa-verifications'))
      .set('Origin', FRONTEND)
      .send({ challengeToken: challenge.challengeToken, code: codeAt(secret, 1) })
      .expect(201);
    expect(refreshCookieFrom(verified)).toMatch(/^pmtp_refresh=/);
  });

  it('authenticates nothing else by the cookie: a route that changes state needs the bearer token', async () => {
    const signedIn = await signInOverHttp(harness, email);

    const response = await harness
      .http()
      .delete(api('/me/sessions/current'))
      .set('Cookie', signedIn.refreshCookie)
      .set('Origin', FRONTEND)
      .expect(401);
    expect(response.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
    expect(await sessions(signedIn)).toHaveLength(1);
  });
});
