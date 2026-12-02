import type { Type } from '@nestjs/common';
import {
  AccountClosureBlocker,
  AuditAction,
  ConsentDecision,
  ConsentPurpose,
  ErrorCode,
  PlatformRole,
  SessionRevocationReason,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import type { FindOptionsWhere } from 'typeorm';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { AccountClosureBlockerRegistry } from '../../src/modules/identity/public';
import { CloseAccountUseCase } from '../../src/modules/identity/application/closure/close-account.use-case';
import { RequestPasswordResetUseCase } from '../../src/modules/identity/application/credentials/request-password-reset.use-case';
import { PASSWORD_HASHER, type PasswordHasher } from '../../src/modules/identity/domain/ports';
import { ConsentRecordEntity } from '../../src/modules/identity/infrastructure/entities/consent-record.entity';
import { MfaFactorEntity } from '../../src/modules/identity/infrastructure/entities/mfa-factor.entity';
import { MfaRecoveryCodeEntity } from '../../src/modules/identity/infrastructure/entities/mfa-recovery-code.entity';
import { SessionEntity } from '../../src/modules/identity/infrastructure/entities/session.entity';
import { UserCredentialEntity } from '../../src/modules/identity/infrastructure/entities/user-credential.entity';
import { UserEntity } from '../../src/modules/identity/infrastructure/entities/user.entity';
import { VerificationTokenEntity } from '../../src/modules/identity/infrastructure/entities/verification-token.entity';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  createActiveUser,
  createStaffMember,
  enableTotp,
  signIn,
  signInWithTotp,
  subjectOf,
} from '../support/identity-flows';

