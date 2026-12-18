import {
  AuditAction,
  ErrorCode,
  MfaResetStatus,
  PlatformRole,
  type MfaResetView,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { MfaFactorEntity } from '../../src/modules/identity/infrastructure/entities/mfa-factor.entity';
import { MfaRecoveryCodeEntity } from '../../src/modules/identity/infrastructure/entities/mfa-recovery-code.entity';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import {
  codeNow,
  createActiveUser,
  createStaffMember,
  enableTotp,
  passwordStep,
  signIn,
  signInWithTotp,
  type Authenticator,
  type StaffMember,
} from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';

const REASON = 'Lost phone and recovery codes; support case opened by phone.';
const IDENTITY_CHECK = 'Video call at 14:10 UTC; passport matched the account name and photograph.';

/**
 * ACC-030 and the phase 1 lockout gap: a staff reset of someone's two-step
 * verification. Whoever can reset it can take the account over, so every
 * condition is shown to hold: two people, each freshly re-authenticated; an
 * audit row naming who asked, who completed it, why, and how the identity
 * was checked; a notice to the account's own address at the request and at
 * the reset; and never a silent reset.
 */
describe('staff reset of two-step verification (ACC-030, e2e)', () => {
  let harness: HttpApplicationHarness;
  let support: StaffMember;
  let adminA: StaffMember;
  let adminB: StaffMember;
  let target: { userId: string; authenticator: Authenticator; accessToken: string };

  const TARGET = 'locked.out@example.test';
  const http = () => harness.http();
  const bearer = (member: { tokens: { accessToken: string } }) =>
    `Bearer ${member.tokens.accessToken}`;

  const ask = (as: string, userId = target.userId, reason = REASON) =>
    http()
      .post(api(`/admin/users/${userId}/mfa-resets`))
      .set('Authorization', as)
      .send({ reason });
  const approve = (as: string, resetId: string, identityCheck = IDENTITY_CHECK) =>
    http()
      .post(api(`/admin/mfa-resets/${resetId}/approvals`))
      .set('Authorization', as)
      .send({ identityCheck });
  const refuse = (as: string, resetId: string, reason = 'Could not confirm the caller.') =>
    http()
      .post(api(`/admin/mfa-resets/${resetId}/refusals`))
      .set('Authorization', as)
      .send({ reason });

  const audit = (action: string) =>
    harness.dataSource.getRepository(AuditEventEntity).find({ where: { action } });
  const liveFactors = () =>
    harness.dataSource
      .getRepository(MfaFactorEntity)
      .count({ where: { userId: target.userId, status: 'active' } });
  const recoveryCodes = () =>
    harness.dataSource
      .getRepository(MfaRecoveryCodeEntity)
      .count({ where: { userId: target.userId } });
  const subjectsTo = async (address: string) => {
    await harness.deliverOutbox();
    return harness.mail.messagesTo(address).map((message) => message.subject);
  };

  beforeAll(async () => {
    harness = await bootHttpApplication('2026-06-01T09:00:00.000Z');
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
    support = await createStaffMember(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    adminA = await createStaffMember(harness, 'admin.a@platform.test', [
      PlatformRole.Administrator,
    ]);
    adminB = await createStaffMember(harness, 'admin.b@platform.test', [
      PlatformRole.Administrator,
    ]);
    const userId = await createActiveUser(harness, TARGET);
    const authenticator = await enableTotp(harness, await signIn(harness, TARGET));
    const session = await signInWithTotp(harness, TARGET, authenticator.secret);
    target = { userId, authenticator, accessToken: session.accessToken };
    // Every staff member signs in afresh now, so the clock moved by the
    // set-up leaves each step-up fresh.
    support = {
      ...support,
      tokens: await signInWithTotp(harness, 'support@platform.test', support.authenticator.secret),
    };
    adminA = {
      ...adminA,
      tokens: await signInWithTotp(harness, 'admin.a@platform.test', adminA.authenticator.secret),
    };
    adminB = {
      ...adminB,
      tokens: await signInWithTotp(harness, 'admin.b@platform.test', adminB.authenticator.secret),
    };
    await harness.deliverOutbox();
    harness.mail.clear();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('takes two people, tells the account’s own address twice, audits both, and then resets', async () => {
    const asked = (await ask(bearer(support)).expect(201)).body as MfaResetView;
    expect(asked).toMatchObject({
      userId: target.userId,
      status: MfaResetStatus.Pending,
      reason: REASON,
      requestedBy: support.userId,
      decidedBy: null,
      identityCheck: null,
    });

    // Nothing has changed yet, and the owner has been told.
    expect(await liveFactors()).toBe(1);
    await http().get(api('/me')).set('Authorization', `Bearer ${target.accessToken}`).expect(200);
    expect(await subjectsTo(TARGET)).toEqual([
      'We were asked to turn off two-step verification on your account',
    ]);
    expect(await audit(AuditAction.AuthMfaResetRequested)).toEqual([
      expect.objectContaining({
        actorId: support.userId,
        targetType: 'user',
        targetId: target.userId,
        reason: REASON,
      }),
    ]);

    // The second administrator's queue shows it.
    const queue = (
      await http()
        .get(api('/admin/mfa-resets'))
        .query({ status: 'pending' })
        .set('Authorization', bearer(adminA))
        .expect(200)
    ).body as { items: MfaResetView[] };
    expect(queue.items.map((item) => item.id)).toEqual([asked.id]);

    // A support agent cannot complete it.
    const bySupport = await approve(bearer(support), asked.id).expect(403);
    expect(bySupport.body.error.code).toBe(ErrorCode.FORBIDDEN);

    const done = (await approve(bearer(adminA), asked.id).expect(201)).body as MfaResetView;
    expect(done).toMatchObject({
      id: asked.id,
      status: MfaResetStatus.Completed,
      decidedBy: adminA.userId,
      identityCheck: IDENTITY_CHECK,
      refusalReason: null,
    });

    // The factor, the recovery codes and every session are gone.
    expect(await liveFactors()).toBe(0);
    expect(await recoveryCodes()).toBe(0);
    await http().get(api('/me')).set('Authorization', `Bearer ${target.accessToken}`).expect(401);
    expect(await subjectsTo(TARGET)).toEqual([
      'We were asked to turn off two-step verification on your account',
      'Two-step verification was turned off by our support team',
    ]);
    expect(await audit(AuditAction.AuthMfaReset)).toEqual([
      expect.objectContaining({
        actorId: adminA.userId,
        actorRole: PlatformRole.Administrator,
        targetType: 'user',
        targetId: target.userId,
        reason: REASON,
        metadata: expect.objectContaining({
          resetId: asked.id,
          requestedBy: support.userId,
          identityCheck: IDENTITY_CHECK,
          factorsRemoved: 1,
          sessionsEnded: expect.any(Number) as number,
        }) as Record<string, unknown>,
      }),
    ]);

    // The person signs in with the password alone, and can set up a new authenticator.
    expect((await passwordStep(harness, TARGET)).outcome).toBe('authenticated');
    await enableTotp(harness, await signIn(harness, TARGET));
    expect(await liveFactors()).toBe(1);
  });

  it('is never completed by whoever asked, nor by the person themselves', async () => {
    const asked = (await ask(bearer(adminA)).expect(201)).body as MfaResetView;

    const byAsker = await approve(bearer(adminA), asked.id).expect(403);
    expect(byAsker.body.error.code).toBe(ErrorCode.FORBIDDEN);
    expect(await liveFactors()).toBe(1);
    expect(await audit(AuditAction.AuthMfaReset)).toEqual([]);

    await approve(bearer(adminB), asked.id).expect(201);
    expect(await liveFactors()).toBe(0);
  });

  it('needs a fresh re-authentication to ask and to complete', async () => {
    harness.clock.advanceSeconds(301);
    const stale = await ask(bearer(support)).expect(403);
    expect(stale.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    expect(await audit(AuditAction.AuthMfaResetRequested)).toEqual([]);

    await http()
      .post(api('/me/step-ups'))
      .set('Authorization', bearer(support))
      .send({ code: codeNow(harness, support.authenticator.secret) })
      .expect(201);
    const asked = (await ask(bearer(support)).expect(201)).body as MfaResetView;

    const staleApproval = await approve(bearer(adminA), asked.id).expect(403);
    expect(staleApproval.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    expect(await liveFactors()).toBe(1);

    harness.clock.advanceSeconds(30);
    await http()
      .post(api('/me/step-ups'))
      .set('Authorization', bearer(adminA))
      .send({ code: codeNow(harness, adminA.authenticator.secret) })
      .expect(201);
    await approve(bearer(adminA), asked.id).expect(201);
    expect(await liveFactors()).toBe(0);
  });

  it('refuses a staff account, one’s own, an account without it, and a second request', async () => {
    const supportOnStaff = await ask(bearer(support), adminB.userId).expect(403);
    expect(supportOnStaff.body.error.code).toBe(ErrorCode.FORBIDDEN);
    const adminOnStaff = await ask(bearer(adminA), adminB.userId).expect(409);
    expect(adminOnStaff.body.error.message).toMatch(/staff roles/);

    await ask(bearer(adminA), adminA.userId).expect(403);

    const plain = await createActiveUser(harness, 'no.two.step@example.test');
    await ask(bearer(support), plain).expect(409);

    await ask(bearer(support)).expect(201);
    await ask(bearer(adminA)).expect(409);
    expect(await audit(AuditAction.AuthMfaResetRequested)).toHaveLength(1);
  });

  it('lapses after a day, untouched, and can then be asked for again', async () => {
    const asked = (await ask(bearer(support)).expect(201)).body as MfaResetView;
    harness.clock.advanceSeconds(24 * 3_600 + 1);
    const fresh = await signInWithTotp(
      harness,
      'admin.b@platform.test',
      adminB.authenticator.secret,
    );

    const late = await approve(`Bearer ${fresh.accessToken}`, asked.id).expect(409);
    expect(late.body.error.message).toMatch(/lapsed/);
    expect(await liveFactors()).toBe(1);
    const expired = (
      await http()
        .get(api('/admin/mfa-resets'))
        .query({ status: 'expired' })
        .set('Authorization', `Bearer ${fresh.accessToken}`)
        .expect(200)
    ).body as { items: MfaResetView[] };
    expect(expired.items).toEqual([
      expect.objectContaining({ id: asked.id, status: MfaResetStatus.Expired, decidedBy: null }),
    ]);

    const again = (await ask(`Bearer ${fresh.accessToken}`).expect(201)).body as MfaResetView;
    expect(again.id).not.toBe(asked.id);
  });

  it('is refused or withdrawn without changing anything, and the person is told', async () => {
    const asked = (await ask(bearer(support)).expect(201)).body as MfaResetView;
    const refused = (await refuse(bearer(support), asked.id).expect(201)).body as MfaResetView;
    expect(refused).toMatchObject({
      status: MfaResetStatus.Refused,
      decidedBy: support.userId,
      refusalReason: 'Could not confirm the caller.',
    });
    await approve(bearer(adminA), asked.id).expect(409);

    expect(await liveFactors()).toBe(1);
    await http().get(api('/me')).set('Authorization', `Bearer ${target.accessToken}`).expect(200);
    expect(await subjectsTo(TARGET)).toEqual([
      'We were asked to turn off two-step verification on your account',
      'Two-step verification on your account was not turned off',
    ]);
    expect(await audit(AuditAction.AuthMfaResetRefused)).toEqual([
      expect.objectContaining({ actorId: support.userId, targetId: target.userId }),
    ]);
  });

  it('is closed to everyone without a staff role', async () => {
    await createActiveUser(harness, 'plain@example.test');
    const tokens = await signIn(harness, 'plain@example.test');
    const asked = (await ask(bearer(support)).expect(201)).body as MfaResetView;

    for (const call of [
      ask(`Bearer ${tokens.accessToken}`),
      approve(`Bearer ${tokens.accessToken}`, asked.id),
      refuse(`Bearer ${tokens.accessToken}`, asked.id),
      http().get(api('/admin/mfa-resets')).set('Authorization', `Bearer ${tokens.accessToken}`),
    ]) {
      const response = await call.expect(403);
      expect(response.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    expect(await liveFactors()).toBe(1);
  });
});
