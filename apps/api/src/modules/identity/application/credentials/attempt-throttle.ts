import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService, type RecordAuditInput } from '@/modules/audit/public';
import { normaliseEmail } from '../../domain/email';
import {
  IDENTIFIER_THROTTLE_POLICY,
  IN_FLIGHT_GRACE_SECONDS,
  addressThrottlePolicy,
  digestIdentifier,
  evaluateThrottle,
  stricterVerdict,
  throttleLookbackSeconds,
  type ThrottlePolicy,
  type ThrottleVerdict,
} from '../../domain/login-throttle';
import { AuthKeys } from '../../infrastructure/auth-keys';
import {
  LoginAttemptEntity,
  LoginAttemptOutcome,
  THROTTLE_RELEVANT_OUTCOMES,
} from '../../infrastructure/entities/login-attempt.entity';

/** What an attempt is counted against. */
export interface AttemptKey {
  readonly identifierDigest: string;
  readonly sourceAddress: string | null;
  /** Known internally when the identifier names an account. Never varies a response. */
  readonly userId: string | null;
}

/** A reserved attempt, to be settled exactly once with its outcome. */
export interface Attempt {
  readonly id: string;
  readonly key: AttemptKey;
}

/**
 * Throttling for every credential check: password sign-in, the MFA challenge
 * and step-up. ACC-015 and ACC-016.
 *
 * Reserve, then check, then settle. An attempt is recorded as `in_progress`
 * before the throttle is evaluated, so concurrent requests see one another in
 * flight and hold back. Of any number of concurrent attempts on a fresh
 * identifier, at most `freeFailures + 1` reach the password hasher; a plain
 * check-then-record limiter lets the whole burst through. Attempts in flight
 * only ever delay, by one base interval; locks and delay lengths come from
 * settled failures alone, so a burst never earns anyone a false lock.
 *
 * The record lives in Postgres rather than Redis. A lock that evaporates when
 * Redis restarts hands an attacker a fresh set of guesses, and a security
 * control should not fail open.
 */
