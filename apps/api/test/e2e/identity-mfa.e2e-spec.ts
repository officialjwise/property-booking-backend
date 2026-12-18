import {
  AssuranceLevel,
  AuthenticationMethod,
  ErrorCode,
  type AuthTokensResponse,
  type CurrentUserResponse,
  type CursorPage,
  type MfaFactorView,
  type RecoveryCodesResponse,
} from '@officialjwise/property-booking-contracts';
import {
  api,
  bearer,
  bootHttp,
  challengeOverHttp,
  codeAt,
  enableTotpOverHttp,
  refreshCookieFrom,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/**
 * Two-step verification over HTTP, as a client would drive it: enrol,
 * confirm, sign in with a code, step up and sign in with recovery codes,
 * regenerate them, and turn it off. ACC-026 to ACC-030.
 *
 * The application runs on the real clock here, so each authenticator code is
 * used once: the confirming code for now, then one step ahead, and recovery
 * codes after that.
 */
describe('two-step verification (e2e)', () => {
  let harness: HttpHarness;
  const http = () => harness.http();

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  const me = async (tokens: AuthTokensResponse) =>
    (await http().get(api('/me')).set('Authorization', bearer(tokens)).expect(200))
      .body as CurrentUserResponse;
  const verify = (body: Record<string, unknown>) =>
    http().post(api('/auth/mfa-verifications')).send(body);

  /** Six digits valid at no step near now. */
  function wrongCodeFor(secret: Buffer): string {
    const valid = new Set([-2, -1, 0, 1, 2].map((steps) => codeAt(secret, steps)));
    for (let candidate = 0; ; candidate += 1) {
      const code = String(candidate).padStart(6, '0');
      if (!valid.has(code)) {
        return code;
      }
    }
  }

  it('enrols, signs in with each kind of second factor, and turns it off', async () => {
    const email = 'two.step@example.test';
    await registerOverHttp(harness, email);
    const first = await signInOverHttp(harness, email);

    // Set up and confirm an authenticator. Signing in counts as a step-up.
    const { factorId, secret, recoveryCodes } = await enableTotpOverHttp(harness, first);
    expect(recoveryCodes).toHaveLength(10);
    expect((await me(first)).mfa).toEqual({ isEnabled: true, recoveryCodesRemaining: 10 });
    const factors = (
      await http().get(api('/me/mfa-factors')).set('Authorization', bearer(first)).expect(200)
    ).body as CursorPage<MfaFactorView>;
    expect(factors.items).toEqual([
      expect.objectContaining({ id: factorId, type: 'totp', status: 'active' }),
    ]);

    // The password alone now earns a challenge, not a session.
    const challenge = await challengeOverHttp(harness, email);
    expect(challenge).toMatchObject({
      outcome: 'mfa_required',
      methods: [AuthenticationMethod.Totp, AuthenticationMethod.RecoveryCode],
    });
    expect(challenge).not.toHaveProperty('accessToken');

    // A wrong code is refused and counted; the right one opens an aal2 session.
    const wrong = await verify({
      challengeToken: challenge.challengeToken,
      code: wrongCodeFor(secret),
    }).expect(401);
    expect(wrong.body.error.code).toBe(ErrorCode.MFA_INVALID);
    const verified = await verify({
      challengeToken: challenge.challengeToken,
      code: codeAt(secret, 1),
    }).expect(201);
    const second = verified.body as AuthTokensResponse;
    expect(second.assuranceLevel).toBe(AssuranceLevel.MultiFactor);
    // The second factor's session refreshes from its cookie, like a password's.
    expect(second).not.toHaveProperty('refreshToken');
    await http().post(api('/auth/tokens')).set('Cookie', refreshCookieFrom(verified)).expect(201);

    // Step-up with a recovery code; the code is then spent.
    await http()
      .post(api('/me/step-ups'))
      .set('Authorization', bearer(second))
      .send({ recoveryCode: recoveryCodes[0] })
      .expect(201);
    expect((await me(second)).mfa.recoveryCodesRemaining).toBe(9);

    // New recovery codes; the old ones stop working.
    const fresh = (
      await http()
        .post(api('/me/mfa-recovery-codes'))
        .set('Authorization', bearer(second))
        .send({})
        .expect(201)
    ).body as RecoveryCodesResponse;
    expect(fresh.recoveryCodes).toHaveLength(10);
    const stale = await challengeOverHttp(harness, email);
    const refused = await verify({
      challengeToken: stale.challengeToken,
      recoveryCode: recoveryCodes[1],
    }).expect(401);
    expect(refused.body.error.code).toBe(ErrorCode.MFA_INVALID);
    const third = (
      await verify({
        challengeToken: stale.challengeToken,
        recoveryCode: fresh.recoveryCodes[0]?.toLowerCase(),
      }).expect(201)
    ).body as AuthTokensResponse;
    expect(third.assuranceLevel).toBe(AssuranceLevel.MultiFactor);

    // Turn it off from a fresh session; the password alone signs in again.
    await http()
      .delete(api(`/me/mfa-factors/${factorId}`))
      .set('Authorization', bearer(third))
      .expect(204);
    await http().get(api('/me')).set('Authorization', bearer(second)).expect(401);
    const plain = await signInOverHttp(harness, email);
    expect(plain.assuranceLevel).toBe(AssuranceLevel.SingleFactor);
    expect((await me(plain)).mfa).toEqual({ isEnabled: false, recoveryCodesRemaining: 0 });
  });

  it('validates a second-factor answer before counting it', async () => {
    const email = 'malformed@example.test';
    await registerOverHttp(harness, email);
    const { secret } = await enableTotpOverHttp(harness, await signInOverHttp(harness, email));
    const { challengeToken } = await challengeOverHttp(harness, email);

    const neither = await verify({ challengeToken }).expect(422);
    expect(neither.body.error.details).toEqual([
      expect.objectContaining({ field: 'code|recoveryCode', rule: 'exactlyOne' }),
    ]);
    await verify({ challengeToken, code: '12345' }).expect(422);
    await verify({ challengeToken, code: codeAt(secret, 1), extra: true }).expect(422);
    // None of that cost the challenge anything.
    await verify({ challengeToken, code: codeAt(secret, 1) }).expect(201);
  });

  it('asks an enrolled account to step up with a code rather than its password', async () => {
    const email = 'stepper@example.test';
    await registerOverHttp(harness, email);
    const tokens = await signInOverHttp(harness, email);
    await enableTotpOverHttp(harness, tokens);

    const response = await http()
      .post(api('/me/step-ups'))
      .set('Authorization', bearer(tokens))
      .send({ password: 'tangerine osprey velvet harbour' })
      .expect(422);
    expect(response.body.error.details).toEqual([
      expect.objectContaining({ field: 'code', rule: 'proofKind' }),
    ]);
  });

  it('answers the sign-in challenge with a token only ever sent in a body, never cached', async () => {
    const email = 'nocache@example.test';
    await registerOverHttp(harness, email);
    await enableTotpOverHttp(harness, await signInOverHttp(harness, email));

    const response = await http()
      .post(api('/auth/sessions'))
      .send({ email, password: 'tangerine osprey velvet harbour' })
      .expect(202);

    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});
