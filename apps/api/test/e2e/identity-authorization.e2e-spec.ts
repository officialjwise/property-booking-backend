import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import {
  ErrorCode,
  OrganizationRole,
  PlatformRole,
  type CursorPage,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import {
  api,
  bearer,
  bootHttp,
  enableTotpOverHttp,
  grantRoleDirectly,
  registerOverHttp,
  signInOverHttp,
  signInWithTotpOverHttp,
  userIdOf,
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
    // The wording an offer is accepted under is read before anyone signs in,
    // like the other legal notices (LEAD-018). It names no one.
    'GET /api/v1/offer-acceptance-notice',
    'POST /api/v1/auth/registrations',
    'POST /api/v1/auth/email-verifications',
    'POST /api/v1/auth/sessions',
    'POST /api/v1/auth/mfa-verifications',
    'POST /api/v1/auth/tokens',
    'POST /api/v1/auth/password-resets',
    'POST /api/v1/auth/password-resets/confirmations',
    // A signed, logged, two-minute link is its own credential (TRU-010);
    // anything else it is given answers 404. verification.e2e-spec.ts.
    'GET /api/v1/verification-evidence/{evidenceId}/content',
    // What anyone may see of an active organization (TRU-022 to TRU-025).
    'GET /api/v1/organizations/{organizationId}/public-profile',
    // A published listing, at the precision its policy allows; anything not
    // public at this instant answers 404 (PROP-035, INV-D4). public-listings.spec.ts.
    'GET /api/v1/published-listings/{listingId}',
    // A served photo variant of a public listing, never an original (PROP-028).
    'GET /api/v1/media/{mediaId}/variants/{name}',
    // Public search and the map: only public listings, at their display
    // precision, the same with or without a session (SEA-001, SEA-023).
    // search.e2e-spec.ts.
    'GET /api/v1/published-listings',
    'GET /api/v1/published-listing-clusters',
    // A photo or logo: public only for agents and active organizations,
    // otherwise 404; a token, when sent, is checked. profile-images.e2e-spec.ts.
    'GET /api/v1/users/{userId}/photo',
    'GET /api/v1/organizations/{organizationId}/logo',
    // Which nights of a published listing can be had, and nothing about why:
    // no price, no hold, and of a unit with several, how many are left only when
    // few are (RATE-018, RATE-024). stays-journey.e2e-spec.ts.
    'GET /api/v1/published-listings/{listingId}/availability',
    // A payment provider has no session. Its signature over the exact body is
    // its credential; an unsigned or mis-signed event answers 401
    // WEBHOOK_SIGNATURE_INVALID and changes nothing (BOOK-019, BOOK-020).
    // stays-journey.e2e-spec.ts.
    'POST /api/v1/payment-webhooks/sandbox',
    // The listing fees an owner or agency will be invoiced, the same for
    // everyone: amounts and the instants they apply from, never who set them
    // or why (FEE-003). listing-fees.e2e-spec.ts.
    'GET /api/v1/listing-fees',
    // An organization's storefront, its listings and its approved images:
    // public only while the organization is active and verified, its content
    // approved and its licence shown where required, otherwise 404 (ADS-001
    // to ADS-004). storefronts.spec.ts, storefronts.e2e-spec.ts.
    'GET /api/v1/storefronts/{slug}',
    'GET /api/v1/storefronts/{slug}/listings',
    'GET /api/v1/storefronts/{slug}/assets/{assetId}',
    // The rules on claims storefront text is screened against, read before
    // anyone writes one, like the other notices (ADS-006). It names no one.
    'GET /api/v1/storefront-content-standard',
    // The advertising slots, their maxima and the fixed prices in force: the
    // same for everyone, naming no advertiser (ADS-009, ADS-010).
    // advertising.e2e-spec.ts.
    'GET /api/v1/ad-placements',
    // A feature slot's promoted listings: public listings only, each labelled
    // promoted, never served to an automated client (ADS-009, ADS-012,
    // ADS-015). advertising.spec.ts, advertising.e2e-spec.ts.
    'GET /api/v1/promoted-listings',
    // A click on a promoted result, from the token the result carried: a
    // token this API did not sign answers 422, a repeat or a bot is not
    // counted, and the answer never says why (ADS-015). advertising.e2e-spec.ts.
    'POST /api/v1/ad-clicks',
    // The subscription plans on offer and their terms, seen before purchase:
    // the same for everyone, naming no subscriber (ADS-020, ADS-025).
    // subscriptions.e2e-spec.ts.
    'GET /api/v1/subscription-plans',
    // An arrival by a partner's link, from the link's signature: a link this
    // API did not sign answers 422 and records nothing; a bot, staff or the
    // listing's own organization is recorded and counted for nobody
    // (PRT-016, PRT-017, PRT-022). referrals.spec.ts, referrals.e2e-spec.ts.
    'POST /api/v1/referral-arrivals',
  ]);

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

  /** The partner surface: authenticated by a partner key, never a session (PRT-002). */
  const PARTNER_SURFACE = /^\/api\/v1\/partner\//;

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
      expect.arrayContaining([
        'GET /api/v1/me',
        'DELETE /api/v1/me/sessions/{sessionId}',
        'DELETE /api/v1/me/mfa-factors/{factorId}',
        'POST /api/v1/me/mfa-factors/{factorId}/activations',
        'POST /api/v1/admin/users/{userId}/suspensions',
        'DELETE /api/v1/admin/users/{userId}/platform-roles/{role}',
        'DELETE /api/v1/me',
        'POST /api/v1/me/consent-records',
      ]),
    );
  });

  it('opens exactly the allowlisted operations to a caller with no session', async () => {
    const open: string[] = [];
    for (const { method, path, key } of operations()) {
      const response = await send(method, path);
      // Refused for want of a session, and saying so. Any other answer means
      // the operation dealt with the caller on its own terms, which only an
      // allowlisted one may: the payment webhook, for one, checks a signature
      // instead and refuses a missing one with its own 401.
      const refusedForSession =
        response.status === 401 && response.body.error.code === ErrorCode.UNAUTHENTICATED;
      if (!refusedForSession) {
        open.push(key);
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
        // The partner surface takes a partner key and never a session
        // (PRT-002), so a session token there, live or expired, is no
        // credential at all, and refreshing it would not help: it answers
        // as for a missing key. Every other route says the token expired.
        expect({ path, code: response.body.error.code }).toEqual({
          path,
          code: PARTNER_SURFACE.test(path) ? ErrorCode.UNAUTHENTICATED : ErrorCode.TOKEN_EXPIRED,
        });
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

  describe('/me/mfa-factors/{factorId}', () => {
    const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    async function ownerWithFactor() {
      await registerOverHttp(harness, 'factor.owner@example.test');
      const owner = await signInOverHttp(harness, 'factor.owner@example.test');
      const { factorId, secret } = await enableTotpOverHttp(harness, owner);
      return { owner, factorId, secret };
    }

    async function signedIn(email: string) {
      await registerOverHttp(harness, email);
      return signInOverHttp(harness, email);
    }

    const operations = (factorId: string) => [
      (authorization: string) =>
        harness
          .http()
          .delete(api(`/me/mfa-factors/${factorId}`))
          .set('Authorization', authorization),
      (authorization: string) =>
        harness
          .http()
          .post(api(`/me/mfa-factors/${factorId}/activations`))
          .set('Authorization', authorization)
          .send({ code: '123456' }),
    ];

    it('answers another user exactly as for a factor that does not exist', async () => {
      const { factorId } = await ownerWithFactor();
      const stranger = await signedIn('factor.stranger@example.test');

      for (const [index, operation] of operations(factorId).entries()) {
        const theirs = await operation(bearer(stranger)).expect(404);
        const nobodys = await operations(randomUUID())[index]!(bearer(stranger)).expect(404);
        expect(theirs.body.error.message).toBe(nobodys.body.error.message);
      }
    });

    it('refuses administrators of the owner’s organization and of another', async () => {
      const { owner, factorId } = await ownerWithFactor();
      const colleague = await signedIn('factor.colleague@example.test');
      const rival = await signedIn('factor.rival@example.test');
      harness.setMemberships(
        new Map([
          [
            await userIdOf(harness, owner),
            [{ organizationId: ORG, role: OrganizationRole.Administrator }],
          ],
          [
            await userIdOf(harness, colleague),
            [{ organizationId: ORG, role: OrganizationRole.Administrator }],
          ],
          [
            await userIdOf(harness, rival),
            [{ organizationId: randomUUID(), role: OrganizationRole.Administrator }],
          ],
        ]),
      );

      for (const caller of [colleague, rival]) {
        for (const operation of operations(factorId)) {
          await operation(bearer(caller)).expect(404);
        }
      }
    });

    it('lets the owner act on their own factor', async () => {
      const { owner, factorId } = await ownerWithFactor();

      await harness
        .http()
        .delete(api(`/me/mfa-factors/${factorId}`))
        .set('Authorization', bearer(owner))
        .expect(204);
    });
  });

  describe('/admin/users/{userId}/…', () => {
    const REASON = 'Repeated fraudulent listings, report 2041.';

    /** Every staff operation on an account, as a request builder. */
    const staffOperations = (userId: string) => ({
      suspend: (authorization: string) =>
        harness
          .http()
          .post(api(`/admin/users/${userId}/suspensions`))
          .set('Authorization', authorization)
          .send({ reason: REASON }),
      reinstate: (authorization: string) =>
        harness
          .http()
          .post(api(`/admin/users/${userId}/reinstatements`))
          .set('Authorization', authorization)
          .send({ reason: REASON }),
      grant: (authorization: string) =>
        harness
          .http()
          .post(api(`/admin/users/${userId}/platform-roles`))
          .set('Authorization', authorization)
          .send({ role: PlatformRole.Moderator }),
      revoke: (authorization: string) =>
        harness
          .http()
          .delete(api(`/admin/users/${userId}/platform-roles/${PlatformRole.Moderator}`))
          .set('Authorization', authorization),
    });

    async function account(email: string) {
      await registerOverHttp(harness, email);
      const tokens = await signInOverHttp(harness, email);
      return { tokens, userId: await userIdOf(harness, tokens) };
    }

    /** An administrator signed in with both factors, and the password-only session that set it up. */
    async function administrator(email: string) {
      const { tokens: passwordOnly, userId } = await account(email);
      const { secret } = await enableTotpOverHttp(harness, passwordOnly);
      await grantRoleDirectly(userId, PlatformRole.Administrator);
      return {
        userId,
        passwordOnly,
        twoFactor: await signInWithTotpOverHttp(harness, email, secret),
      };
    }

    it('refuses a person without a staff role, and organization administrators', async () => {
      const target = await account('target@example.test');
      const plain = await account('plain@example.test');
      const orgAdmin = await account('org.admin@example.test');
      harness.setMemberships(
        new Map([
          [
            orgAdmin.userId,
            [{ organizationId: randomUUID(), role: OrganizationRole.Administrator }],
          ],
        ]),
      );

      for (const caller of [plain, orgAdmin]) {
        for (const operation of Object.values(staffOperations(target.userId))) {
          const response = await operation(bearer(caller.tokens)).expect(403);
          expect(response.body.error.code).toBe(ErrorCode.FORBIDDEN);
        }
      }
      await harness.http().get(api('/me')).set('Authorization', bearer(target.tokens)).expect(200);
    });

    it('answers a missing account and an existing one alike to someone without the role', async () => {
      const plain = await account('plain@example.test');
      const target = await account('target@example.test');

      const existing = await staffOperations(target.userId).suspend(bearer(plain.tokens));
      const missing = await staffOperations(randomUUID()).suspend(bearer(plain.tokens));

      expect([existing.status, missing.status]).toEqual([403, 403]);
      expect(existing.body.error.message).toBe(missing.body.error.message);
    });

    it('holds an administrator’s role inert in a password-only session', async () => {
      const admin = await administrator('admin@example.test');
      const target = await account('target@example.test');

      for (const operation of Object.values(staffOperations(target.userId))) {
        const response = await operation(bearer(admin.passwordOnly)).expect(403);
        expect(response.body.error.code).toBe(ErrorCode.MFA_ENROLMENT_REQUIRED);
      }
    });

    it('refuses an administrator acting on their own account', async () => {
      const admin = await administrator('admin@example.test');

      for (const operation of Object.values(staffOperations(admin.userId))) {
        await operation(bearer(admin.twoFactor)).expect(403);
      }
    });

    it('lets an administrator act, with both factors', async () => {
      const admin = await administrator('admin@example.test');
      const target = await account('target@example.test');
      const operations = staffOperations(target.userId);

      await operations.suspend(bearer(admin.twoFactor)).expect(201);
      await harness.http().get(api('/me')).set('Authorization', bearer(target.tokens)).expect(401);
      await operations.reinstate(bearer(admin.twoFactor)).expect(201);

      await enableTotpOverHttp(harness, await signInOverHttp(harness, 'target@example.test'));
      await operations.grant(bearer(admin.twoFactor)).expect(201);
      await operations.revoke(bearer(admin.twoFactor)).expect(204);
    });

    it('rejects a role that is not a staff role', async () => {
      const admin = await administrator('admin@example.test');
      const target = await account('target@example.test');

      await harness
        .http()
        .delete(api(`/admin/users/${target.userId}/platform-roles/superuser`))
        .set('Authorization', bearer(admin.twoFactor))
        .expect(422);
      await harness
        .http()
        .post(api(`/admin/users/${target.userId}/platform-roles`))
        .set('Authorization', bearer(admin.twoFactor))
        .send({ role: 'superuser' })
        .expect(422);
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
