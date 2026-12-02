import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import {
  ErrorCode,
  OrganizationRole,
  type CursorPage,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import {
  api,
  bearer,
  bootHttp,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/**
 * NFR-026: a negative authorization test on every route. "Every" is enforced
 * mechanically: the route inventory comes from the generated OpenAPI document,
 * so a route added later is covered by the no-session cases without anyone
 * remembering to add it here, and making a route public means editing the
 * allowlist below in a reviewed change.
 */
describe('authorization on every route (NFR-026, e2e)', () => {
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

  /** The only operations reachable without a session. */
  const PUBLIC_OPERATIONS = new Set([
    'GET /api/v1/health/live',
    'GET /api/v1/health/ready',
    'GET /api/v1/health/info',
    'GET /api/v1/legal-notices',
    'POST /api/v1/auth/registrations',
    'POST /api/v1/auth/email-verifications',
    'POST /api/v1/auth/sessions',
    'POST /api/v1/auth/tokens',
    'POST /api/v1/auth/password-resets',
    'POST /api/v1/auth/password-resets/confirmations',
  ]);

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

  function operations(): Array<{ method: Method; path: string; key: string }> {
    const document = buildOpenApiDocument(harness.app);
    const found: Array<{ method: Method; path: string; key: string }> = [];
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        if (item[method]) {
          found.push({ method, path, key: `${method.toUpperCase()} ${path}` });
        }
      }
    }
    return found;
  }

  /** Path parameters filled with a well-formed identifier that names nothing. */
  const concrete = (path: string) => path.replace(/\{[^}]+\}/g, randomUUID());

  function send(method: Method, path: string, authorization?: string) {
    const call = harness.http()[method](concrete(path));
    if (authorization) {
      call.set('Authorization', authorization);
    }
    return method === 'get' || method === 'delete' ? call : call.send({});
  }

  it('finds the routes it is meant to police', () => {
    const keys = operations().map((operation) => operation.key);

    expect(keys).toEqual(expect.arrayContaining([...PUBLIC_OPERATIONS]));
    expect(keys).toEqual(
      expect.arrayContaining(['GET /api/v1/me', 'DELETE /api/v1/me/sessions/{sessionId}']),
    );
  });

  it('opens exactly the allowlisted operations to a caller with no session', async () => {
    const open: string[] = [];
    for (const { method, path, key } of operations()) {
      const response = await send(method, path);
      if (response.status !== 401) {
        open.push(key);
      } else {
        expect(response.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
      }
    }

    expect(open.sort()).toEqual([...PUBLIC_OPERATIONS].sort());
  });

  describe('every protected operation refuses a bad credential', () => {
    const jwt = new JwtService({});
    const secret = () => process.env.JWT_ACCESS_SECRET ?? '';
    const claimsFor = (sub: string, sid: string, iat: number) => ({
      iss: 'pmtp',
      aud: 'pmtp-api',
      typ: 'access',
      sub,
      sid,
      iat,
      exp: iat + 900,
    });

    function protectedOperations() {
      return operations().filter((operation) => !PUBLIC_OPERATIONS.has(operation.key));
    }

    it('refuses a token that is not a token', async () => {
      for (const { method, path } of protectedOperations()) {
        const response = await send(method, path, 'Bearer not.a.jwt');
        expect(response.status).toBe(401);
      }
    });

    it('refuses a token signed with the wrong secret', async () => {
      await registerOverHttp(harness, 'forge@example.test');
      const real = await signInOverHttp(harness, 'forge@example.test');
      const [, payload] = real.accessToken.split('.');
      const forged = jwt.sign(JSON.parse(Buffer.from(payload!, 'base64url').toString()) as object, {
        secret: 'an-attacker-secret-that-is-long-enough-to-sign',
        algorithm: 'HS256',
      });

      for (const { method, path } of protectedOperations()) {
        expect((await send(method, path, `Bearer ${forged}`)).status).toBe(401);
      }
    });

    it('refuses an unsigned token', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const body = Buffer.from(
        JSON.stringify(claimsFor(randomUUID(), randomUUID(), Math.floor(Date.now() / 1_000))),
      ).toString('base64url');

      for (const { method, path } of protectedOperations()) {
        expect((await send(method, path, `Bearer ${header}.${body}.`)).status).toBe(401);
      }
    });

    it('refuses an expired token with TOKEN_EXPIRED, so the client knows to refresh', async () => {
      await registerOverHttp(harness, 'expired@example.test');
      const real = await signInOverHttp(harness, 'expired@example.test');
      const [, payload] = real.accessToken.split('.');
      const { sub, sid } = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as {
        sub: string;
        sid: string;
      };
      const expired = jwt.sign(claimsFor(sub, sid, Math.floor(Date.now() / 1_000) - 3_600), {
        secret: secret(),
        algorithm: 'HS256',
      });

      for (const { method, path } of protectedOperations()) {
        const response = await send(method, path, `Bearer ${expired}`);
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe(ErrorCode.TOKEN_EXPIRED);
      }
    });

    it('refuses the token of a session that has been signed out', async () => {
      await registerOverHttp(harness, 'ended@example.test');
      const tokens = await signInOverHttp(harness, 'ended@example.test');
      await harness
        .http()
        .delete(api('/me/sessions/current'))
        .set('Authorization', bearer(tokens))
        .expect(204);

      for (const { method, path } of protectedOperations()) {
        expect((await send(method, path, bearer(tokens))).status).toBe(401);
      }
    });
  });

  describe('DELETE /me/sessions/{sessionId}', () => {
    const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    async function people() {
      for (const email of [
        'owner@example.test',
        'stranger@example.test',
        'colleague@example.test',
        'rival@example.test',
      ]) {
        await registerOverHttp(harness, email);
      }
      const [owner, stranger, colleague, rival] = await Promise.all(
        [
          'owner@example.test',
          'stranger@example.test',
          'colleague@example.test',
          'rival@example.test',
        ].map((email) => signInOverHttp(harness, email)),
      );
      const ids = async (tokens: typeof owner) =>
        (await harness.http().get(api('/me')).set('Authorization', bearer(tokens!)).expect(200))
          .body.id as string;

      // The owner and a colleague administer organization A; a rival
      // administers organization B. Phase 2 makes these real memberships.
      harness.setMemberships(
        new Map([
          [await ids(owner), [{ organizationId: ORG_A, role: OrganizationRole.Administrator }]],
          [await ids(colleague), [{ organizationId: ORG_A, role: OrganizationRole.Administrator }]],
          [await ids(rival), [{ organizationId: ORG_B, role: OrganizationRole.Administrator }]],
        ]),
      );
      return { owner: owner!, stranger: stranger!, colleague: colleague!, rival: rival! };
    }

    const revoke = (sessionId: string, authorization?: string) => {
      const call = harness.http().delete(api(`/me/sessions/${sessionId}`));
      return authorization ? call.set('Authorization', authorization) : call;
    };

    async function stillActive(owner: { accessToken: string; sessionId: string }) {
      const page = (
        await harness
          .http()
          .get(api('/me/sessions'))
          .set('Authorization', bearer(owner))
          .expect(200)
      ).body as CursorPage<SessionView>;
      return page.items.some((item) => item.id === owner.sessionId);
    }

    it('refuses a caller with no session', async () => {
      const { owner } = await people();

      const response = await revoke(owner.sessionId).expect(401);
      expect(response.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
      expect(await stillActive(owner)).toBe(true);
    });

    it('answers another user exactly as for a session that does not exist', async () => {
      const { owner, stranger } = await people();

      const forOwners = await revoke(owner.sessionId, bearer(stranger)).expect(404);
      const forNobody = await revoke(randomUUID(), bearer(stranger)).expect(404);

      expect(forOwners.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect(forOwners.body.error.message).toBe(forNobody.body.error.message);
      expect(await stillActive(owner)).toBe(true);
    });

    it('refuses an administrator of another organization', async () => {
      const { owner, rival } = await people();

      await revoke(owner.sessionId, bearer(rival)).expect(404);
      expect(await stillActive(owner)).toBe(true);
    });

    it('refuses even an administrator of the owner’s own organization', async () => {
      const { owner, colleague } = await people();

      await revoke(owner.sessionId, bearer(colleague)).expect(404);
      expect(await stillActive(owner)).toBe(true);
    });

    it('lets the owner end their own session, and only that one', async () => {
      const { owner } = await people();
      const second = await signInOverHttp(harness, 'owner@example.test');

      await revoke(second.sessionId, bearer(owner)).expect(204);
      await harness.http().get(api('/me')).set('Authorization', bearer(second)).expect(401);
      expect(await stillActive(owner)).toBe(true);
    });

    it('rejects an identifier that is not a UUID as a validation failure', async () => {
      const { owner } = await people();

      const response = await revoke('not-a-uuid', bearer(owner)).expect(422);
      expect(response.body.error.details).toEqual([
        expect.objectContaining({ field: 'sessionId', rule: 'uuid' }),
      ]);
    });
  });

  it('never lists another person’s sessions', async () => {
    await registerOverHttp(harness, 'a@example.test');
    await registerOverHttp(harness, 'b@example.test');
    const a = await signInOverHttp(harness, 'a@example.test');
    const b = await signInOverHttp(harness, 'b@example.test');

    const page = (
      await harness.http().get(api('/me/sessions')).set('Authorization', bearer(b)).expect(200)
    ).body as CursorPage<SessionView>;

    expect(page.items.map((item) => item.id)).toEqual([b.sessionId]);
    expect(page.items.map((item) => item.id)).not.toContain(a.sessionId);
  });
});
