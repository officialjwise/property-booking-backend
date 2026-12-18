import type { Type } from '@nestjs/common';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import type { FindOptionsWhere } from 'typeorm';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { GrantPlatformRoleUseCase } from '../../src/modules/identity/application/administration/grant-platform-role.use-case';
import {
  ApproveMfaResetUseCase,
  RequestMfaResetUseCase,
} from '../../src/modules/identity/application/administration/mfa-resets';
import { ReinstateAccountUseCase } from '../../src/modules/identity/application/administration/reinstate-account.use-case';
import { RevokePlatformRoleUseCase } from '../../src/modules/identity/application/administration/revoke-platform-role.use-case';
import { SuspendAccountUseCase } from '../../src/modules/identity/application/administration/suspend-account.use-case';
import { ConfirmPasswordResetUseCase } from '../../src/modules/identity/application/credentials/confirm-password-reset.use-case';
import { RequestPasswordResetUseCase } from '../../src/modules/identity/application/credentials/request-password-reset.use-case';
import { RemoveMfaFactorUseCase } from '../../src/modules/identity/application/mfa/remove-mfa-factor.use-case';
import { UserPlatformRoleEntity } from '../../src/modules/identity/infrastructure/entities/user-platform-role.entity';
import { truncateAll } from '../database-harness';
import {
  ORIGIN,
  bootApplication,
  latestLinkToken,
  type ApplicationHarness,
} from '../support/identity-harness';
import {
  createActiveUser,
  createPendingUser,
  createStaffMember,
  enableTotp,
  signIn,
  signInWithTotp,
  subjectOf,
} from '../support/identity-flows';

