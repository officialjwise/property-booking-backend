import {
  AuditAction,
  ConsentPurpose,
  ErrorCode,
  LawfulBasis,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { RegisterAccountUseCase } from '../../src/modules/identity/application/registration/register-account.use-case';
import { SignInUseCase } from '../../src/modules/identity/application/sessions/sign-in.use-case';
import { VerifyEmailUseCase } from '../../src/modules/identity/application/registration/verify-email.use-case';
import { PASSWORD_HASHER, type PasswordHasher } from '../../src/modules/identity/domain/ports';
import { ConsentRecordEntity } from '../../src/modules/identity/infrastructure/entities/consent-record.entity';
import { UserCredentialEntity } from '../../src/modules/identity/infrastructure/entities/user-credential.entity';
import { UserEntity } from '../../src/modules/identity/infrastructure/entities/user.entity';
import { VerificationTokenEntity } from '../../src/modules/identity/infrastructure/entities/verification-token.entity';
import { truncateAll } from '../database-harness';
import {
  ORIGIN,
  bootApplication,
  latestLinkToken,
  type ApplicationHarness,
} from '../support/identity-harness';
import { PASSWORD, createActiveUser, createPendingUser, signIn } from '../support/identity-flows';

/** ACC-001 to ACC-008, ACC-011, ACC-014, ACC-032. */
describe('registration and email verification', () => {
  let harness: ApplicationHarness;
  let register: RegisterAccountUseCase;
  let verify: VerifyEmailUseCase;

  beforeAll(async () => {
    harness = await bootApplication();
    register = harness.moduleRef.get(RegisterAccountUseCase);
    verify = harness.moduleRef.get(VerifyEmailUseCase);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const completion = (token: string, overrides: Record<string, unknown> = {}) => ({
    token,
    password: PASSWORD,
    displayName: '  Ama Mensah  ',
    acceptedTermsVersion: harness.config.legal.termsOfServiceVersion,
    acceptedPrivacyVersion: harness.config.legal.privacyNoticeVersion,
    origin: ORIGIN,
    ...overrides,
  });

  async function linkFor(email: string): Promise<string> {
    await register.execute({ email, origin: ORIGIN });
    await harness.deliverOutbox();
    return latestLinkToken(harness.mail, email, 'email_verification');
  }

  describe('starting a registration', () => {
    it('reserves the address, and nothing else, as a pending account', async () => {
      await expect(
        register.execute({ email: ' Ama.Mensah@Example.TEST ', origin: ORIGIN }),
      ).resolves.toEqual({
        status: 'accepted',
      });

      const user = await harness.dataSource.getRepository(UserEntity).findOneByOrFail({
        emailNormalized: 'ama.mensah@example.test',
      });
      expect(user).toMatchObject({
        status: UserStatus.PendingVerification,
        email: 'Ama.Mensah@Example.TEST',
        displayName: null,
        acceptedTermsVersion: null,
        locale: 'en-GH',
        timeZone: 'Africa/Accra',
      });
      // No credential until the inbox owner sets one.
      expect(await harness.dataSource.getRepository(UserCredentialEntity).count()).toBe(0);
    });

    it('answers identically for a new, a pending and an existing address (ACC-007)', async () => {
      await createActiveUser(harness, 'existing@example.test');
      await createPendingUser(harness, 'pending@example.test');

      const answers = await Promise.all(
        ['new@example.test', 'pending@example.test', 'existing@example.test'].map((email) =>
          register.execute({ email, origin: ORIGIN }),
        ),
      );

      expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    });

    it('sends the link as HTML and as text, keyed to its outbox event so a redelivery is one email (MSG-015)', async () => {
      const token = await linkFor('both-parts@example.test');

      const [message] = harness.mail.messagesTo('both-parts@example.test');
      const link = `${harness.config.http.webAppUrl.replace(/\/+$/, '')}/verify-email#token=${token}`;
      expect(message!.text).toContain(link);
      expect(message!.html).toContain(`href="${link}"`);
      expect(message!.idempotencyKey).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it('tells an existing account holder, instead of sending them a link', async () => {
      await createActiveUser(harness, 'holder@example.test');
      harness.mail.clear();

      await register.execute({ email: 'holder@example.test', origin: ORIGIN });
      await harness.deliverOutbox();

      expect(
        harness.mail.messagesTo('holder@example.test').map((message) => message.template),
      ).toEqual(['existing_account_registration']);
    });

    it('tells an existing holder at most once an hour, and audits every attempt', async () => {
      await createActiveUser(harness, 'popular@example.test');
      harness.mail.clear();

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await register.execute({ email: 'popular@example.test', origin: ORIGIN });
        await harness.deliverOutbox();
      }

      expect(harness.mail.messagesTo('popular@example.test')).toHaveLength(1);
      const audited = await harness.dataSource.getRepository(AuditEventEntity).find({
        where: { action: AuditAction.AuthRegistrationExistingAccount },
        order: { occurredAt: 'ASC' },
      });
      expect(audited.map((event) => event.metadata.noticeSent)).toEqual([true, false, false]);
      expect(audited.every((event) => event.sourceIp === ORIGIN.sourceAddress)).toBe(true);
    });

    it('does not resend within a minute, and the newest link supersedes the old one', async () => {
      const first = await linkFor('resend@example.test');
      await register.execute({ email: 'resend@example.test', origin: ORIGIN });
      await harness.deliverOutbox();
      expect(harness.mail.messagesTo('resend@example.test')).toHaveLength(1);

      harness.clock.advanceSeconds(61);
      const second = await linkFor('resend@example.test');
      expect(second).not.toBe(first);

      await expect(verify.execute(completion(first))).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
      await expect(verify.execute(completion(second))).resolves.toBeUndefined();
    });

    it('serialises concurrent registrations of one address into one account', async () => {
      await Promise.all(
        Array.from({ length: 5 }, () =>
          register.execute({ email: 'same@example.test', origin: ORIGIN }),
        ),
      );

      expect(
        await harness.dataSource
          .getRepository(UserEntity)
          .countBy({ emailNormalized: 'same@example.test' }),
      ).toBe(1);
    });
  });

  describe('one-time tokens (ACC-006)', () => {
    it('stores only a digest: the token appears nowhere in the database', async () => {
      const token = await linkFor('digest@example.test');

      const dump = JSON.stringify(
        await harness.dataSource.query(
          `SELECT (SELECT json_agg(t) FROM verification_tokens t) AS tokens,
                  (SELECT json_agg(o) FROM outbox_events o) AS outbox,
                  (SELECT json_agg(a) FROM audit_events a) AS audit`,
        ),
      );
      expect(dump).not.toContain(token);
      const row = await harness.dataSource.getRepository(VerificationTokenEntity).findOneByOrFail({
        purpose: 'email_verification',
      });
      expect(row.tokenDigest).toMatch(/^[0-9a-f]{64}$/);
    });

    it('expires fifteen minutes after issue', async () => {
      const token = await linkFor('expiry@example.test');

      harness.clock.advanceMinutes(15);
      await expect(verify.execute(completion(token))).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
    });

    it('works up to the last moment before expiry', async () => {
      const token = await linkFor('last-moment@example.test');

      harness.clock.advanceSeconds(15 * 60 - 1);
      await expect(verify.execute(completion(token))).resolves.toBeUndefined();
    });

    it('is spent on first use', async () => {
      const token = await linkFor('once@example.test');
      await verify.execute(completion(token));

      await expect(verify.execute(completion(token))).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
    });

    it('is spent exactly once under concurrent use', async () => {
      const token = await linkFor('race@example.test');

      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => verify.execute(completion(token))),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(await harness.dataSource.getRepository(UserCredentialEntity).count()).toBe(1);
    });

    it('refuses an unknown or malformed token', async () => {
      await expect(verify.execute(completion('x'.repeat(43)))).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
      await expect(verify.execute(completion('short'))).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_TOKEN_INVALID,
      });
    });
  });

  describe('completing registration', () => {
    it('activates the account with the profile, password and accepted versions', async () => {
      const token = await linkFor('complete@example.test');

      await verify.execute(completion(token, { phone: '+233201234567' }));

      const user = await harness.dataSource.getRepository(UserEntity).findOneByOrFail({
        emailNormalized: 'complete@example.test',
      });
      expect(user).toMatchObject({
        status: UserStatus.Active,
        displayName: 'Ama Mensah',
        phone: '+233201234567',
        acceptedTermsVersion: harness.config.legal.termsOfServiceVersion,
        acceptedPrivacyVersion: harness.config.legal.privacyNoticeVersion,
      });
      expect(user.emailVerifiedAt?.toISOString()).toBe('2026-06-01T09:00:00.000Z');
      await expect(signIn(harness, 'complete@example.test')).resolves.toBeDefined();
    });

    it('refuses a weak password without spending the link (ACC-011)', async () => {
      const token = await linkFor('weak@example.test');

      await expect(
        verify.execute(completion(token, { password: 'passwordpassword' })),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'password', rule: 'password_breached' })],
      });
      await expect(verify.execute(completion(token))).resolves.toBeUndefined();
    });

    it('refuses acceptance of a notice version that is not in force', async () => {
      const token = await linkFor('stale@example.test');

      await expect(
        verify.execute(completion(token, { acceptedTermsVersion: '1999-01-01' })),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'acceptedTermsVersion' })],
      });
    });

    it('records terms and privacy, and marketing only when opted in (ACC-032, ACC-033)', async () => {
      const optedOut = await createActiveUser(harness, 'out@example.test');
      const optedIn = await createActiveUser(harness, 'in@example.test', PASSWORD, {
        marketingEmailConsent: true,
      });

      const records = harness.dataSource.getRepository(ConsentRecordEntity);
      expect((await records.findBy({ userId: optedOut })).map((r) => r.purpose).sort()).toEqual([
        ConsentPurpose.PrivacyNotice,
        ConsentPurpose.TermsOfService,
      ]);
      const inRecords = await records.findBy({ userId: optedIn });
      expect(
        inRecords.map((r) => [r.purpose, r.lawfulBasis, r.decision, r.captureMechanism]).sort(),
      ).toEqual([
        [ConsentPurpose.MarketingEmail, LawfulBasis.Consent, 'granted', 'registration_form'],
        [ConsentPurpose.PrivacyNotice, LawfulBasis.LegalObligation, 'granted', 'registration_form'],
        [ConsentPurpose.TermsOfService, LawfulBasis.Contract, 'granted', 'registration_form'],
      ]);
      for (const record of inRecords) {
        expect(record.noticeVersion).toMatch(/\S/);
        expect(record.recordedAt.toISOString()).toBe('2026-06-01T09:00:00.000Z');
      }

      // PLT-002: every grant is audited.
      expect(
        await harness.dataSource
          .getRepository(AuditEventEntity)
          .countBy({ action: AuditAction.ConsentGranted }),
      ).toBe(5);
    });
  });

  describe('uniform failure (ACC-014)', () => {
    it('does exactly one password verification whatever the reason for failing', async () => {
      await createActiveUser(harness, 'real@example.test');
      await createPendingUser(harness, 'unverified@example.test');
      const hasher = harness.moduleRef.get<PasswordHasher>(PASSWORD_HASHER);
      const verifySpy = vi.spyOn(hasher, 'verify');
      const signInUseCase = harness.moduleRef.get(SignInUseCase);

      const attempts = [
        ['unknown', 'nobody@example.test', PASSWORD],
        ['wrong password', 'real@example.test', 'not the right password at all'],
        ['unverified', 'unverified@example.test', PASSWORD],
      ] as const;

      for (const [, email, password] of attempts) {
        verifySpy.mockClear();
        await expect(
          signInUseCase.execute({ email, password, origin: ORIGIN }),
        ).rejects.toMatchObject({
          code: ErrorCode.INVALID_CREDENTIALS,
          message: 'Those credentials are not valid.',
          httpStatus: 401,
        });
        expect(verifySpy).toHaveBeenCalledTimes(1);
        // The same algorithm and cost every time: the dummy hash is made by
        // the same hasher with the same parameters as a real one.
        expect(verifySpy.mock.calls[0]?.[0]).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      }
    });
  });
});
