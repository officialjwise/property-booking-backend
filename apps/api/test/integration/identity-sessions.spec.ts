import {
  AuditAction,
  ErrorCode,
  SessionRevocationReason,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { AuthenticateAccessTokenUseCase } from '../../src/modules/identity/application/sessions/authenticate-access-token.use-case';
import { RefreshSessionUseCase } from '../../src/modules/identity/application/sessions/refresh-session.use-case';
import { RevokeSessionUseCase } from '../../src/modules/identity/application/sessions/revoke-session.use-case';
import { SignOutUseCase } from '../../src/modules/identity/application/sessions/sign-out.use-case';
import { ListSessionsUseCase } from '../../src/modules/identity/application/sessions/list-sessions.use-case';
import { IDENTIFIER_THROTTLE_POLICY } from '../../src/modules/identity/domain/login-throttle';
import { PASSWORD_HASHER, type PasswordHasher } from '../../src/modules/identity/domain/ports';
import { SessionEntity } from '../../src/modules/identity/infrastructure/entities/session.entity';
import { UserCredentialEntity } from '../../src/modules/identity/infrastructure/entities/user-credential.entity';
import {
  Argon2idPasswordHasher,
  ScryptPasswordHasher,
} from '../../src/modules/identity/infrastructure/password-hashers';
import * as argon2 from 'argon2';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { PASSWORD, createActiveUser, signIn } from '../support/identity-flows';

/**
 * ACC-018 to ACC-024. Sessions, rotation, reuse detection and revocation,
 * against the real schema and the real use-cases.
 */
describe('sessions and refresh tokens', () => {
  let harness: ApplicationHarness;
  let refresh: RefreshSessionUseCase;
  let authenticate: AuthenticateAccessTokenUseCase;

  beforeAll(async () => {
    harness = await bootApplication();
    refresh = harness.moduleRef.get(RefreshSessionUseCase);
    authenticate = harness.moduleRef.get(AuthenticateAccessTokenUseCase);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const session = (id: string) =>
    harness.dataSource.getRepository(SessionEntity).findOneByOrFail({ id });
  const rotate = (refreshToken: string) => refresh.execute({ refreshToken, origin: ORIGIN });

  describe('refresh rotation (ACC-019, ACC-020)', () => {
    it('issues a new pair and moves the session to the next generation', async () => {
      await createActiveUser(harness, 'rotate@example.test');
      const first = await signIn(harness, 'rotate@example.test');

      const second = await rotate(first.refreshToken);

      expect(second.sessionId).toBe(first.sessionId);
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect((await session(first.sessionId)).refreshGeneration).toBe(1);
      await expect(authenticate.execute(second.accessToken)).resolves.toMatchObject({
        sessionId: first.sessionId,
      });
    });

    it('rejects a consumed refresh token and kills the whole family', async () => {
      await createActiveUser(harness, 'reuse@example.test');
      const first = await signIn(harness, 'reuse@example.test');
      const second = await rotate(first.refreshToken);

      // The first token was used once already: this is a replay.
      await expect(rotate(first.refreshToken)).rejects.toMatchObject({
        code: ErrorCode.TOKEN_REUSE_DETECTED,
      });

      const revoked = await session(first.sessionId);
      expect(revoked.status).toBe('revoked');
      expect(revoked.revocationReason).toBe(SessionRevocationReason.RefreshTokenReuse);

      // Everything issued in the family is dead: the legitimate successor
      // token and its access token both stop working, and the successor's
      // holder is told why.
      await expect(rotate(second.refreshToken)).rejects.toMatchObject({
        code: ErrorCode.TOKEN_REUSE_DETECTED,
      });
      await expect(authenticate.execute(second.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    });

    it('raises a security audit event on reuse (PLT-002)', async () => {
      const userId = await createActiveUser(harness, 'audit-reuse@example.test');
      const first = await signIn(harness, 'audit-reuse@example.test');
      await rotate(first.refreshToken);
      await rotate(first.refreshToken).catch(() => undefined);

      const events = await harness.dataSource
        .getRepository(AuditEventEntity)
        .findBy({ action: AuditAction.AuthTokenReuseDetected });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        targetType: 'session',
        targetId: first.sessionId,
        metadata: { userId, presentedGeneration: 0, currentGeneration: 1 },
      });
    });

    it('lets exactly one of several concurrent uses of one token rotate it', async () => {
      await createActiveUser(harness, 'race@example.test');
      const first = await signIn(harness, 'race@example.test');

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => rotate(first.refreshToken)),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(rejected).toHaveLength(4);
      for (const result of rejected) {
        expect(result.reason).toMatchObject({ code: ErrorCode.TOKEN_REUSE_DETECTED });
      }
      // Single use means the losers are replays, so the family is revoked.
      expect((await session(first.sessionId)).status).toBe('revoked');
    });

    it('changes nothing when the token is forged or garbled', async () => {
      await createActiveUser(harness, 'forged@example.test');
      const first = await signIn(harness, 'forged@example.test');
      const garbled = `${first.refreshToken.slice(0, -2)}AA`;

      await expect(rotate(garbled)).rejects.toMatchObject({ code: ErrorCode.UNAUTHENTICATED });
      await expect(rotate('not-a-refresh-token')).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });

      expect((await session(first.sessionId)).status).toBe('active');
      await expect(rotate(first.refreshToken)).resolves.toBeDefined();
    });

    it('never extends the session past its absolute lifetime', async () => {
      await createActiveUser(harness, 'lifetime@example.test');
      let tokens = await signIn(harness, 'lifetime@example.test');
      const expiresAt = tokens.refreshTokenExpiresAt;

      harness.clock.advanceDays(10);
      tokens = await rotate(tokens.refreshToken);
      expect(tokens.refreshTokenExpiresAt).toBe(expiresAt);

      harness.clock.set(expiresAt);
      await expect(rotate(tokens.refreshToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    });
  });

  describe('concurrent sign-ins', () => {
    /**
     * Up to the identifier's free attempts plus one can be in flight at once
     * and all succeed: each sees at most the free number of others. Beyond
     * that, the throttle cannot tell a burst of guesses from a burst of honest
     * sign-ins and asks the extras to retry a second later.
     */
    const SIMULTANEOUS = IDENTIFIER_THROTTLE_POLICY.freeFailures + 1;

    it('open independent sessions without corrupting one another', async () => {
      await createActiveUser(harness, 'concurrent@example.test');

      const sessions = await Promise.all(
        Array.from({ length: SIMULTANEOUS }, () => signIn(harness, 'concurrent@example.test')),
      );

      expect(new Set(sessions.map((tokens) => tokens.sessionId)).size).toBe(SIMULTANEOUS);
      const rows = await harness.dataSource.getRepository(SessionEntity).find();
      expect(rows.every((row) => row.refreshGeneration === 0 && row.status === 'active')).toBe(
        true,
      );

      // Each family rotates on its own...
      const rotated = await Promise.all(sessions.map((tokens) => rotate(tokens.refreshToken)));
      expect(rotated.map((tokens) => tokens.sessionId)).toEqual(
        sessions.map((tokens) => tokens.sessionId),
      );

      // ...and reuse in one family leaves every other family alone.
      const [victim, ...others] = sessions;
      await rotate(victim!.refreshToken).catch(() => undefined);
      expect((await session(victim!.sessionId)).status).toBe('revoked');
      for (const other of others) {
        expect((await session(other.sessionId)).status).toBe('active');
      }
    });

    it('asks a sign-in beyond that to retry shortly, and the retry succeeds', async () => {
      await createActiveUser(harness, 'crowd@example.test');

      const results = await Promise.allSettled(
        Array.from({ length: SIMULTANEOUS * 3 }, () => signIn(harness, 'crowd@example.test')),
      );

      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({
            code: ErrorCode.RATE_LIMITED,
            retryAfterSeconds: 1,
          });
        }
      }
      harness.clock.advanceSeconds(1);
      await expect(signIn(harness, 'crowd@example.test')).resolves.toBeDefined();
    });
  });

  describe('revocation (ACC-022, ACC-023)', () => {
    it('takes effect within the access token lifetime: on the very next request', async () => {
      await createActiveUser(harness, 'revoke@example.test');
      const phone = await signIn(harness, 'revoke@example.test');
      const laptop = await signIn(harness, 'revoke@example.test');
      const laptopSubject = await authenticate.execute(laptop.accessToken);

      await harness.moduleRef.get(RevokeSessionUseCase).execute(laptopSubject, phone.sessionId);

      // No clock movement at all: revocation does not wait for expiry.
      await expect(authenticate.execute(phone.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(rotate(phone.refreshToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(authenticate.execute(laptop.accessToken)).resolves.toBeDefined();
      expect((await session(phone.sessionId)).revocationReason).toBe(
        SessionRevocationReason.RevokedByUser,
      );
    });

    it('signs out the current session and only that one', async () => {
      await createActiveUser(harness, 'signout@example.test');
      const kept = await signIn(harness, 'signout@example.test');
      const ended = await signIn(harness, 'signout@example.test');

      await harness.moduleRef
        .get(SignOutUseCase)
        .execute(await authenticate.execute(ended.accessToken));

      await expect(authenticate.execute(ended.accessToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
      await expect(authenticate.execute(kept.accessToken)).resolves.toBeDefined();
      expect((await session(ended.sessionId)).revocationReason).toBe(
        SessionRevocationReason.Logout,
      );
    });

    it('reports another person’s session as not found and leaves it alone', async () => {
      await createActiveUser(harness, 'owner@example.test');
      await createActiveUser(harness, 'intruder@example.test');
      const owner = await signIn(harness, 'owner@example.test');
      const intruder = await authenticate.execute(
        (await signIn(harness, 'intruder@example.test')).accessToken,
      );

      await expect(
        harness.moduleRef.get(RevokeSessionUseCase).execute(intruder, owner.sessionId),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      expect((await session(owner.sessionId)).status).toBe('active');
    });
  });

  describe('hash upgrade on sign-in (ACC-012)', () => {
    it('re-hashes a password stored under weaker parameters, and it still works', async () => {
      const userId = await createActiveUser(harness, 'upgrade@example.test');
      const weaker = new Argon2idPasswordHasher(argon2, {
        memoryCost: 8_192,
        timeCost: 1,
        parallelism: 1,
      });
      await harness.dataSource.query(
        `UPDATE user_credentials SET password_hash = $2 WHERE user_id = $1`,
        [userId, await weaker.hash(PASSWORD)],
      );
      const stored = () =>
        harness.dataSource.getRepository(UserCredentialEntity).findOneByOrFail({ userId });

      expect((await stored()).passwordHash).toContain('m=8192,t=1,p=1');
      await signIn(harness, 'upgrade@example.test');

      expect((await stored()).passwordHash).toContain('m=19456,t=2,p=1');
      await expect(signIn(harness, 'upgrade@example.test')).resolves.toBeDefined();
    });

    it('moves a password stored under the scrypt fallback onto Argon2id', async () => {
      const userId = await createActiveUser(harness, 'from-scrypt@example.test');
      const fallback = new ScryptPasswordHasher({ logN: 10, blockSize: 8, parallelization: 1 });
      await harness.dataSource.query(
        `UPDATE user_credentials SET password_hash = $2 WHERE user_id = $1`,
        [userId, await fallback.hash(PASSWORD)],
      );

      await signIn(harness, 'from-scrypt@example.test');

      const credential = await harness.dataSource
        .getRepository(UserCredentialEntity)
        .findOneByOrFail({ userId });
      expect(credential.passwordHash.startsWith('$argon2id$')).toBe(true);
    });
  });

  describe('races with account changes', () => {
    /**
     * Commits `change` from inside the password check, which is exactly the
     * gap a real reset or suspension could land in: after the password was
     * verified, before the session is opened.
     */
    function changeDuringPasswordCheck(change: () => Promise<unknown>) {
      const hasher = harness.moduleRef.get<PasswordHasher>(PASSWORD_HASHER);
      const verify = hasher.verify.bind(hasher);
      vi.spyOn(hasher, 'verify').mockImplementationOnce(async (hash, password) => {
        const matches = await verify(hash, password);
        await change();
        return matches;
      });
    }

    const sessionsOf = (userId: string) =>
      harness.dataSource.getRepository(SessionEntity).countBy({ userId });

    it('opens no session for a password that was replaced mid-sign-in', async () => {
      const userId = await createActiveUser(harness, 'race-reset@example.test');
      const replacement = await harness.moduleRef
        .get<PasswordHasher>(PASSWORD_HASHER)
        .hash('an entirely different passphrase');
      changeDuringPasswordCheck(() =>
        harness.dataSource.query(
          `UPDATE user_credentials SET password_hash = $2 WHERE user_id = $1`,
          [userId, replacement],
        ),
      );

      await expect(signIn(harness, 'race-reset@example.test')).rejects.toMatchObject({
        code: ErrorCode.INVALID_CREDENTIALS,
      });
      expect(await sessionsOf(userId)).toBe(0);
    });

    it('opens no session for an account suspended mid-sign-in', async () => {
      const userId = await createActiveUser(harness, 'race-suspend@example.test');
      changeDuringPasswordCheck(() =>
        harness.dataSource.query(
          `UPDATE users SET status = 'suspended', suspended_at = now() WHERE id = $1`,
          [userId],
        ),
      );

      await expect(signIn(harness, 'race-suspend@example.test')).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_SUSPENDED,
      });
      expect(await sessionsOf(userId)).toBe(0);
    });
  });

  describe('idle timeout (ACC-024)', () => {
    it('ends a session that goes unrefreshed for the idle timeout', async () => {
      await createActiveUser(harness, 'idle@example.test');
      const idle = harness.config.auth.sessionIdleTimeoutSeconds;
      let tokens = await signIn(harness, 'idle@example.test');

      // Using it resets the idle clock...
      harness.clock.advanceSeconds(idle - 1);
      tokens = await rotate(tokens.refreshToken);

      // ...and leaving it alone for the full timeout ends it.
      harness.clock.advanceSeconds(idle);
      await expect(rotate(tokens.refreshToken)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    });

    it('drops an idle session from the session list', async () => {
      await createActiveUser(harness, 'idle-list@example.test');
      const forgotten = await signIn(harness, 'idle-list@example.test');
      harness.clock.advanceSeconds(harness.config.auth.sessionIdleTimeoutSeconds);
      const current = await signIn(harness, 'idle-list@example.test');

      const page = await harness.moduleRef
        .get(ListSessionsUseCase)
        .execute(await authenticate.execute(current.accessToken), {});

      expect(page.items.map((item) => item.id)).toEqual([current.sessionId]);
      expect(page.items.map((item) => item.id)).not.toContain(forgotten.sessionId);
    });
  });

  describe('security notice', () => {
    it('emails the account holder when reuse ends their session', async () => {
      await createActiveUser(harness, 'notice@example.test');
      const first = await signIn(harness, 'notice@example.test');
      await rotate(first.refreshToken);
      await rotate(first.refreshToken).catch(() => undefined);
      await rotate(first.refreshToken).catch(() => undefined);
      await harness.deliverOutbox();

      const notices = harness.mail
        .messagesTo('notice@example.test')
        .filter((message) => message.template === 'security_notice.refresh_token_reuse');
      // One notice for one revocation, however many replays followed it.
      expect(notices).toHaveLength(1);
      expect(notices[0]?.text).not.toMatch(/token=|eyJ/);
    });
  });

  describe('access token expiry', () => {
    it('expires after its lifetime and reports TOKEN_EXPIRED so the client refreshes', async () => {
      await createActiveUser(harness, 'expiry@example.test');
      const tokens = await signIn(harness, 'expiry@example.test');

      harness.clock.advanceSeconds(tokens.accessTokenExpiresInSeconds - 1);
      await expect(authenticate.execute(tokens.accessToken)).resolves.toBeDefined();

      harness.clock.advanceSeconds(1);
      await expect(authenticate.execute(tokens.accessToken)).rejects.toMatchObject({
        code: ErrorCode.TOKEN_EXPIRED,
      });
      await expect(rotate(tokens.refreshToken)).resolves.toBeDefined();
    });
  });
});