/** ACC-009, ACC-038, ADM-001, ADM-002, ADM-004. */
describe('staff acting on accounts', () => {
  let harness: ApplicationHarness;
  const REASON = 'Repeated fraudulent listings, report 2041.';
  const NOBODY = '00000000-0000-4000-8000-0000000000ff';

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const count = <T extends object>(entity: Type<T>, where: FindOptionsWhere<T>) =>
    harness.dataSource.getRepository(entity).countBy(where);
  const templatesTo = async (email: string) => {
    await harness.deliverOutbox();
    return harness.mail.messagesTo(email).map((message) => message.template);
  };
  const statusOf = async (userId: string) =>
    (
      await harness.dataSource.query<Array<{ status: UserStatus }>>(
        `SELECT status FROM users WHERE id = $1`,
        [userId],
      )
    )[0]?.status;

  const suspend = (actor: UserSubject, userId: string) =>
    use(SuspendAccountUseCase).execute(actor, userId, REASON, ORIGIN);
  const reinstate = (actor: UserSubject, userId: string) =>
    use(ReinstateAccountUseCase).execute(actor, userId, REASON, ORIGIN);
  const grant = (actor: UserSubject, userId: string, role: PlatformRole = PlatformRole.Moderator) =>
    use(GrantPlatformRoleUseCase).execute(actor, userId, role, ORIGIN);
  const revoke = (
    actor: UserSubject,
    userId: string,
    role: PlatformRole = PlatformRole.Moderator,
  ) => use(RevokePlatformRoleUseCase).execute(actor, userId, role, ORIGIN);

  async function staffSubject(email: string, roles: readonly PlatformRole[]) {
    const member = await createStaffMember(harness, email, roles);
    return { ...member, subject: await subjectOf(harness, member.tokens.accessToken) };
  }

  describe('suspension (ACC-038)', () => {
    it('ends every session at once, refuses sign-in, and voids outstanding links', async () => {
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);
      const userId = await createActiveUser(harness, 'person@example.test');
      const session = await signIn(harness, 'person@example.test');
      await use(RequestPasswordResetUseCase).execute({
        email: 'person@example.test',
        origin: ORIGIN,
      });
      await harness.deliverOutbox();
      const resetLink = latestLinkToken(harness.mail, 'person@example.test', 'password_reset');

      const change = await suspend(agent.subject, userId);

      expect(change).toEqual({
        userId,
        status: UserStatus.Suspended,
        changedAt: harness.clock.now(),
      });
      await expect(subjectOf(harness, session.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(signIn(harness, 'person@example.test')).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_SUSPENDED,
      });
      await expect(
        use(ConfirmPasswordResetUseCase).execute({
          token: resetLink,
          newPassword: 'marigold lantern quietly drifting',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VERIFICATION_TOKEN_INVALID });

      const audit = await harness.dataSource
        .getRepository(AuditEventEntity)
        .findOneByOrFail({ action: AuditAction.UserSuspended });
      expect(audit).toMatchObject({ actorId: agent.userId, targetId: userId });
      expect(audit.metadata).toMatchObject({ reason: REASON, sessionsEnded: 1 });
      expect(await templatesTo('person@example.test')).toContain(
        'security_notice.account_suspended',
      );
    });

    it('is undone by reinstatement, after which the person signs in again', async () => {
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);
      const userId = await createActiveUser(harness, 'back@example.test');
      await suspend(agent.subject, userId);

      await expect(reinstate(agent.subject, userId)).resolves.toMatchObject({
        status: UserStatus.Active,
      });

      await expect(signIn(harness, 'back@example.test')).resolves.toBeDefined();
      expect(await count(AuditEventEntity, { action: AuditAction.UserReinstated })).toBe(1);
      expect(await templatesTo('back@example.test')).toContain(
        'security_notice.account_reinstated',
      );
    });

    it('moves only between active and suspended, never from pending', async () => {
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);
      const active = await createActiveUser(harness, 'active@example.test');
      const pending = await createPendingUser(harness, 'pending@example.test');

      await expect(reinstate(agent.subject, active)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      await expect(suspend(agent.subject, pending)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      await expect(reinstate(agent.subject, pending)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      await suspend(agent.subject, active);
      await expect(suspend(agent.subject, active)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      expect(await statusOf(pending)).toBe(UserStatus.PendingVerification);
    });

    it('leaves a staff account to administrators', async () => {
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const moderator = await createStaffMember(harness, 'mod@example.test', [
        PlatformRole.Moderator,
      ]);

      await expect(suspend(agent.subject, moderator.userId)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      await expect(suspend(admin.subject, admin.userId)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      await expect(suspend(admin.subject, moderator.userId)).resolves.toMatchObject({
        status: UserStatus.Suspended,
      });
    });

    it('refuses anyone without the standing, whether or not the account exists', async () => {
      const userId = await createActiveUser(harness, 'target@example.test');
      await createActiveUser(harness, 'plain@example.test');
      const plain = await subjectOf(
        harness,
        (await signIn(harness, 'plain@example.test')).accessToken,
      );

      for (const target of [userId, NOBODY]) {
        await expect(suspend(plain, target)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
      expect(await statusOf(userId)).toBe(UserStatus.Active);
    });

    it('holds a staff role inert in a password-only session (ADM-002)', async () => {
      // The session that turned two-step verification on carries on at aal1;
      // a role granted afterwards is held, but not usable from it.
      const agentId = await createActiveUser(harness, 'inert@example.test');
      const passwordSession = await signIn(harness, 'inert@example.test');
      await enableTotp(harness, passwordSession);
      await harness.dataSource.query(
        `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
         VALUES ($1, 'support_agent', now(), NULL)`,
        [agentId],
      );
      const userId = await createActiveUser(harness, 'safe@example.test');

      const subject = await subjectOf(harness, passwordSession.accessToken);
      expect(subject.assignedPlatformRoles).toEqual([PlatformRole.SupportAgent]);
      expect(subject.platformRoles).toEqual([]);
      await expect(suspend(subject, userId)).rejects.toMatchObject({
        code: ErrorCode.MFA_ENROLMENT_REQUIRED,
      });
      expect(await statusOf(userId)).toBe(UserStatus.Active);
    });

    it('answers staff with 404 for an account that does not exist', async () => {
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);

      await expect(suspend(agent.subject, NOBODY)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('never lets two administrators suspend each other at once', async () => {
      const first = await staffSubject('first@example.test', [PlatformRole.Administrator]);
      const second = await staffSubject('second@example.test', [PlatformRole.Administrator]);

      const results = await Promise.allSettled([
        suspend(first.subject, second.userId),
        suspend(second.subject, first.userId),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((result) => result.status === 'rejected');
      expect(refused).toMatchObject({ reason: { code: ErrorCode.UNAUTHENTICATED } });
      expect(
        [await statusOf(first.userId), await statusOf(second.userId)].filter(
          (status) => status === UserStatus.Active,
        ),
      ).toHaveLength(1);
    });
  });

  describe('resetting two-step verification (ACC-030)', () => {
    const CHECK = 'Video call; passport matched the account.';
    const requestReset = (actor: UserSubject, userId: string) =>
      use(RequestMfaResetUseCase).execute(actor, userId, REASON, ORIGIN);
    const approveReset = (actor: UserSubject, resetId: string) =>
      use(ApproveMfaResetUseCase).execute(actor, resetId, CHECK, ORIGIN);
    const liveFactors = (userId: string) =>
      harness.dataSource.query<Array<{ count: string }>>(
        `SELECT count(*) FROM mfa_factors WHERE user_id = $1 AND status = 'active'`,
        [userId],
      );

    async function lockedOut(email: string): Promise<string> {
      const userId = await createActiveUser(harness, email);
      await enableTotp(harness, await signIn(harness, email));
      return userId;
    }

    it('is refused by the database without two people, an identity check, or in time', async () => {
      const asker = await staffSubject('asker@example.test', [PlatformRole.SupportAgent]);
      const person = await lockedOut('person@example.test');
      const { request } = await requestReset(asker.subject, person);
      // `at` is a fixed SQL expression of this test's, never input.
      const complete = (
        decidedBy: string,
        check: string | null,
        at = "requested_at + interval '1 hour'",
      ) =>
        harness.dataSource.query(
          `UPDATE mfa_reset_requests
              SET status = 'completed', decided_by = $2, identity_check = $3, decided_at = ${at}
            WHERE id = $1`,
          [request.id, decidedBy, check],
        );

      await expect(complete(asker.userId, CHECK)).rejects.toThrow(/mfa_reset_requests_two_people/);
      await expect(complete(person, CHECK)).rejects.toThrow(/mfa_reset_requests_two_people/);
      const other = await createActiveUser(harness, 'other@example.test');
      await expect(complete(other, null)).rejects.toThrow(/mfa_reset_requests_checked/);
      await expect(complete(other, CHECK, 'expires_at')).rejects.toThrow(
        /mfa_reset_requests_in_time/,
      );
      await expect(
        harness.dataSource.query(
          `INSERT INTO mfa_reset_requests (id, user_id, reason, requested_by, requested_at, expires_at)
           VALUES (gen_random_uuid(), $1, 'Another', $2, now(), now() + interval '1 day')`,
          [person, other],
        ),
      ).rejects.toThrow(/mfa_reset_requests_one_pending/);
      await expect(
        harness.dataSource.query(
          `INSERT INTO mfa_reset_requests (id, user_id, reason, requested_by, requested_at, expires_at)
           VALUES (gen_random_uuid(), $1, 'Myself', $1, now(), now() + interval '1 day')`,
          [other],
        ),
      ).rejects.toThrow(/mfa_reset_requests_not_own/);
      expect(await liveFactors(person)).toEqual([{ count: '1' }]);
    });

    it('is completed once when two administrators complete it at once', async () => {
      const asker = await staffSubject('asker@example.test', [PlatformRole.SupportAgent]);
      const first = await staffSubject('first@example.test', [PlatformRole.Administrator]);
      const second = await staffSubject('second@example.test', [PlatformRole.Administrator]);
      const person = await lockedOut('person@example.test');
      const { request } = await requestReset(asker.subject, person);

      const results = await Promise.allSettled([
        approveReset(first.subject, request.id),
        approveReset(second.subject, request.id),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: ErrorCode.CONFLICT },
      });
      expect(await liveFactors(person)).toEqual([{ count: '0' }]);
    });

    it('never leaves a staff role without a second factor, whichever of a grant and a reset wins', async () => {
      const asker = await staffSubject('asker@example.test', [PlatformRole.SupportAgent]);
      const granter = await staffSubject('granter@example.test', [PlatformRole.Administrator]);
      const resetter = await staffSubject('resetter@example.test', [PlatformRole.Administrator]);
      const person = await lockedOut('person@example.test');
      const { request } = await requestReset(asker.subject, person);

      const [granted, reset] = await Promise.allSettled([
        grant(granter.subject, person),
        approveReset(resetter.subject, request.id),
      ]);

      expect([granted.status, reset.status].sort()).toEqual(['fulfilled', 'rejected']);
      const roles = await count(UserPlatformRoleEntity, { userId: person });
      const factors = Number((await liveFactors(person))[0]!.count);
      // The grant first: the reset refuses a staff account. The reset first:
      // the grant refuses an account without two-step verification.
      expect([roles, factors]).toEqual(granted.status === 'fulfilled' ? [1, 1] : [0, 0]);
    });
  });

  describe('staff roles (ADM-001, ADM-002)', () => {
    it('are granted by an administrator, and take effect only with two factors', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const userId = await createActiveUser(harness, 'new.mod@example.test');
      const passwordSession = await signIn(harness, 'new.mod@example.test');
      const authenticator = await enableTotp(harness, passwordSession);

      const assignment = await grant(admin.subject, userId);

      expect(assignment).toMatchObject({
        userId,
        role: PlatformRole.Moderator,
        grantedBy: admin.userId,
      });
      expect((await subjectOf(harness, passwordSession.accessToken)).platformRoles).toEqual([]);
      const twoFactor = await signInWithTotp(harness, 'new.mod@example.test', authenticator.secret);
      expect((await subjectOf(harness, twoFactor.accessToken)).platformRoles).toEqual([
        PlatformRole.Moderator,
      ]);
      expect(await count(AuditEventEntity, { action: AuditAction.UserPlatformRoleGranted })).toBe(
        1,
      );
      expect(await templatesTo('new.mod@example.test')).toContain(
        'security_notice.platform_role_granted',
      );
    });

    it('need two-step verification on the account first', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const userId = await createActiveUser(harness, 'nomfa@example.test');

      await expect(grant(admin.subject, userId)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      expect(await count(UserPlatformRoleEntity, { userId })).toBe(0);
    });

    it('cannot be granted twice, to oneself, or by a support agent', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const agent = await staffSubject('agent@example.test', [PlatformRole.SupportAgent]);
      const target = await createStaffMember(harness, 'held@example.test', [
        PlatformRole.Moderator,
      ]);

      await expect(grant(admin.subject, target.userId)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      await expect(
        grant(admin.subject, admin.userId, PlatformRole.FinanceOperator),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(grant(agent.subject, target.userId, PlatformRole.Analyst)).rejects.toMatchObject(
        { code: ErrorCode.FORBIDDEN },
      );
    });

    it('need a fresh step-up', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const target = await createStaffMember(harness, 'stale@example.test', [
        PlatformRole.Moderator,
      ]);
      harness.clock.advanceMinutes(10);
      const stale = await subjectOf(harness, admin.tokens.accessToken);

      await expect(revoke(stale, target.userId)).rejects.toMatchObject({
        code: ErrorCode.STEP_UP_REQUIRED,
      });
    });

    it('are revoked with effect on the person’s next request', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const moderator = await staffSubject('mod@example.test', [PlatformRole.Moderator]);

      await revoke(admin.subject, moderator.userId);

      expect(
        (await subjectOf(harness, moderator.tokens.accessToken)).assignedPlatformRoles,
      ).toEqual([]);
      await expect(revoke(admin.subject, moderator.userId)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      expect(await count(AuditEventEntity, { action: AuditAction.UserPlatformRoleRevoked })).toBe(
        1,
      );
    });

    it('never let two administrators demote each other at once', async () => {
      const first = await staffSubject('first@example.test', [PlatformRole.Administrator]);
      const second = await staffSubject('second@example.test', [PlatformRole.Administrator]);

      const results = await Promise.allSettled([
        revoke(first.subject, second.userId, PlatformRole.Administrator),
        revoke(second.subject, first.userId, PlatformRole.Administrator),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: ErrorCode.FORBIDDEN },
      });
      expect(await count(UserPlatformRoleEntity, { role: PlatformRole.Administrator })).toBe(1);
    });

    it('never stand without a second factor, whichever of a grant and a removal wins', async () => {
      const admin = await staffSubject('admin@example.test', [PlatformRole.Administrator]);
      const userId = await createActiveUser(harness, 'racer@example.test');
      const tokens = await signIn(harness, 'racer@example.test');
      const { factorId } = await enableTotp(harness, tokens);
      const owner = await subjectOf(harness, tokens.accessToken);

      const [granted, removed] = await Promise.allSettled([
        grant(admin.subject, userId),
        use(RemoveMfaFactorUseCase).execute(owner, factorId, ORIGIN),
      ]);

      expect([granted.status, removed.status].sort()).toEqual(['fulfilled', 'rejected']);
      const state = await harness.dataSource.query<
        Array<{ has_role: boolean; has_factor: boolean }>
      >(
        `SELECT EXISTS (SELECT 1 FROM user_platform_roles WHERE user_id = $1) AS has_role,
                EXISTS (SELECT 1 FROM mfa_factors WHERE user_id = $1 AND status = 'active') AS has_factor`,
        [userId],
      );
      expect(state[0]?.has_role && !state[0]?.has_factor).toBe(false);
    });
  });
});
