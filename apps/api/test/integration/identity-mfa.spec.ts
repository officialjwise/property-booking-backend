import type { Type } from '@nestjs/common';
import {
  AssuranceLevel,
  AuditAction,
  AuthenticationMethod,
  ErrorCode,
  PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { FindOptionsWhere } from 'typeorm';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { loadAccountView } from '../../src/modules/identity/application/account/account-view';
import { ConfirmPasswordResetUseCase } from '../../src/modules/identity/application/credentials/confirm-password-reset.use-case';
import { RequestPasswordResetUseCase } from '../../src/modules/identity/application/credentials/request-password-reset.use-case';
import { ActivateMfaFactorUseCase } from '../../src/modules/identity/application/mfa/activate-mfa-factor.use-case';
import { ListMfaFactorsUseCase } from '../../src/modules/identity/application/mfa/list-mfa-factors.use-case';
import { RegenerateRecoveryCodesUseCase } from '../../src/modules/identity/application/mfa/regenerate-recovery-codes.use-case';
import { RemoveMfaFactorUseCase } from '../../src/modules/identity/application/mfa/remove-mfa-factor.use-case';
import { StartTotpEnrolmentUseCase } from '../../src/modules/identity/application/mfa/start-totp-enrolment.use-case';
import { CompleteMfaSignInUseCase } from '../../src/modules/identity/application/sessions/complete-mfa-sign-in.use-case';
import { StepUpUseCase } from '../../src/modules/identity/application/sessions/step-up.use-case';
import { base32Decode, totp } from '../../src/modules/identity/domain/totp';
import { LoginAttemptEntity } from '../../src/modules/identity/infrastructure/entities/login-attempt.entity';
import { MfaFactorEntity } from '../../src/modules/identity/infrastructure/entities/mfa-factor.entity';
import { MfaRecoveryCodeEntity } from '../../src/modules/identity/infrastructure/entities/mfa-recovery-code.entity';
import { SessionEntity } from '../../src/modules/identity/infrastructure/entities/session.entity';
import { truncateAll } from '../database-harness';
import {
  ORIGIN,
  bootApplication,
  latestLinkToken,
  type ApplicationHarness,
} from '../support/identity-harness';
import {
  challengeFor,
  codeNow,
  createActiveUser,
  createStaffMember,
  enableTotp,
  nextCode,
  signIn,
  signInWithTotp,
  subjectOf,
} from '../support/identity-flows';

/** ACC-025 to ACC-030, PLT-002 for MFA changes. */
describe('two-step verification', () => {
  let harness: ApplicationHarness;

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
  const audited = (action: AuditAction) => count(AuditEventEntity, { action });
  const templatesTo = async (email: string) => {
    await harness.deliverOutbox();
    return harness.mail.messagesTo(email).map((message) => message.template);
  };

  async function enrolled(email: string) {
    await createActiveUser(harness, email);
    const tokens = await signIn(harness, email);
    return { email, tokens, ...(await enableTotp(harness, tokens)) };
  }

  const enrol = async (accessToken: string) =>
    use(StartTotpEnrolmentUseCase).execute(await subjectOf(harness, accessToken), ORIGIN);
  const activate = async (accessToken: string, factorId: string, code: string) =>
    use(ActivateMfaFactorUseCase).execute(
      await subjectOf(harness, accessToken),
      factorId,
      code,
      ORIGIN,
    );
  const remove = async (accessToken: string, factorId: string) =>
    use(RemoveMfaFactorUseCase).execute(await subjectOf(harness, accessToken), factorId, ORIGIN);
  const stepUp = async (
    accessToken: string,
    proof: { password?: string; code?: string; recoveryCode?: string },
  ) => use(StepUpUseCase).execute(await subjectOf(harness, accessToken), proof, ORIGIN);
  const answer = (challengeToken: string, proof: { code?: string; recoveryCode?: string }) =>
    use(CompleteMfaSignInUseCase).execute({ challengeToken, ...proof, origin: ORIGIN });
  const complete = async (email: string, proof: { code?: string; recoveryCode?: string }) =>
    answer((await challengeFor(harness, email)).challengeToken, proof);

  /** A six-digit code that matches no step in the drift window now. */
  function wrongCode(secret: Buffer): string {
    const now = Math.floor(harness.clock.nowMs() / 1_000);
    const valid = new Set([-1, 0, 1].map((offset) => totp(secret, now + offset * 30)));
    for (let candidate = 0; ; candidate += 1) {
      const code = String(candidate).padStart(6, '0');
      if (!valid.has(code)) {
        return code;
      }
    }
  }

  /** Wrong answers to one challenge, spaced past every progressive delay. */
  async function answerWrongly(challengeToken: string, secret: Buffer, times: number) {
    for (let attempt = 0; attempt < times; attempt += 1) {
      harness.clock.advanceSeconds(40);
      await expect(answer(challengeToken, { code: wrongCode(secret) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
    }
  }

  describe('setting up an authenticator (ACC-026)', () => {
    it('needs a fresh step-up, decided in the use-case', async () => {
      await createActiveUser(harness, 'stale@example.test');
      const tokens = await signIn(harness, 'stale@example.test');

      harness.clock.advanceMinutes(10);
      await expect(enrol(tokens.accessToken)).rejects.toMatchObject({
        code: ErrorCode.STEP_UP_REQUIRED,
      });
    });

    it('shows the secret once, stores it sealed, and changes nothing until confirmed', async () => {
      const userId = await createActiveUser(harness, 'Ama.Pending@example.test');
      const tokens = await signIn(harness, 'ama.pending@example.test');

      const enrolment = await enrol(tokens.accessToken);
      const row = await harness.dataSource
        .getRepository(MfaFactorEntity)
        .findOneByOrFail({ id: enrolment.factor.id });

      expect(row.status).toBe('pending');
      expect(row.secretCiphertext).toMatch(/^v1\./);
      expect(row.secretCiphertext).not.toContain(enrolment.secret);
      expect(row.secretCiphertext).not.toContain(base32Decode(enrolment.secret).toString('hex'));
      const issuer = harness.config.auth.mfaIssuer;
      expect(enrolment.otpauthUri).toBe(
        `otpauth://totp/${issuer}:Ama.Pending%40example.test?secret=${enrolment.secret}` +
          `&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
      );
      expect((await loadAccountView(harness.dataSource.manager, userId)).mfa).toEqual({
        isEnabled: false,
        recoveryCodesRemaining: 0,
      });
      await expect(signIn(harness, 'ama.pending@example.test')).resolves.toMatchObject({
        outcome: 'authenticated',
      });
    });

    it('takes effect on a correct code, with ten recovery codes kept only as digests', async () => {
      const userId = await createActiveUser(harness, 'confirm@example.test');
      const tokens = await signIn(harness, 'confirm@example.test');
      const enrolment = await enrol(tokens.accessToken);
      const secret = base32Decode(enrolment.secret);

      await expect(
        activate(tokens.accessToken, enrolment.factor.id, wrongCode(secret)),
      ).rejects.toMatchObject({ code: ErrorCode.MFA_INVALID });
      expect(await count(MfaFactorEntity, { status: 'pending' })).toBe(1);

      const activation = await activate(
        tokens.accessToken,
        enrolment.factor.id,
        codeNow(harness, secret),
      );

      expect(activation.factor.status).toBe('active');
      expect(activation.recoveryCodes).toHaveLength(10);
      for (const code of activation.recoveryCodes) {
        expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
      }
      const stored = await harness.dataSource
        .getRepository(MfaRecoveryCodeEntity)
        .findBy({ userId });
      expect(stored).toHaveLength(10);
      for (const row of stored) {
        expect(row.codeDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(activation.recoveryCodes.join()).not.toContain(row.codeDigest);
      }
      expect((await loadAccountView(harness.dataSource.manager, userId)).mfa).toEqual({
        isEnabled: true,
        recoveryCodesRemaining: 10,
      });
      expect(await audited(AuditAction.AuthMfaEnrolled)).toBe(1);
      expect(await templatesTo('confirm@example.test')).toContain(
        'security_notice.authenticator_added',
      );
    });

    it('ends every other session, keeping the one that turned it on', async () => {
      await createActiveUser(harness, 'others@example.test');
      const elsewhere = await signIn(harness, 'others@example.test');
      const here = await signIn(harness, 'others@example.test');

      await enableTotp(harness, here);

      await expect(subjectOf(harness, here.accessToken)).resolves.toBeDefined();
      await expect(subjectOf(harness, elsewhere.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    });

    it('never lets the confirming code sign in as well (ACC-027)', async () => {
      const { email, secret } = await enrolled('spent@example.test');

      await expect(complete(email, { code: codeNow(harness, secret) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
    });

    it('supersedes a pending enrolment when setup starts again', async () => {
      await createActiveUser(harness, 'again@example.test');
      const tokens = await signIn(harness, 'again@example.test');
      const first = await enrol(tokens.accessToken);
      const second = await enrol(tokens.accessToken);

      await expect(
        activate(tokens.accessToken, first.factor.id, codeNow(harness, base32Decode(first.secret))),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      const page = await use(ListMfaFactorsUseCase).execute(
        await subjectOf(harness, tokens.accessToken),
        {},
      );
      expect(page.items.map((factor) => [factor.id, factor.status])).toEqual([
        [second.factor.id, 'pending'],
      ]);
    });

    it('replaces an active authenticator, and its recovery codes, in one step', async () => {
      const { email, tokens, factorId, secret, recoveryCodes } =
        await enrolled('replace@example.test');

      const replacement = await enrol(tokens.accessToken);
      const newSecret = base32Decode(replacement.secret);
      const activation = await activate(
        tokens.accessToken,
        replacement.factor.id,
        codeNow(harness, newSecret),
      );

      expect(
        await harness.dataSource.getRepository(MfaFactorEntity).findOneByOrFail({ id: factorId }),
      ).toMatchObject({ status: 'removed', secretCiphertext: null });
      await expect(complete(email, { code: nextCode(harness, secret) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(complete(email, { recoveryCode: recoveryCodes[0] })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(complete(email, { code: nextCode(harness, newSecret) })).resolves.toMatchObject({
        assuranceLevel: AssuranceLevel.MultiFactor,
      });
      await expect(
        complete(email, { recoveryCode: activation.recoveryCodes[0] }),
      ).resolves.toBeDefined();
    });
  });

  describe('signing in (ACC-027, ACC-030)', () => {
    it('answers a correct password with a challenge, and opens no session', async () => {
      const { email } = await enrolled('challenge@example.test');
      const sessionsBefore = await count(SessionEntity, {});

      const challenge = await challengeFor(harness, email);

      expect(challenge).toEqual({
        outcome: 'mfa_required',
        challengeToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        challengeExpiresAt: '2026-06-01T09:05:00.000Z',
        methods: [AuthenticationMethod.Totp, AuthenticationMethod.RecoveryCode],
      });
      expect(await count(SessionEntity, {})).toBe(sessionsBefore);
      expect(await count(LoginAttemptEntity, { outcome: 'mfa_challenged' })).toBe(1);
      expect(await audited(AuditAction.AuthMfaChallengeIssued)).toBe(1);
    });

    it('opens a multi-factor session for the code', async () => {
      const { email, secret } = await enrolled('aal2@example.test');

      const tokens = await complete(email, { code: nextCode(harness, secret) });

      expect(tokens.assuranceLevel).toBe(AssuranceLevel.MultiFactor);
      const session = await harness.dataSource
        .getRepository(SessionEntity)
        .findOneByOrFail({ id: tokens.sessionId });
      expect(session.authenticationMethods).toEqual([
        AuthenticationMethod.Password,
        AuthenticationMethod.Totp,
      ]);
      expect((await subjectOf(harness, tokens.accessToken)).authentication.assuranceLevel).toBe(
        AssuranceLevel.MultiFactor,
      );
      // The password sign-in that set the authenticator up, and this one.
      expect(await count(LoginAttemptEntity, { outcome: 'succeeded' })).toBe(2);
    });

    it('accepts one time step either side of now, and no further', async () => {
      const { email, secret } = await enrolled('drift@example.test');
      harness.clock.advanceSeconds(150);
      const at = (steps: number) =>
        totp(secret, Math.floor(harness.clock.nowMs() / 1_000) + steps * 30);

      await expect(complete(email, { code: at(-2) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(complete(email, { code: at(2) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(complete(email, { code: at(-1) })).resolves.toBeDefined();
      await expect(complete(email, { code: at(1) })).resolves.toBeDefined();
    });

    it('never accepts a code twice, nor one older than the last accepted', async () => {
      const { email, secret } = await enrolled('replay@example.test');
      harness.clock.advanceSeconds(30);
      const now = Math.floor(harness.clock.nowMs() / 1_000);
      const current = totp(secret, now);
      const ahead = totp(secret, now + 30);

      await complete(email, { code: ahead });

      await expect(complete(email, { code: ahead })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      // Never used, and inside the drift window, but older than the last accepted.
      await expect(complete(email, { code: current })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
    });

    it('logs a replayed code and tells the person, where a mistyped one is only counted (ASVS 2.8.5)', async () => {
      const { email, secret, recoveryCodes } = await enrolled('replayed@example.test');
      const code = nextCode(harness, secret);
      const recoveryCode = recoveryCodes[0] ?? '';
      await complete(email, { code });
      await complete(email, { recoveryCode });

      await expect(complete(email, { code: wrongCode(secret) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      expect(await audited(AuditAction.AuthMfaCodeReplayed)).toBe(0);

      await expect(complete(email, { code })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(complete(email, { recoveryCode })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      expect(await audited(AuditAction.AuthMfaCodeReplayed)).toBe(2);
      expect(await templatesTo(email)).toContain('security_notice.code_replayed');
    });

    it('opens exactly one session for concurrent answers to one challenge', async () => {
      const { email, secret } = await enrolled('race@example.test');
      const challenge = await challengeFor(harness, email);
      const code = nextCode(harness, secret);
      const sessionsBefore = await count(SessionEntity, { status: 'active' });

      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () => answer(challenge.challengeToken, { code })),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({ code: ErrorCode.UNAUTHENTICATED });
        }
      }
      expect(await count(SessionEntity, { status: 'active' })).toBe(sessionsBefore + 1);
    });

    it('ends a challenge after five wrong codes, even for the right code after', async () => {
      const { email, secret } = await enrolled('five@example.test');
      const challenge = await challengeFor(harness, email);

      await answerWrongly(challenge.challengeToken, secret, 5);
      harness.clock.advanceSeconds(40);

      await expect(
        answer(challenge.challengeToken, { code: codeNow(harness, secret) }),
      ).rejects.toMatchObject({ code: ErrorCode.UNAUTHENTICATED });
      expect(await audited(AuditAction.AuthMfaChallengeFailed)).toBe(5);
    });

    it('counts wrong codes towards the sign-in lock, which a correct password does not reset', async () => {
      const { email, secret } = await enrolled('lockout@example.test');

      await answerWrongly((await challengeFor(harness, email)).challengeToken, secret, 5);
      harness.clock.advanceSeconds(40);
      await answerWrongly((await challengeFor(harness, email)).challengeToken, secret, 5);
      harness.clock.advanceSeconds(40);

      await expect(challengeFor(harness, email)).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
      });
      expect(await count(LoginAttemptEntity, { outcome: 'mfa_failed' })).toBe(10);
    });

    it('keeps only the newest challenge alive', async () => {
      const { email, secret } = await enrolled('newest@example.test');
      const older = await challengeFor(harness, email);
      const newer = await challengeFor(harness, email);
      const code = nextCode(harness, secret);

      await expect(answer(older.challengeToken, { code })).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(answer(newer.challengeToken, { code })).resolves.toBeDefined();
    });

    it('dies with a password reset that commits first', async () => {
      const { email, secret } = await enrolled('reset@example.test');
      const challenge = await challengeFor(harness, email);

      await use(RequestPasswordResetUseCase).execute({ email, origin: ORIGIN });
      await harness.deliverOutbox();
      await use(ConfirmPasswordResetUseCase).execute({
        token: latestLinkToken(harness.mail, email, 'password_reset'),
        newPassword: 'marigold lantern quietly drifting',
      });

      await expect(
        answer(challenge.challengeToken, { code: nextCode(harness, secret) }),
      ).rejects.toMatchObject({ code: ErrorCode.UNAUTHENTICATED });
    });

    it('refuses neither or both of the two proofs, without counting a failure', async () => {
      const { email, secret, recoveryCodes } = await enrolled('malformed@example.test');
      const challenge = await challengeFor(harness, email);

      await expect(answer(challenge.challengeToken, {})).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      await expect(
        answer(challenge.challengeToken, {
          code: nextCode(harness, secret),
          recoveryCode: recoveryCodes[0],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(await count(LoginAttemptEntity, { outcome: 'mfa_failed' })).toBe(0);
    });
  });

  describe('recovery codes (ACC-028)', () => {
    it('signs in once with each code, and tells the person', async () => {
      const { email, recoveryCodes } = await enrolled('recover@example.test');
      const code = recoveryCodes[0] ?? '';

      const tokens = await complete(email, { recoveryCode: code });

      expect(tokens.assuranceLevel).toBe(AssuranceLevel.MultiFactor);
      expect(
        (
          await harness.dataSource
            .getRepository(SessionEntity)
            .findOneByOrFail({ id: tokens.sessionId })
        ).authenticationMethods,
      ).toEqual([AuthenticationMethod.Password, AuthenticationMethod.RecoveryCode]);
      await expect(complete(email, { recoveryCode: code })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      expect(await audited(AuditAction.AuthMfaRecoveryCodeUsed)).toBe(1);
      expect(await templatesTo(email)).toContain('security_notice.recovery_code_used');
    });

    it('forgives case, spaces and hyphens as typed', async () => {
      const { email, recoveryCodes } = await enrolled('typed@example.test');

      await expect(
        complete(email, {
          recoveryCode: (recoveryCodes[1] ?? '').toLowerCase().replace(/-/g, ' '),
        }),
      ).resolves.toBeDefined();
    });

    it('stops every earlier code working when regenerated', async () => {
      const { email, tokens, recoveryCodes } = await enrolled('regenerate@example.test');

      const fresh = await use(RegenerateRecoveryCodesUseCase).execute(
        await subjectOf(harness, tokens.accessToken),
        ORIGIN,
      );

      expect(fresh.recoveryCodes).toHaveLength(10);
      await expect(complete(email, { recoveryCode: recoveryCodes[2] })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      await expect(
        complete(email, { recoveryCode: fresh.recoveryCodes[2] }),
      ).resolves.toBeDefined();
      expect(await audited(AuditAction.AuthMfaRecoveryCodesRegenerated)).toBe(1);
      expect(await templatesTo(email)).toContain('security_notice.recovery_codes_regenerated');
    });

    it('come only with two-step verification', async () => {
      await createActiveUser(harness, 'nocodes@example.test');
      const tokens = await signIn(harness, 'nocodes@example.test');

      await expect(
        use(RegenerateRecoveryCodesUseCase).execute(
          await subjectOf(harness, tokens.accessToken),
          ORIGIN,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    });
  });

  describe('stepping up (ACC-029)', () => {
    it('asks an enrolled account for a code, never the password alone', async () => {
      const { tokens, secret } = await enrolled('stepcode@example.test');
      harness.clock.advanceMinutes(10);

      await expect(
        stepUp(tokens.accessToken, { password: 'tangerine osprey velvet harbour' }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(await count(LoginAttemptEntity, { outcome: 'step_up_failed' })).toBe(0);

      await expect(
        stepUp(tokens.accessToken, { code: nextCode(harness, secret) }),
      ).resolves.toEqual({ stepUpValidUntil: '2026-06-01T09:15:30.000Z' });
      const succeeded = await harness.dataSource
        .getRepository(AuditEventEntity)
        .findOneByOrFail({ action: AuditAction.AuthStepUpSucceeded });
      expect(succeeded.metadata).toMatchObject({ method: AuthenticationMethod.Totp });
    });

    it('refuses two proofs at once', async () => {
      const { tokens, secret } = await enrolled('twoproofs@example.test');

      await expect(
        stepUp(tokens.accessToken, {
          password: 'tangerine osprey velvet harbour',
          code: nextCode(harness, secret),
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });

    it('counts a wrong code against the sign-in lock', async () => {
      const { tokens, secret } = await enrolled('stepwrong@example.test');

      await expect(stepUp(tokens.accessToken, { code: wrongCode(secret) })).rejects.toMatchObject({
        code: ErrorCode.MFA_INVALID,
      });
      expect(await count(LoginAttemptEntity, { outcome: 'mfa_failed' })).toBe(1);
      expect(await audited(AuditAction.AuthStepUpFailed)).toBe(1);
    });

    it('spends a code once when it arrives twice at the same moment', async () => {
      const { tokens, secret } = await enrolled('stepspend@example.test');
      const code = nextCode(harness, secret);

      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () => stepUp(tokens.accessToken, { code })),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({ code: ErrorCode.MFA_INVALID });
        }
      }
    });

    it('accepts a recovery code, and tells the person it was used', async () => {
      const { email, tokens, recoveryCodes } = await enrolled('steprecovery@example.test');

      await expect(
        stepUp(tokens.accessToken, { recoveryCode: recoveryCodes[3] }),
      ).resolves.toBeDefined();
      expect(await templatesTo(email)).toContain('security_notice.recovery_code_used');
    });
  });

  describe('removing an authenticator (ACC-025)', () => {
    it('turns two-step verification off, ending the recovery codes and other sessions', async () => {
      const { email, tokens, factorId, secret } = await enrolled('off@example.test');
      const elsewhere = await signInWithTotp(harness, email, secret);

      await remove(tokens.accessToken, factorId);

      await expect(subjectOf(harness, elsewhere.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      expect(await count(MfaRecoveryCodeEntity, {})).toBe(0);
      await expect(signIn(harness, email)).resolves.toMatchObject({ outcome: 'authenticated' });
      expect(await audited(AuditAction.AuthMfaRemoved)).toBe(1);
      expect(await templatesTo(email)).toContain('security_notice.authenticator_removed');
    });

    it('abandons a pending setup without touching anything else', async () => {
      await createActiveUser(harness, 'abandon@example.test');
      const elsewhere = await signIn(harness, 'abandon@example.test');
      const tokens = await signIn(harness, 'abandon@example.test');
      const enrolment = await enrol(tokens.accessToken);

      await remove(tokens.accessToken, enrolment.factor.id);

      await expect(subjectOf(harness, elsewhere.accessToken)).resolves.toBeDefined();
      expect(await templatesTo('abandon@example.test')).not.toContain(
        'security_notice.authenticator_removed',
      );
    });

    it('refuses a staff member their last authenticator, and lets them replace it', async () => {
      const staff = await createStaffMember(harness, 'moderator@example.test', [
        PlatformRole.Moderator,
      ]);

      await expect(
        remove(staff.tokens.accessToken, staff.authenticator.factorId),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      const replacement = await enrol(staff.tokens.accessToken);
      await activate(
        staff.tokens.accessToken,
        replacement.factor.id,
        codeNow(harness, base32Decode(replacement.secret)),
      );
      const active = await harness.dataSource
        .getRepository(MfaFactorEntity)
        .findBy({ userId: staff.userId, status: 'active' });
      expect(active.map((factor) => factor.id)).toEqual([replacement.factor.id]);
    });

    it('answers another person’s factor exactly as one that does not exist', async () => {
      const owner = await enrolled('owner@example.test');
      await createActiveUser(harness, 'stranger@example.test');
      const stranger = await signIn(harness, 'stranger@example.test');

      for (const factorId of [owner.factorId, '00000000-0000-4000-8000-0000000000ff']) {
        await expect(remove(stranger.accessToken, factorId)).rejects.toMatchObject({
          code: ErrorCode.NOT_FOUND,
          message: 'Factor does not exist.',
        });
      }
      await expect(
        activate(stranger.accessToken, owner.factorId, codeNow(harness, owner.secret)),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });
  });
});
