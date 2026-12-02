import { createHmac } from 'node:crypto';

/**
 * Sign-in throttling. ACC-015 and ACC-016.
 *
 * Counted per identifier and per source address, each with progressive delay
 * and then a temporary lock. Pure: the caller supplies the failure history and
 * the time, which is what lets the arithmetic be tested exhaustively.
 *
 * Two properties are worth stating because they are easy to break:
 *
 *  - Throttling keys on the identifier whether or not an account exists, so
 *    the lock itself cannot be used to discover which addresses are
 *    registered.
 *  - The lock is computed from failed attempts, not stored as a flag. Nothing
 *    else, a password reset included, can clear it early.
 */
export interface ThrottlePolicy {
  /** Failures tolerated before any delay is imposed. */
  readonly freeFailures: number;
  /** Failures at which the key is locked outright. */
  readonly maxFailures: number;
  /** Delay after the first failure beyond the free ones, doubling each time. */
  readonly baseDelaySeconds: number;
  readonly maxDelaySeconds: number;
  readonly lockSeconds: number;
  /** How far back failures count. */
  readonly windowSeconds: number;
}

/** Per identifier: three free attempts, doubling delays, locked at ten for fifteen minutes. */
export const IDENTIFIER_THROTTLE_POLICY: ThrottlePolicy = Object.freeze({
  freeFailures: 3,
  maxFailures: 10,
  baseDelaySeconds: 1,
  maxDelaySeconds: 300,
  lockSeconds: 900,
  windowSeconds: 900,
});

/** Per source address. Thresholds are configuration: carriers share addresses. */
export function addressThrottlePolicy(freeFailures: number, maxFailures: number): ThrottlePolicy {
  return Object.freeze({
    freeFailures,
    maxFailures,
    baseDelaySeconds: 1,
    maxDelaySeconds: 300,
    lockSeconds: 900,
    windowSeconds: 900,
  });
}

export type ThrottleVerdict =
  | { readonly kind: 'allowed' }
  | { readonly kind: 'delayed'; readonly retryAfterSeconds: number }
  | { readonly kind: 'locked'; readonly retryAfterSeconds: number };

const ALLOWED: ThrottleVerdict = Object.freeze({ kind: 'allowed' as const });

/**
 * How far back a caller must look for failures to evaluate a policy
 * correctly: one window for the burst, plus however long that burst's lock
 * or delay can still be running.
 */
export function throttleLookbackSeconds(policy: ThrottlePolicy): number {
  return policy.windowSeconds + Math.max(policy.lockSeconds, policy.maxDelaySeconds);
}

/**
 * An attempt still unsettled after this long is treated as an abandoned
 * guess, that is, a failure. A request that crashes mid-attempt must not
 * become a free one.
 */
export const IN_FLIGHT_GRACE_SECONDS = 60;

/**
 * The verdict is the state the most recent failure left behind: the burst of
 * failures within one window of it decides the lock or the delay, and the
 * clock runs from that failure. Measuring the burst from "now" instead would
 * let a lock dissolve early as its oldest failures aged out, and would let
 * evenly paced guesses never reach the threshold at all.
 *
 * Attempts still in flight decide nothing about locks or delay lengths:
 * they are not failures yet. They only hold this attempt back, for one base
 * interval, when together with the recent failures they would exceed the free
 * allowance. That is what bounds a burst of parallel guesses to at most
 * `freeFailures + 1` reaching the password check, without a burst of honest
 * sign-ins ever being told it is locked.
 *
 * @param failures settled failures in any order. Anything after `now` is
 *   ignored, so a caller that over-fetches is safe.
 * @param inFlight other attempts on the same key that have not settled yet.
 */
export function evaluateThrottle(
  failures: readonly Date[],
  now: Date,
  policy: ThrottlePolicy,
  inFlight: readonly Date[] = [],
): ThrottleVerdict {
  const settled = evaluateSettled(failures, now, policy);
  if (settled.kind !== 'allowed' || inFlight.length === 0) {
    return settled;
  }
  const windowStart = now.getTime() - policy.windowSeconds * 1_000;
  const recentFailures = failures.filter(
    (failure) => failure.getTime() > windowStart && failure.getTime() <= now.getTime(),
  ).length;
  return recentFailures + inFlight.length > policy.freeFailures
    ? { kind: 'delayed', retryAfterSeconds: policy.baseDelaySeconds }
    : settled;
}

function evaluateSettled(
  failures: readonly Date[],
  now: Date,
  policy: ThrottlePolicy,
): ThrottleVerdict {
  const times = failures
    .map((failure) => failure.getTime())
    .filter((time) => time <= now.getTime())
    .sort((a, b) => b - a);

  const newest = times[0];
  if (newest === undefined) {
    return ALLOWED;
  }
  const burst = times.filter((time) => time > newest - policy.windowSeconds * 1_000).length;

  if (burst >= policy.maxFailures) {
    const lockedUntil = newest + policy.lockSeconds * 1_000;
    return now.getTime() < lockedUntil
      ? { kind: 'locked', retryAfterSeconds: secondsUntil(lockedUntil, now) }
      : ALLOWED;
  }

  if (burst > policy.freeFailures) {
    const exponent = burst - policy.freeFailures - 1;
    const delaySeconds = Math.min(policy.baseDelaySeconds * 2 ** exponent, policy.maxDelaySeconds);
    const nextAllowed = newest + delaySeconds * 1_000;
    if (now.getTime() < nextAllowed) {
      return { kind: 'delayed', retryAfterSeconds: secondsUntil(nextAllowed, now) };
    }
  }
  return ALLOWED;
}

/** The more restrictive of two verdicts: a lock outranks a delay, a longer wait a shorter one. */
export function stricterVerdict(a: ThrottleVerdict, b: ThrottleVerdict): ThrottleVerdict {
  const rank = (verdict: ThrottleVerdict): number =>
    verdict.kind === 'locked' ? 2 : verdict.kind === 'delayed' ? 1 : 0;
  if (rank(a) !== rank(b)) {
    return rank(a) > rank(b) ? a : b;
  }
  if (a.kind === 'allowed' || b.kind === 'allowed') {
    return a;
  }
  return a.retryAfterSeconds >= b.retryAfterSeconds ? a : b;
}

/**
 * The identifier as stored in `login_attempts`: a keyed digest of the
 * normalised address. Keyed, so the table cannot be reversed by hashing a
 * list of known addresses without the server's key.
 */
export function digestIdentifier(key: Buffer, normalisedEmail: string): string {
  return createHmac('sha256', key).update(`pmtp.identifier.v1:${normalisedEmail}`).digest('hex');
}

function secondsUntil(instantMs: number, now: Date): number {
  return Math.max(1, Math.ceil((instantMs - now.getTime()) / 1_000));
}