/** ACC-036, ACC-037, ACC-009. */
describe('closing an account', () => {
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
  const close = async (accessToken: string) =>
    use(CloseAccountUseCase).execute(await subjectOf(harness, accessToken), ORIGIN);

  it('needs a fresh step-up, decided in the use-case', async () => {
    await createActiveUser(harness, 'stale@example.test');
    const tokens = await signIn(harness, 'stale@example.test');

    harness.clock.advanceMinutes(10);
    await expect(close(tokens.accessToken)).rejects.toMatchObject({
      code: ErrorCode.STEP_UP_REQUIRED,
    });
  });

  it('erases the person and ends every way back in, keeping what must be kept (ACC-036)', async () => {
    const email = 'leaving@example.test';
    const userId = await createActiveUser(harness, email, undefined, {
      marketingEmailConsent: true,
    });
    await harness.dataSource.query(`UPDATE users SET phone = '+233201234567' WHERE id = $1`, [
      userId,
    ]);
    const tokens = await signIn(harness, email);
    const { secret } = await enableTotp(harness, tokens);
    const elsewhere = await signInWithTotp(harness, email, secret);
    await use(RequestPasswordResetUseCase).execute({ email, origin: ORIGIN });
    const consentBefore = await count(ConsentRecordEntity, { userId });
    const auditBefore = await count(AuditEventEntity, {});

    await close(tokens.accessToken);

    const user = await harness.dataSource.getRepository(UserEntity).findOneByOrFail({ id: userId });
    expect(user).toMatchObject({
      status: UserStatus.Closed,
      email: null,
      emailNormalized: null,
      phone: null,
      displayName: null,
      closedAt: harness.clock.now(),
    });
    expect(await count(UserCredentialEntity, { userId })).toBe(0);
    expect(await count(MfaRecoveryCodeEntity, { userId })).toBe(0);
    expect(await harness.dataSource.getRepository(MfaFactorEntity).findBy({ userId })).toEqual([
      expect.objectContaining({ status: 'removed', secretCiphertext: null }),
    ]);
    const sessions = await harness.dataSource.getRepository(SessionEntity).findBy({ userId });
    for (const session of sessions) {
      expect(session).toMatchObject({ status: 'revoked', userAgent: null, sourceAddress: null });
    }
    expect(
      sessions.filter(
        (session) => session.revocationReason === SessionRevocationReason.AccountClosed,
      ),
    ).toHaveLength(2);
    expect(
      await harness.dataSource.query(
        `SELECT 1 FROM verification_tokens
          WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [userId],
      ),
    ).toEqual([]);
    expect(await count(VerificationTokenEntity, { userId })).toBeGreaterThan(0);

    // Kept: every earlier consent record, with marketing withdrawn as a new one.
    expect(await count(ConsentRecordEntity, { userId })).toBe(consentBefore + 1);
    const [latest] = await harness.dataSource.getRepository(ConsentRecordEntity).find({
      where: { userId, purpose: ConsentPurpose.MarketingEmail },
      order: { sequence: 'DESC' },
      take: 1,
    });
    expect(latest?.decision).toBe(ConsentDecision.Withdrawn);
    expect(await count(AuditEventEntity, {})).toBeGreaterThan(auditBefore);
    expect(await count(AuditEventEntity, { action: AuditAction.UserClosed })).toBe(1);

    for (const accessToken of [tokens.accessToken, elsewhere.accessToken]) {
      await expect(subjectOf(harness, accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    }
    // Answered exactly as for an address that was never registered.
    await expect(signIn(harness, email)).rejects.toMatchObject({
      code: ErrorCode.INVALID_CREDENTIALS,
    });
  });

  it('frees the address for a new account', async () => {
    const closedId = await createActiveUser(harness, 'reuse@example.test');
    await close((await signIn(harness, 'reuse@example.test')).accessToken);

    const newId = await createActiveUser(harness, 'reuse@example.test');

    expect(newId).not.toBe(closedId);
    await expect(signIn(harness, 'reuse@example.test')).resolves.toBeDefined();
    expect(
      (await harness.dataSource.getRepository(UserEntity).findOneByOrFail({ id: closedId })).status,
    ).toBe(UserStatus.Closed);
  });

  it('is refused with every reason while anything stands in the way (ACC-037)', async () => {
    const userId = await createActiveUser(harness, 'busy@example.test');
    const tokens = await signIn(harness, 'busy@example.test');
    const registry = use(AccountClosureBlockerRegistry);
    const withdraw = [
      registry.register(() => Promise.resolve([AccountClosureBlocker.ActiveBooking])),
      registry.register(() =>
        Promise.resolve([AccountClosureBlocker.OpenPayment, AccountClosureBlocker.ActiveBooking]),
      ),
    ];

    try {
      await expect(close(tokens.accessToken)).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_CLOSURE_BLOCKED,
        unmetConditions: [AccountClosureBlocker.ActiveBooking, AccountClosureBlocker.OpenPayment],
        message:
          'This account cannot be closed yet: a booking is still active; a payment is still being processed.',
      });
    } finally {
      withdraw.forEach((dispose) => dispose());
    }

    expect(
      (await harness.dataSource.getRepository(UserEntity).findOneByOrFail({ id: userId })).status,
    ).toBe(UserStatus.Active);
    await expect(subjectOf(harness, tokens.accessToken)).resolves.toBeDefined();
  });

  it('is refused to a staff member until an administrator removes the role', async () => {
    const staff = await createStaffMember(harness, 'staff@example.test', [PlatformRole.Moderator]);

    await expect(close(staff.tokens.accessToken)).rejects.toMatchObject({
      code: ErrorCode.ACCOUNT_CLOSURE_BLOCKED,
      unmetConditions: [AccountClosureBlocker.StaffRole],
    });
  });

  it('wins over a sign-in whose password check it overtakes', async () => {
    const userId = await createActiveUser(harness, 'overtaken@example.test');
    const tokens = await signIn(harness, 'overtaken@example.test');
    const hasher = harness.moduleRef.get<PasswordHasher>(PASSWORD_HASHER);
    const verify = hasher.verify.bind(hasher);
    vi.spyOn(hasher, 'verify').mockImplementationOnce(async (hash, password) => {
      const matches = await verify(hash, password);
      await close(tokens.accessToken);
      return matches;
    });

    await expect(signIn(harness, 'overtaken@example.test')).rejects.toMatchObject({
      code: ErrorCode.INVALID_CREDENTIALS,
    });
    expect(await count(SessionEntity, { userId, status: 'active' })).toBe(0);
  });

  it('leaves the database refusing a credential for the closed account', async () => {
    const userId = await createActiveUser(harness, 'sealed@example.test');
    await close((await signIn(harness, 'sealed@example.test')).accessToken);

    await expect(
      harness.dataSource.query(
        `INSERT INTO user_credentials (user_id, password_hash, password_changed_at)
         VALUES ($1, '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA', now())`,
        [userId],
      ),
    ).rejects.toThrow(/closed account cannot hold a credential/);
  });
});
