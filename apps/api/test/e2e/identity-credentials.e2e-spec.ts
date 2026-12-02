import { ErrorCode, type AuthTokensResponse } from '@officialjwise/property-booking-contracts';
import { getTestDataSource } from '../database-harness';
import { PASSWORD } from '../support/identity-flows';
import { latestLinkToken } from '../support/identity-harness';
import {
  api,
  bearer,
  bootHttp,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/** ACC-016, ACC-017, ACC-029, ACC-031, as a client lives them. */
describe('password reset, password change and step-up (e2e)', () => {
  let harness: HttpHarness;
  const NEW_PASSWORD = 'marigold lantern quietly drifting';

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  /** As if the session signed in ten minutes ago: outside the step-up window. */
  async function makeStale(tokens: AuthTokensResponse): Promise<void> {
    await (
      await getTestDataSource()
    ).query(
      `UPDATE sessions SET authenticated_at = now() - interval '10 minutes', step_up_at = NULL WHERE id = $1`,
      [tokens.sessionId],
    );
  }

  it('resets a forgotten password from the emailed link, ending every session', async () => {
    await registerOverHttp(harness, 'forgot@example.test');
    const before = await signInOverHttp(harness, 'forgot@example.test');

    await harness
      .http()
      .post(api('/auth/password-resets'))
      .send({ email: 'forgot@example.test' })
      .expect(202, {
        status: 'accepted',
      });
    await harness.deliverOutbox();
    const token = latestLinkToken(harness.mail, 'forgot@example.test', 'password_reset');

    await harness
      .http()
      .post(api('/auth/password-resets/confirmations'))
      .send({ token, newPassword: NEW_PASSWORD })
      .expect(204);

    await harness.http().get(api('/me')).set('Authorization', bearer(before)).expect(401);
    await harness
      .http()
      .post(api('/auth/tokens'))
      .send({ refreshToken: before.refreshToken })
      .expect(401);
    await harness
      .http()
      .post(api('/auth/sessions'))
      .send({ email: 'forgot@example.test', password: PASSWORD })
      .expect(401);
    await signInOverHttp(harness, 'forgot@example.test', NEW_PASSWORD);

    // The link is spent.
    const again = await harness
      .http()
      .post(api('/auth/password-resets/confirmations'))
      .send({ token, newPassword: NEW_PASSWORD })
      .expect(422);
    expect(again.body.error.code).toBe(ErrorCode.VERIFICATION_TOKEN_INVALID);
  });

  it('answers a reset request for an unknown address exactly as for a known one', async () => {
    await registerOverHttp(harness, 'known@example.test');

    const known = await harness
      .http()
      .post(api('/auth/password-resets'))
      .send({ email: 'known@example.test' });
    const unknown = await harness
      .http()
      .post(api('/auth/password-resets'))
      .send({ email: 'nobody@example.test' });

    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
  });

  describe('step-up is required on each operation that needs it (ACC-029)', () => {
    async function staleSessions() {
      await registerOverHttp(harness, 'sensitive@example.test');
      const other = await signInOverHttp(harness, 'sensitive@example.test');
      const current = await signInOverHttp(harness, 'sensitive@example.test');
      await makeStale(current);
      return { other, current };
    }

    const operations = (other: AuthTokensResponse) =>
      [
        {
          name: 'PUT /me/password',
          send: (auth: string) =>
            harness
              .http()
              .put(api('/me/password'))
              .set('Authorization', auth)
              .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD }),
        },
        {
          name: 'DELETE /me/sessions/{id}',
          send: (auth: string) =>
            harness
              .http()
              .delete(api(`/me/sessions/${other.sessionId}`))
              .set('Authorization', auth),
        },
      ] as const;

    it('refuses each with STEP_UP_REQUIRED, then allows it after a step-up', async () => {
      const { other, current } = await staleSessions();
      const auth = bearer(current);

      for (const operation of operations(other)) {
        const refused = await operation.send(auth);
        expect({
          operation: operation.name,
          status: refused.status,
          code: refused.body.error?.code,
        }).toEqual({
          operation: operation.name,
          status: 403,
          code: ErrorCode.STEP_UP_REQUIRED,
        });
      }

      const wrong = await harness
        .http()
        .post(api('/me/step-ups'))
        .set('Authorization', auth)
        .send({ password: 'not the password at all' })
        .expect(401);
      expect(wrong.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);

      const window = await harness
        .http()
        .post(api('/me/step-ups'))
        .set('Authorization', auth)
        .send({ password: PASSWORD })
        .expect(201);
      expect(Date.parse(window.body.stepUpValidUntil as string)).toBeGreaterThan(Date.now());

      for (const operation of operations(other)) {
        const allowed = await operation.send(auth);
        expect({ operation: operation.name, status: allowed.status }).toEqual({
          operation: operation.name,
          status: 204,
        });
      }
    });

    it('needs no step-up straight after signing in', async () => {
      await registerOverHttp(harness, 'fresh@example.test');
      const other = await signInOverHttp(harness, 'fresh@example.test');
      const current = await signInOverHttp(harness, 'fresh@example.test');

      await harness
        .http()
        .delete(api(`/me/sessions/${other.sessionId}`))
        .set('Authorization', bearer(current))
        .expect(204);
    });

    it('keeps the session that changed the password, and ends the others (ACC-017)', async () => {
      await registerOverHttp(harness, 'changer@example.test');
      const other = await signInOverHttp(harness, 'changer@example.test');
      const current = await signInOverHttp(harness, 'changer@example.test');

      await harness
        .http()
        .put(api('/me/password'))
        .set('Authorization', bearer(current))
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
        .expect(204);

      await harness.http().get(api('/me')).set('Authorization', bearer(current)).expect(200);
      await harness.http().get(api('/me')).set('Authorization', bearer(other)).expect(401);
    });
  });
});
