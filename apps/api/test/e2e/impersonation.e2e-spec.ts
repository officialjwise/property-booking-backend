import {
  AuditAction,
  ErrorCode,
  Header,
  NotificationKind,
  PlatformRole,
  PropertyType,
  SupportCaseCategory,
  SupportCaseState,
  type CurrentUserResponse,
  type CursorPage,
  type ImpersonationConsentView,
  type NotificationView,
  type PropertyView,
  type StartedImpersonation,
  type SupportCaseView,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { LiveSessions } from '../../src/modules/identity/public';
import { truncateAll } from '../database-harness';
import { enableTotp } from '../support/identity-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import {
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import { submittedCase } from '../support/verification-flows';

const REASON = 'The requester says the trips page shows a stay they cancelled.';

/**
 * ADM-025 to ADM-027: viewing the site as a user.
 *
 * Only with an open case and its requester's consent, only by support staff
 * in person with a fresh step-up, never on their own case and never as staff,
 * for at most 30 minutes. The token only reads. Every request made with it is
 * audited as support's, every response says it is impersonated, and it stops
 * dead when its time runs out, it is ended, the consent is withdrawn, the case
 * is resolved, or the member of staff loses their session.
 */
describe('viewing the site as a user (ADM-025 to ADM-027, e2e)', () => {
  let harness: HttpApplicationHarness;
  let alice: Person;
  let bob: Person;
  let support: Person;
  let secondSupport: Person;
  let administrator: Person;
  let moderator: Person;

  const http = () => harness.http();
  const as = (who: Person) => `Bearer ${who.accessToken}`;
  const bearer = (token: string) => `Bearer ${token}`;

  const openCase = async (by: Person): Promise<SupportCaseView> =>
    (
      await http()
        .post(api('/support-cases'))
        .set('Authorization', as(by))
        .send({
          category: SupportCaseCategory.Booking,
          title: 'My trips page is wrong',
          message: 'It shows a stay I cancelled.',
        })
        .expect(201)
    ).body as SupportCaseView;
  const consent = (by: Person, caseId: string) =>
    http()
      .post(api(`/support-cases/${caseId}/impersonation-consent`))
      .set('Authorization', as(by));
  const start = (by: Person, caseId: string, body: Record<string, unknown> = { reason: REASON }) =>
    http()
      .post(api(`/support-cases/${caseId}/impersonations`))
      .set('Authorization', as(by))
      .send(body);
  const started = async (caseId: string, minutes?: number): Promise<StartedImpersonation> =>
    (
      await start(
        support,
        caseId,
        minutes === undefined ? { reason: REASON } : { reason: REASON, minutes },
      ).expect(201)
    ).body as StartedImpersonation;
  const consentedCase = async (): Promise<SupportCaseView> => {
    const opened = await openCase(alice);
    await consent(alice, opened.id).expect(201);
    return opened;
  };
  const audit = (action: string) =>
    harness.dataSource
      .getRepository(AuditEventEntity)
      .find({ where: { action }, order: { occurredAt: 'ASC' } });
  const code = (response: { body: unknown }) =>
    (response.body as { error: { code: string } }).error.code;

  beforeAll(async () => {
    harness = await bootHttpApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    alice = await person(harness, 'alice@example.test');
    bob = await person(harness, 'bob@example.test');
    support = await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent]);
    secondSupport = await staffPerson(harness, 'second.support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    administrator = await staffPerson(harness, 'administrator@platform.test', [
      PlatformRole.Administrator,
    ]);
    moderator = await staffPerson(harness, 'content.moderator@platform.test', [
      PlatformRole.Moderator,
    ]);
    await harness.deliverOutbox();
    harness.mail.clear();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('starts only with the requester’s consent, tells them, and answers a token that reads, marked on every response', async () => {
    const opened = await openCase(alice);
    expect(code(await start(support, opened.id).expect(409))).toBe(ErrorCode.CONFLICT);

    const given = (await consent(alice, opened.id).expect(201)).body as ImpersonationConsentView;
    expect(given.caseId).toBe(opened.id);
    // Asked again while it stands: the same consent.
    expect((await consent(alice, opened.id).expect(201)).body).toEqual(given);
    expect(
      (
        await http()
          .get(api(`/support-cases/${opened.id}/impersonation-consent`))
          .set('Authorization', as(support))
          .expect(200)
      ).body,
    ).toEqual(given);

    const impersonation = await started(opened.id);
    expect(impersonation).toMatchObject({
      caseId: opened.id,
      userId: alice.userId,
      startedBy: support.userId,
      endedAt: null,
    });
    expect(Date.parse(impersonation.expiresAt) - Date.parse(impersonation.startedAt)).toBe(
      15 * 60_000,
    );

    // The site as Alice sees it, and every response says so.
    const me = await http()
      .get(api('/me'))
      .set('Authorization', bearer(impersonation.accessToken))
      .expect(200);
    expect((me.body as CurrentUserResponse).id).toBe(alice.userId);
    expect(me.headers[Header.ImpersonationId]).toBe(impersonation.id);
    expect(me.headers[Header.ImpersonationExpiresAt]).toBe(impersonation.expiresAt);
    const trips = await http()
      .get(api('/me/bookings'))
      .set('Authorization', bearer(impersonation.accessToken))
      .expect(200);
    expect(trips.headers[Header.ImpersonationId]).toBe(impersonation.id);
    // Her own requests are not marked.
    const own = await http().get(api('/me')).set('Authorization', as(alice)).expect(200);
    expect(own.headers[Header.ImpersonationId]).toBeUndefined();

    // ADM-027: told at her own address, and in the app.
    await harness.deliverOutbox();
    const [email] = harness.mail.messagesTo('alice@example.test');
    expect(email?.subject).toBe('Our support team is viewing your account');
    expect(email?.text).toContain('They can only look');
    const notices = (
      (await http().get(api('/me/notifications')).set('Authorization', as(alice)).expect(200))
        .body as CursorPage<NotificationView>
    ).items.filter((notification) => notification.kind === NotificationKind.Security);
    expect(notices.map((notification) => notification.details)).toContainEqual({
      notice: 'impersonation_started',
      caseId: opened.id,
      impersonationId: impersonation.id,
      expiresAt: impersonation.expiresAt,
    });

    // Started by support, with the reason, in the trail.
    expect(await audit(AuditAction.ImpersonationStarted)).toEqual([
      expect.objectContaining({
        actorType: 'user',
        actorId: support.userId,
        targetType: 'user',
        targetId: alice.userId,
        reason: REASON,
        metadata: expect.objectContaining({ impersonationId: impersonation.id, caseId: opened.id }),
      }),
    ]);
  });

  it('changes nothing: every request that is not a read is refused, audited as support’s, and nothing is done', async () => {
    const opened = await consentedCase();
    const impersonation = await started(opened.id);
    const token = bearer(impersonation.accessToken);

    const attempts = [
      http().post(api('/support-cases')).set('Authorization', token).send({
        category: SupportCaseCategory.Other,
        title: 'Written as Alice',
        message: 'Never sent.',
      }),
      http().patch(api('/me')).set('Authorization', token).send({ displayName: 'Changed' }),
      // Credentials, two-step verification, consent, the account itself.
      http()
        .put(api('/me/password'))
        .set('Authorization', token)
        .send({ currentPassword: 'not-the-password-at-all', newPassword: 'another-long-password' }),
      http().post(api('/me/mfa-factors')).set('Authorization', token).send({}),
      http().post(api('/me/mfa-recovery-codes')).set('Authorization', token).send({}),
      http().post(api('/me/consent-records')).set('Authorization', token).send({}),
      http().delete(api('/me')).set('Authorization', token).send({}),
      http()
        .delete(api(`/support-cases/${opened.id}/impersonation-consent`))
        .set('Authorization', token),
      // Not another impersonation, nor a sign-in, from inside one.
      http()
        .post(api(`/support-cases/${opened.id}/impersonations`))
        .set('Authorization', token)
        .send({ reason: REASON }),
      http()
        .post(api('/auth/sessions'))
        .set('Authorization', token)
        .send({ email: 'alice@example.test', password: 'not-the-password-at-all' }),
    ];
    for (const attempt of attempts) {
      const refused = await attempt.expect(403);
      expect(code(refused)).toBe(ErrorCode.IMPERSONATION_READ_ONLY);
      expect(refused.headers[Header.ImpersonationId]).toBe(impersonation.id);
    }

    // Nothing was done: her name, her cases, her consent and her account as they were.
    const me = (await http().get(api('/me')).set('Authorization', as(alice)).expect(200))
      .body as CurrentUserResponse;
    expect(me.displayName).not.toBe('Changed');
    const cases = (
      await http().get(api('/me/support-cases')).set('Authorization', as(alice)).expect(200)
    ).body as CursorPage<SupportCaseView>;
    expect(cases.items.map((item) => item.id)).toEqual([opened.id]);
    await http()
      .get(api(`/support-cases/${opened.id}/impersonation-consent`))
      .set('Authorization', as(alice))
      .expect(200);
    expect(await audit(AuditAction.ImpersonationStarted)).toHaveLength(1);

    // Each attempt is in the trail as support's, never as hers, with its route and not its body.
    const requests = await audit(AuditAction.ImpersonationRequest);
    expect(requests).toHaveLength(attempts.length);
    for (const row of requests) {
      expect(row).toMatchObject({
        actorType: 'support',
        actorId: support.userId,
        impersonatorId: support.userId,
        targetType: 'user',
        targetId: alice.userId,
        metadata: expect.objectContaining({ impersonationId: impersonation.id, refused: true }),
      });
      expect(JSON.stringify(row.metadata)).not.toContain('Changed');
    }
    expect(
      requests.map((row) => {
        const { method, route } = row.metadata as { method: string; route: string };
        return `${method} ${route}`;
      }),
    ).toEqual([
      'POST /api/v1/support-cases',
      'PATCH /api/v1/me',
      'PUT /api/v1/me/password',
      'POST /api/v1/me/mfa-factors',
      'POST /api/v1/me/mfa-recovery-codes',
      'POST /api/v1/me/consent-records',
      'DELETE /api/v1/me',
      'DELETE /api/v1/support-cases/:caseId/impersonation-consent',
      'POST /api/v1/support-cases/:caseId/impersonations',
      'POST /api/v1/auth/sessions',
    ]);
  });

  it('audits every read as support’s, public routes included, and never as the user', async () => {
    const opened = await consentedCase();
    const hers = () =>
      harness.dataSource
        .getRepository(AuditEventEntity)
        .find({ where: { actorId: alice.userId }, order: { occurredAt: 'ASC', id: 'ASC' } });
    const before = await hers();
    const impersonation = await started(opened.id);
    const token = bearer(impersonation.accessToken);

    await http().get(api('/me')).set('Authorization', token).expect(200);
    await http().get(api('/me/support-cases')).set('Authorization', token).expect(200);
    const notices = await http().get(api('/legal-notices')).set('Authorization', token).expect(200);
    expect(notices.headers[Header.ImpersonationId]).toBe(impersonation.id);

    const requests = await audit(AuditAction.ImpersonationRequest);
    expect(
      requests.map((row) => [
        row.actorType,
        row.actorId,
        row.impersonatorId,
        row.targetId,
        (row.metadata as { method: string }).method,
        (row.metadata as { route: string }).route,
      ]),
    ).toEqual([
      ['support', support.userId, support.userId, alice.userId, 'GET', '/api/v1/me'],
      ['support', support.userId, support.userId, alice.userId, 'GET', '/api/v1/me/support-cases'],
      ['support', support.userId, support.userId, alice.userId, 'GET', '/api/v1/legal-notices'],
    ]);
    // Nothing in the trail names Alice as having acted while she was viewed.
    expect(await hers()).toEqual(before);
  });

  describe('stops dead', () => {
    const me = (token: string) => http().get(api('/me')).set('Authorization', bearer(token));

    it('when its time runs out, and never lasts longer than it was asked for', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id, 30);
      expect(Date.parse(impersonation.expiresAt) - Date.parse(impersonation.startedAt)).toBe(
        30 * 60_000,
      );
      harness.clock.advanceMs(30 * 60_000 - 1_000);
      await me(impersonation.accessToken).expect(200);
      harness.clock.advanceMs(1_000);
      await me(impersonation.accessToken).expect(401);
    });

    it('when whoever started it ends it, and ending it again changes nothing', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await me(impersonation.accessToken).expect(200);
      const end = () =>
        http()
          .delete(api(`/impersonations/${impersonation.id}`))
          .set('Authorization', as(support));
      await end().expect(204);
      await me(impersonation.accessToken).expect(401);
      await end().expect(204);
      expect(await audit(AuditAction.ImpersonationEnded)).toEqual([
        expect.objectContaining({ actorId: support.userId, targetId: alice.userId }),
      ]);
    });

    it('when the requester withdraws their consent, and nothing starts again until they give it', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await http()
        .delete(api(`/support-cases/${opened.id}/impersonation-consent`))
        .set('Authorization', as(alice))
        .expect(204);
      await me(impersonation.accessToken).expect(401);
      expect(code(await start(support, opened.id).expect(409))).toBe(ErrorCode.CONFLICT);
      expect(await audit(AuditAction.ImpersonationConsentWithdrawn)).toEqual([
        expect.objectContaining({ actorId: alice.userId }),
      ]);

      await consent(alice, opened.id).expect(201);
      await started(opened.id);
    });

    it('when the case is resolved, and a resolved case takes no consent', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await http()
        .patch(api(`/admin/support-cases/${opened.id}`))
        .set('Authorization', as(secondSupport))
        .send({ state: SupportCaseState.Resolved })
        .expect(200);
      await me(impersonation.accessToken).expect(401);
      expect(code(await consent(alice, opened.id).expect(409))).toBe(ErrorCode.CONFLICT);
      expect(code(await start(support, opened.id).expect(409))).toBe(ErrorCode.CONFLICT);
    });

    it('when the staff member’s own session ends', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await http()
        .delete(api('/me/sessions/current'))
        .set('Authorization', as(support))
        .expect(204);
      await me(impersonation.accessToken).expect(401);
    });

    it('when the staff member loses the role that let them start it', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await harness.dataSource.query(`DELETE FROM user_platform_roles WHERE user_id = $1`, [
        support.userId,
      ]);
      await me(impersonation.accessToken).expect(401);
    });

    it('when the requester becomes a member of staff', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await enableTotp(harness, { accessToken: alice.accessToken });
      await harness.dataSource.query(
        `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
         VALUES ($1, $2, now(), $3)`,
        [alice.userId, PlatformRole.Analyst, administrator.userId],
      );
      await me(impersonation.accessToken).expect(401);
    });

    it('when the requester’s account is suspended', async () => {
      const opened = await consentedCase();
      const impersonation = await started(opened.id);
      await harness.dataSource.query(
        `UPDATE users SET status = 'suspended', suspended_at = now() WHERE id = $1`,
        [alice.userId],
      );
      await me(impersonation.accessToken).expect(401);
    });
  });

  it('is support staff’s alone, in person, with a fresh step-up, on someone else’s case, never as staff, and never longer than 30 minutes', async () => {
    const opened = await consentedCase();

    for (const refused of [bob, moderator, alice]) {
      await start(refused, opened.id).expect(403);
    }
    for (const body of [
      { reason: REASON, minutes: 31 },
      { reason: REASON, minutes: 0 },
      { reason: 'no' },
      { reason: REASON, minutes: 10, also: 'unknown' },
    ]) {
      expect(code(await start(support, opened.id, body).expect(422))).toBe(
        ErrorCode.VALIDATION_FAILED,
      );
    }

    // Never on one's own case, and never as a member of staff.
    const own = await openCase(support);
    await consent(support, own.id).expect(201);
    await start(support, own.id).expect(403);
    expect(code(await start(secondSupport, own.id).expect(403))).toBe(ErrorCode.FORBIDDEN);
    // Only the requester gives consent.
    await consent(support, opened.id).expect(404);
    await consent(bob, opened.id).expect(404);

    // A fresh step-up, every time.
    harness.clock.advanceSeconds(301);
    expect(code(await start(support, opened.id).expect(403))).toBe(ErrorCode.STEP_UP_REQUIRED);
    expect(await audit(AuditAction.ImpersonationStarted)).toEqual([]);
  });

  it('is ended by whoever started it or an administrator, and by nobody else', async () => {
    const opened = await consentedCase();
    const impersonation = await started(opened.id);
    const end = (by: Person) =>
      http()
        .delete(api(`/impersonations/${impersonation.id}`))
        .set('Authorization', as(by));

    await end(secondSupport).expect(403);
    await end(alice).expect(403);
    await end(administrator).expect(204);
    await end(support).expect(204);
    expect(await audit(AuditAction.ImpersonationEnded)).toHaveLength(1);
  });

  it('never reads what ADM-026 keeps from it: verification documents, a property’s precise location, and the live channel', async () => {
    const organizationId = await createOrganization(harness, alice);
    const caseId = await submittedCase(
      harness,
      alice,
      organizationId,
      VerificationSubjectType.OrganizationLegal,
      organizationId,
    );
    const opened = await consentedCase();
    const impersonation = await started(opened.id);

    // Verification documents: Alice lists her organization's; viewing as Alice does not.
    const path = api(`/verification-cases/${caseId}/evidence`);
    await http().get(path).set('Authorization', as(alice)).expect(200);
    const refused = await http()
      .get(path)
      .set('Authorization', bearer(impersonation.accessToken))
      .expect(403);
    expect(code(refused)).toBe(ErrorCode.FORBIDDEN);
    expect(
      (await audit(AuditAction.ImpersonationRequest)).map((row) => row.metadata),
    ).toContainEqual(
      expect.objectContaining({
        method: 'GET',
        route: '/api/v1/verification-cases/:caseId/evidence',
      }),
    );

    // A property's record, with its street and coordinates: Alice reads her own; viewing as
    // Alice does not, and support reads it in their own right.
    const property = (
      await http()
        .post(api(`/organizations/${organizationId}/properties`))
        .set('Authorization', as(alice))
        .send({
          type: PropertyType.ApartmentBlock,
          address: { locality: 'Osu', administrativeArea: 'Greater Accra', country: 'GH' },
          coordinates: { latitude: 5.556, longitude: -0.1769 },
          timeZone: 'Africa/Accra',
        })
        .expect(201)
    ).body as PropertyView;
    for (const path of [
      api(`/properties/${property.id}`),
      api(`/organizations/${organizationId}/properties`),
    ]) {
      await http().get(path).set('Authorization', as(alice)).expect(200);
      await http().get(path).set('Authorization', as(support)).expect(200);
      expect(
        code(
          await http()
            .get(path)
            .set('Authorization', bearer(impersonation.accessToken))
            .expect(403),
        ),
      ).toBe(ErrorCode.FORBIDDEN);
    }

    // The WebSocket authenticates through LiveSessions, which takes access tokens alone.
    const live = harness.moduleRef.get(LiveSessions);
    await expect(live.open(impersonation.accessToken)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
    await expect(live.open(alice.accessToken)).resolves.toBeDefined();
  });
});
