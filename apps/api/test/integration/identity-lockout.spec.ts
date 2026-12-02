import { AuditAction, ErrorCode } from '@officialjwise/property-booking-contracts';
import { CLOCK } from '../../src/common/clock/clock';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { AttemptThrottle } from '../../src/modules/identity/application/credentials/attempt-throttle';
import { IDENTIFIER_THROTTLE_POLICY } from '../../src/modules/identity/domain/login-throttle';
import { PASSWORD_HASHER, type PasswordHasher } from '../../src/modules/identity/domain/ports';
import { AuthKeys } from '../../src/modules/identity/infrastructure/auth-keys';
import { LoginAttemptEntity } from '../../src/modules/identity/infrastructure/entities/login-attempt.entity';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { PASSWORD, createActiveUser, signIn } from '../support/identity-flows';

/**
 * ACC-015 and ACC-016. Progressive delay and a temporary lock, per identifier
 * and per source address, recorded in Postgres so a Redis restart cannot hand
 * out a fresh set of guesses.
 */
describe('sign-in throttling and lockout', () => {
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

  const WRONG = 'definitely not the password';
  /**
   * Long enough to clear the longest progressive delay before the lock (32s),
   * short enough that ten attempts stay inside one fifteen-minute burst.
   */
  const PACE_SECONDS = 60;

  /** One attempt with a wrong password, then a pause that clears any delay. */
  async function failOnce(email: string): Promise<string> {
    try {
      await signIn(harness, email, WRONG);
      return 'signed-in';
    } catch (error) {
      return (error as { code: string }).code;
    } finally {
      harness.clock.advanceSeconds(PACE_SECONDS);
    }
  }

  describe('per identifier', () => {
    it('slows down after the free attempts, with Retry-After', async () => {
      await createActiveUser(harness, 'slow@example.test');
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.freeFailures + 1; attempt += 1) {
        await expect(signIn(harness, 'slow@example.test', WRONG)).rejects.toMatchObject({
          code: ErrorCode.INVALID_CREDENTIALS,
        });
      }

      // Four failures: the next attempt must wait a second.
      await expect(signIn(harness, 'slow@example.test')).rejects.toMatchObject({
        code: ErrorCode.RATE_LIMITED,
        retryAfterSeconds: 1,
      });

      harness.clock.advanceSeconds(1);
      await expect(signIn(harness, 'slow@example.test')).resolves.toBeDefined();
    });

    it('locks after ten failures, refusing even the right password', async () => {
      await createActiveUser(harness, 'locked@example.test');
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures; attempt += 1) {
        expect(await failOnce('locked@example.test')).toBe(ErrorCode.INVALID_CREDENTIALS);
      }

      await expect(signIn(harness, 'locked@example.test', PASSWORD)).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
        httpStatus: 423,
        retryAfterSeconds: expect.any(Number),
      });
    });

    it('unlocks by itself once the lock has run its course', async () => {
      await createActiveUser(harness, 'unlock@example.test');
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures; attempt += 1) {
        await failOnce('unlock@example.test');
      }
      const lastFailure = harness.clock.nowMs() - PACE_SECONDS * 1_000;

      harness.clock.set(
        new Date(lastFailure + IDENTIFIER_THROTTLE_POLICY.lockSeconds * 1_000 - 1_000),
      );
      await expect(signIn(harness, 'unlock@example.test')).rejects.toMatchObject({
        code: ErrorCode.ACCOUNT_LOCKED,
      });

      harness.clock.advanceSeconds(1);
      await expect(signIn(harness, 'unlock@example.test')).resolves.toBeDefined();
    });

    it('treats an unknown identifier exactly like a known one, so a lock reveals nothing', async () => {
      await createActiveUser(harness, 'known@example.test');
      const sequence = async (email: string, start: string): Promise<string[]> => {
        harness.clock.set(start);
        const outcomes: string[] = [];
        for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures + 1; attempt += 1) {
          outcomes.push(await failOnce(email));
        }
        return outcomes;
      };

      const known = await sequence('known@example.test', '2026-06-01T10:00:00.000Z');
      const unknown = await sequence('nobody@example.test', '2026-06-01T12:00:00.000Z');

      expect(unknown).toEqual(known);
      expect(
        known
          .slice(0, IDENTIFIER_THROTTLE_POLICY.maxFailures)
          .every((code) => code === ErrorCode.INVALID_CREDENTIALS),
      ).toBe(true);
      expect(known.at(-1)).toBe(ErrorCode.ACCOUNT_LOCKED);
    });

    it('resets the count after a successful sign-in', async () => {
      await createActiveUser(harness, 'reset-count@example.test');
      for (let attempt = 0; attempt < IDENTIFIER_THROTTLE_POLICY.maxFailures - 1; attempt += 1) {
        await failOnce('reset-count@example.test');
      }
      await expect(signIn(harness, 'reset-count@example.test')).resolves.toBeDefined();

      // A fresh allowance, not the one failure that would have locked it.
      expect(await failOnce('reset-count@example.test')).toBe(ErrorCode.INVALID_CREDENTIALS);
      await expect(signIn(harness, 'reset-count@example.test')).resolves.toBeDefined();
    });

    it('stores a keyed digest of the identifier, never the address', async () => {
      await failOnce('Private.Person@example.test');

      const rows = await harness.dataSource.getRepository(LoginAttemptEntity).find();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.identifierDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows)).not.toMatch(/private\.person/i);
    });
  });

  describe('per source address', () => {
    it('slows and then refuses an address spraying many identifiers', async () => {
      // The suite's own configuration keeps address limits out of the way, so
      // this builds the throttle with production-like thresholds.
      const config = {
        ...harness.config,
        throttle: { ...harness.config.throttle, addressFreeFailures: 2, addressMaxFailures: 4 },
      };
      const throttle = new AttemptThrottle(
        harness.dataSource,
        harness.moduleRef.get(CLOCK),
        config,
        harness.moduleRef.get(AuthKeys),
        harness.moduleRef.get(AuditService),
      );
      const address = '198.51.100.23';
      const keyFor = (n: number) => throttle.keyFor(`spray-${n}@example.test`, address);
      const fail = async (n: number) => {
        const attempt = await throttle.begin(keyFor(n));
        await throttle.settle(harness.dataSource.manager, attempt, 'invalid_credentials');
      };

      for (let n = 0; n < 3; n += 1) {
        await fail(n);
      }
      // Three failures from one address against three different identifiers:
      // each identifier is clean, but the address must now wait.
      await expect(throttle.begin(keyFor(99))).rejects.toMatchObject({
        code: ErrorCode.RATE_LIMITED,
      });

      harness.clock.advanceSeconds(1);
      await fail(3);
      await expect(throttle.begin(keyFor(100))).rejects.toMatchObject({
        code: ErrorCode.RATE_LIMITED,
      });

      // Another address is unaffected.
      await expect(
        throttle.begin(throttle.keyFor('spray-100@example.test', '198.51.100.24')),
      ).resolves.toMatchObject({ id: expect.any(String) });
    });
  });

  describe('concurrent guesses', () => {
    it('lets at most the free attempts plus one reach the password hasher', async () => {
      // A check-then-record limiter lets a whole parallel burst through before
      // any of it is counted. Reserving each attempt before the check means
      // every request sees the others in flight.
      await createActiveUser(harness, 'burst@example.test');
      const hasher = harness.moduleRef.get<PasswordHasher>(PASSWORD_HASHER);
      const verify = vi.spyOn(hasher, 'verify');

      const results = await Promise.allSettled(
        Array.from({ length: 30 }, () => signIn(harness, 'burst@example.test', WRONG)),
      );

      // The bound is the security property. A perfectly simultaneous burst may
      // let none through at all, every request seeing the others in flight;
      // that is the safe direction, and refused reservations are not counted,
      // so the identifier is clean again once the burst is over.
      const reachedHasher = verify.mock.calls.length;
      expect(reachedHasher).toBeLessThanOrEqual(IDENTIFIER_THROTTLE_POLICY.freeFailures + 1);

      const codes = results.map((result) =>
        result.status === 'rejected' ? (result.reason as { code: string }).code : 'signed-in',
      );
      expect(codes.filter((code) => code === ErrorCode.INVALID_CREDENTIALS)).toHaveLength(
        reachedHasher,
      );
      expect(
        codes.every(
          (code) => code === ErrorCode.INVALID_CREDENTIALS || code === ErrorCode.RATE_LIMITED,
        ),
      ).toBe(true);

      // Nothing is left marked as in progress.
      const unsettled = await harness.dataSource
        .getRepository(LoginAttemptEntity)
        .countBy({ outcome: 'in_progress' });
      expect(unsettled).toBe(0);

      // And the burst has not locked the owner out: past any delay, the right
      // password works.
      harness.clock.advanceSeconds(IDENTIFIER_THROTTLE_POLICY.maxDelaySeconds);
      await expect(signIn(harness, 'burst@example.test')).resolves.toBeDefined();
    });
  });

  describe('audit (PLT-002)', () => {
    it('records every success and failure', async () => {
      const userId = await createActiveUser(harness, 'audited@example.test');
      await failOnce('audited@example.test');
      await failOnce('stranger@example.test');
      const tokens = await signIn(harness, 'audited@example.test');

      const events = await harness.dataSource.getRepository(AuditEventEntity).find({
        where: [
          { action: AuditAction.AuthLoginFailed },
          { action: AuditAction.AuthLoginSucceeded },
        ],
        order: { occurredAt: 'ASC' },
      });
      expect(events.map((event) => [event.action, event.targetType])).toEqual([
        [AuditAction.AuthLoginFailed, 'user'],
        [AuditAction.AuthLoginFailed, 'login_identifier'],
        [AuditAction.AuthLoginSucceeded, 'session'],
      ]);
      expect(events[0]?.targetId).toBe(userId);
      expect(events[2]).toMatchObject({ actorId: userId, targetId: tokens.sessionId });
      expect(events.every((event) => event.sourceIp === '203.0.113.7')).toBe(true);
    });
  });
});
