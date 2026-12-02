import {
  AuditAction,
  ErrorCode,
  SessionRevocationReason,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { ChangePasswordUseCase } from '../../src/modules/identity/application/credentials/change-password.use-case';
import { ConfirmPasswordResetUseCase } from '../../src/modules/identity/application/credentials/confirm-password-reset.use-case';
import { RequestPasswordResetUseCase } from '../../src/modules/identity/application/credentials/request-password-reset.use-case';
import { AuthenticateAccessTokenUseCase } from '../../src/modules/identity/application/sessions/authenticate-access-token.use-case';
import { RevokeSessionUseCase } from '../../src/modules/identity/application/sessions/revoke-session.use-case';
import { StepUpUseCase } from '../../src/modules/identity/application/sessions/step-up.use-case';
import { IDENTIFIER_THROTTLE_POLICY } from '../../src/modules/identity/domain/login-throttle';
import { LoginAttemptEntity } from '../../src/modules/identity/infrastructure/entities/login-attempt.entity';
import { SessionEntity } from '../../src/modules/identity/infrastructure/entities/session.entity';
import { truncateAll } from '../database-harness';
import {
  ORIGIN,
  bootApplication,
  latestLinkToken,
  type ApplicationHarness,
} from '../support/identity-harness';
import { PASSWORD, createActiveUser, createPendingUser, signIn } from '../support/identity-flows';

/** ACC-016, ACC-017, ACC-029, ACC-031. */
describe('password reset, password change and step-up', () => {
  let harness: ApplicationHarness;
  const NEW_PASSWORD = 'marigold lantern quietly drifting';
  const WRONG = 'definitely not the password';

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

  const requestReset = (email: string) =>
    harness.moduleRef.get(RequestPasswordResetUseCase).execute({ email, origin: ORIGIN });
  const confirmReset = (token: string, newPassword = NEW_PASSWORD) =>
    harness.moduleRef.get(ConfirmPasswordResetUseCase).execute({ token, newPassword });
  const subjectOf = (accessToken: string) =>
    harness.moduleRef.get(AuthenticateAccessTokenUseCase).execute(accessToken);

  async function resetLinkFor(email: string): Promise<string> {
    await requestReset(email);
    await harness.deliverOutbox();
    return latestLinkToken(harness.mail, email, 'password_reset');
  }

  describe('requesting a reset (ACC-031)', () => {
    it('answers identically for every kind of address, and emails only an active account', async () => {
      await createActiveUser(harness, 'active@example.test');
      await createPendingUser(harness, 'pending@example.test');
      const suspended = await createActiveUser(harness, 'suspended@example.test');
      await harness.dataSource.query(
        `UPDATE users SET status = 'suspended', suspended_at = now() WHERE id = $1`,
        [suspended],
      );
      harness.mail.clear();

      const answers = await Promise.all(
        [
          'active@example.test',
          'pending@example.test',
          'suspended@example.test',
          'nobody@example.test',
        ].map(requestReset),
      );
      await harness.deliverOutbox();

      expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
        new Set([JSON.stringify({ status: 'accepted' })]),
      );
      expect(harness.mail.messages().map((message) => message.to)).toEqual(['active@example.test']);
    });

    it('audits every request, sending a link at most once a minute', async () => {
      await createActiveUser(harness, 'twice@example.test');
      harness.mail.clear();

      await requestReset('twice@example.test');
      await requestReset('twice@example.test');
      await requestReset('unknown@example.test');
      await harness.deliverOutbox();

      expect(harness.mail.messagesTo('twice@example.test')).toHaveLength(1);
      const audited = await harness.dataSource.getRepository(AuditEventEntity).find({
        where: { action: AuditAction.AuthPasswordResetRequested },
        order: { occurredAt: 'ASC' },
      });
      expect(audited.map((event) => [event.targetType, event.metadata.linkSent])).toEqual([
        ['user', true],
        ['user', false],
        ['login_identifier', false],
      ]);
    });
  });

  describe('completing a reset', () => {
    it('replaces the password and ends every session', async () => {
      const userId = await createActiveUser(harness, 'reset@example.test');
      const phone = await signIn(harness, 'reset@example.test');
      const laptop = await signIn(harness, 'reset@example.test');

      await confirmReset(await resetLinkFor('reset@example.test'));

      await expect(signIn(harness, 'reset@example.test', PASSWORD)).rejects.toMatchObject({
        code: ErrorCode.INVALID_CREDENTIALS,
      });
      await expect(signIn(harness, 'reset@example.test', NEW_PASSWORD)).resolves.toBeDefined();
      for (const tokens of [phone, laptop]) {
        await expect(subjectOf(tokens.accessToken)).rejects.toMatchObject({
          code: ErrorCode.UNAUTHENTICATED,
        });
      }
      const ended = await harness.dataSource
        .getRepository(SessionEntity)
        .findBy({ userId, revocationReason: SessionRevocationReason.PasswordReset });
      expect(ended).toHaveLength(2);
    });

    it('tells the person by email', async () => {
      await createActiveUser(harness, 'told@example.test');
      await confirmReset(await resetLinkFor('told@example.test'));
      await harness.deliverOutbox();

      expect(
        harness.mail.messagesTo('told@example.test').map((message) => message.template),
      ).toContain('security_notice.password_reset');
    });

    it('works once, and exactly once under concurrent use', async () => {
      await createActiveUser(harness, 'once@example.test');
      const link = await resetLinkFor('once@example.test');

      const results = await Promise.allSettled(Array.from({ length: 4 }, () => confirmReset(link)));

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      await expect(confirmReset(link)).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
    });

    it('expires after fifteen minutes', async () => {
      await createActiveUser(harness, 'late@example.test');
      const link = await resetLinkFor('late@example.test');

      harness.clock.advanceMinutes(15);
      await expect(confirmReset(link)).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
    });

    it('refuses a weak password without spending the link', async () => {
      await createActiveUser(harness, 'weak@example.test');
      const link = await resetLinkFor('weak@example.test');

      await expect(confirmReset(link, 'qwerty123456')).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'newPassword', rule: 'password_breached' })],
      });
      await expect(confirmReset(link)).resolves.toBeUndefined();
    });

    it('does not lift a sign-in lock (ACC-016)', async () => {
      await createActiveUser(harness, 'locked@example.test');
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures; attempt += 1) {
        await signIn(harness, 'locked@example.test', WRONG).catch(() => undefined);
        harness.clock.advanceSeconds(60);
      }
      const lockedAt = harness.clock.nowMs() - 60_000;

      await confirmReset(await resetLinkFor('locked@example.test'));

      await expect(signIn(harness, 'locked@example.test', NEW_PASSWORD)).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
      });
      harness.clock.set(new Date(lockedAt + IDENTIFIER_THROTTLE_POLICY.lockSeconds * 1_000));
      await expect(signIn(harness, 'locked@example.test', NEW_PASSWORD)).resolves.toBeDefined();
    });
  });

  describe('changing the password (ACC-017)', () => {
    const change = (accessToken: string, currentPassword: string, newPassword = NEW_PASSWORD) =>
      subjectOf(accessToken).then((subject) =>
        harness.moduleRef
          .get(ChangePasswordUseCase)
          .execute(subject, { currentPassword, newPassword }, ORIGIN),
      );

    it('needs a fresh step-up, checked in the use-case and not only on the route', async () => {
      await createActiveUser(harness, 'stale@example.test');
      const tokens = await signIn(harness, 'stale@example.test');

      harness.clock.advanceMinutes(10);
      await expect(change(tokens.accessToken, PASSWORD)).rejects.toMatchObject({
        code: ErrorCode.STEP_UP_REQUIRED,
      });
    });

    it('needs the current password, counting a wrong one against the sign-in lock', async () => {
      await createActiveUser(harness, 'current@example.test');
      const tokens = await signIn(harness, 'current@example.test');

      await expect(change(tokens.accessToken, WRONG)).rejects.toMatchObject({
        code: ErrorCode.INVALID_CREDENTIALS,
      });
      expect(
        await harness.dataSource
          .getRepository(LoginAttemptEntity)
          .countBy({ outcome: 'step_up_failed' }),
      ).toBe(1);
      expect(
        await harness.dataSource
          .getRepository(AuditEventEntity)
          .countBy({ action: AuditAction.AuthStepUpFailed }),
      ).toBe(1);
    });

    it('ends every other session, keeps this one, and tells the person', async () => {
      await createActiveUser(harness, 'change@example.test');
      const other = await signIn(harness, 'change@example.test');
      const current = await signIn(harness, 'change@example.test');

      await change(current.accessToken, PASSWORD);
      await harness.deliverOutbox();

      await expect(subjectOf(current.accessToken)).resolves.toBeDefined();
      await expect(subjectOf(other.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(signIn(harness, 'change@example.test', NEW_PASSWORD)).resolves.toBeDefined();
      expect(
        harness.mail.messagesTo('change@example.test').map((message) => message.template),
      ).toContain('security_notice.password_changed');
    });

    it('checks the new password before spending an attempt on the current one', async () => {
      await createActiveUser(harness, 'policy@example.test');
      const tokens = await signIn(harness, 'policy@example.test');
      const attemptsBefore = await harness.dataSource.getRepository(LoginAttemptEntity).count();

      await expect(change(tokens.accessToken, PASSWORD, 'short')).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      expect(await harness.dataSource.getRepository(LoginAttemptEntity).count()).toBe(
        attemptsBefore,
      );
    });
  });

  describe('step-up (ACC-029)', () => {
    const stepUp = (accessToken: string, password: string) =>
      subjectOf(accessToken).then((subject) =>
        harness.moduleRef.get(StepUpUseCase).execute(subject, { password }, ORIGIN),
      );

    it('reopens the window for sensitive operations', async () => {
      await createActiveUser(harness, 'stepup@example.test');
      const other = await signIn(harness, 'stepup@example.test');
      const tokens = await signIn(harness, 'stepup@example.test');
      harness.clock.advanceMinutes(10);
      const revoke = async () =>
        harness.moduleRef
          .get(RevokeSessionUseCase)
          .execute(await subjectOf(tokens.accessToken), other.sessionId);

      await expect(revoke()).rejects.toMatchObject({ code: ErrorCode.STEP_UP_REQUIRED });

      const window = await stepUp(tokens.accessToken, PASSWORD);
      expect(window.stepUpValidUntil).toBe(new Date(harness.clock.nowMs() + 300_000).toISOString());
      await expect(revoke()).resolves.toBeUndefined();
    });

    it('cannot become an unthrottled password oracle: failures lock sign-in too', async () => {
      await createActiveUser(harness, 'oracle@example.test');
      const tokens = await signIn(harness, 'oracle@example.test');
      // Paced before each attempt, so none shares the sign-in's instant: the
      // count runs from strictly after the last success.
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures; attempt += 1) {
        harness.clock.advanceSeconds(60);
        await expect(stepUp(tokens.accessToken, WRONG)).rejects.toMatchObject({
          code: ErrorCode.INVALID_CREDENTIALS,
        });
      }
      harness.clock.advanceSeconds(60);

      await expect(stepUp(tokens.accessToken, PASSWORD)).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
      });
      await expect(signIn(harness, 'oracle@example.test')).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
      });
    });

    it('is audited when it succeeds', async () => {
      await createActiveUser(harness, 'audited-stepup@example.test');
      const tokens = await signIn(harness, 'audited-stepup@example.test');

      await stepUp(tokens.accessToken, PASSWORD);

      const events = await harness.dataSource
        .getRepository(AuditEventEntity)
        .findBy({ action: AuditAction.AuthStepUpSucceeded });
      expect(events).toHaveLength(1);
      expect(events[0]?.targetId).toBe(tokens.sessionId);
    });
  });
});