@Injectable()
export class AttemptThrottle {
  private readonly addressPolicy: ThrottlePolicy;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly keys: AuthKeys,
    private readonly audit: AuditService,
  ) {
    this.addressPolicy = addressThrottlePolicy(
      config.throttle.addressFreeFailures,
      config.throttle.addressMaxFailures,
    );
  }

  keyFor(email: string, sourceAddress: string | null, userId: string | null = null): AttemptKey {
    return {
      identifierDigest: digestIdentifier(this.keys.identifierKey, normaliseEmail(email)),
      sourceAddress,
      userId,
    };
  }

  /**
   * Reserves an attempt and returns it, or refuses: `ACCOUNT_LOCKED` (423)
   * when the identifier is locked, `RATE_LIMITED` (429) when the address is
   * locked or either must wait. A refused reservation is settled as such and
   * not counted, so hammering a locked account does not extend its lock.
   */
  async begin(key: AttemptKey): Promise<Attempt> {
    const attempt: Attempt = { id: randomUUID(), key };
    const now = this.clock.now();
    // Committed on its own, before the check, so concurrent attempts see it.
    await this.dataSource.getRepository(LoginAttemptEntity).insert({
      id: attempt.id,
      attemptedAt: now,
      identifierDigest: key.identifierDigest,
      sourceAddress: key.sourceAddress,
      userId: key.userId,
      outcome: LoginAttemptOutcome.InProgress,
    });

    const [identifierHistory, addressHistory] = await Promise.all([
      this.history('identifier', attempt, now, IDENTIFIER_THROTTLE_POLICY),
      key.sourceAddress === null
        ? Promise.resolve(EMPTY_HISTORY)
        : this.history('address', attempt, now, this.addressPolicy),
    ]);

    const identifierVerdict = evaluateThrottle(
      identifierHistory.failures,
      now,
      IDENTIFIER_THROTTLE_POLICY,
      identifierHistory.inFlight,
    );
    if (identifierVerdict.kind === 'locked') {
      await this.settle(this.dataSource.manager, attempt, LoginAttemptOutcome.Locked);
      throw new AppError(ErrorCode.ACCOUNT_LOCKED, 'Too many failed attempts. Try again later.', {
        retryAfterSeconds: identifierVerdict.retryAfterSeconds,
      });
    }

    const addressVerdict: ThrottleVerdict =
      key.sourceAddress === null
        ? { kind: 'allowed' }
        : evaluateThrottle(
            addressHistory.failures,
            now,
            this.addressPolicy,
            addressHistory.inFlight,
          );
    const verdict = stricterVerdict(addressVerdict, identifierVerdict);
    if (verdict.kind !== 'allowed') {
      await this.settle(this.dataSource.manager, attempt, LoginAttemptOutcome.Throttled);
      throw new AppError(ErrorCode.RATE_LIMITED, 'Too many attempts. Wait before trying again.', {
        retryAfterSeconds: verdict.retryAfterSeconds,
      });
    }
    return attempt;
  }

  /** Records how a reserved attempt ended, in the caller's transaction. */
  async settle(
    manager: EntityManager,
    attempt: Attempt,
    outcome: Exclude<LoginAttemptOutcome, 'in_progress'>,
    userId: string | null = attempt.key.userId,
  ): Promise<void> {
    await manager
      .createQueryBuilder()
      .update(LoginAttemptEntity)
      .set({ outcome, userId })
      .where('id = :id', { id: attempt.id })
      .execute();
  }

  /**
   * Settles a failed attempt and audits it, together, in a transaction of its
   * own: the refusal that follows must not roll the record back.
   */
  async recordFailure(
    attempt: Attempt,
    outcome: Exclude<LoginAttemptOutcome, 'in_progress' | 'succeeded' | 'mfa_challenged'>,
    audit: RecordAuditInput,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.settle(manager, attempt, outcome);
      await this.audit.record(audit, manager);
    });
  }

  /**
   * The recent history of one key, excluding this attempt: settled failures,
   * and other attempts still in flight. An attempt in flight past the grace
   * period is counted as the failed guess it most likely was.
   *
   * For an identifier, only attempts since its last success count. For an
   * address, a success resets nothing: an attacker could otherwise interleave
   * sign-ins to an account of their own to keep the counter low.
   */
  private async history(
    scope: 'identifier' | 'address',
    attempt: Attempt,
    now: Date,
    policy: ThrottlePolicy,
  ): Promise<AttemptHistory> {
    const byIdentifier = scope === 'identifier';
    // Enough rows for every failure that can matter, even when the newest
    // ones are all in flight: beyond `freeFailures + 1` in flight, the answer
    // is "wait" whatever lies behind them.
    const limit = policy.maxFailures + policy.freeFailures + 1;
    const rows = await this.dataSource.query<Array<{ attempted_at: Date; outcome: string }>>(
      `SELECT attempted_at, outcome
         FROM login_attempts
        WHERE ${byIdentifier ? 'identifier_digest = $1' : 'source_address = $1::inet'}
          AND id <> $2
          AND attempted_at > $3
          AND attempted_at <= $4
          AND outcome = ANY($5::text[])
          ${
            byIdentifier
              ? `AND attempted_at > COALESCE(
                   (SELECT max(attempted_at) FROM login_attempts
                     WHERE identifier_digest = $1 AND outcome = 'succeeded'),
                   '-infinity'::timestamptz)`
              : ''
          }
        ORDER BY attempted_at DESC
        LIMIT $6`,
      [
        byIdentifier ? attempt.key.identifierDigest : attempt.key.sourceAddress,
        attempt.id,
        new Date(now.getTime() - throttleLookbackSeconds(policy) * 1_000),
        now,
        THROTTLE_RELEVANT_OUTCOMES,
        limit,
      ],
    );

    const graceStart = now.getTime() - IN_FLIGHT_GRACE_SECONDS * 1_000;
    const history: { failures: Date[]; inFlight: Date[] } = { failures: [], inFlight: [] };
    for (const row of rows) {
      const isInFlight =
        row.outcome === LoginAttemptOutcome.InProgress && row.attempted_at.getTime() > graceStart;
      (isInFlight ? history.inFlight : history.failures).push(row.attempted_at);
    }
    return history;
  }
}

interface AttemptHistory {
  readonly failures: readonly Date[];
  readonly inFlight: readonly Date[];
}

const EMPTY_HISTORY: AttemptHistory = Object.freeze({ failures: [], inFlight: [] });
