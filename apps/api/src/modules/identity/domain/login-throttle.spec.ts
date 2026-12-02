import {
  IDENTIFIER_THROTTLE_POLICY,
  addressThrottlePolicy,
  digestIdentifier,
  evaluateThrottle,
  stricterVerdict,
  throttleLookbackSeconds,
  type ThrottleVerdict,
} from './login-throttle';

/** ACC-015 and ACC-016: progressive delay, then a temporary lock. */
describe('sign-in throttling (ACC-015, ACC-016)', () => {
  const NOW = new Date('2026-06-01T12:00:00.000Z');
  const policy = IDENTIFIER_THROTTLE_POLICY;

  /** `count` failures, the newest `newestSecondsAgo` before NOW, one second apart. */
  const failures = (count: number, newestSecondsAgo = 0): Date[] =>
    Array.from(
      { length: count },
      (_, index) => new Date(NOW.getTime() - (newestSecondsAgo + index) * 1_000),
    );

  it('allows the free attempts without delay', () => {
    for (let count = 0; count <= policy.freeFailures; count += 1) {
      expect(evaluateThrottle(failures(count), NOW, policy)).toEqual({ kind: 'allowed' });
    }
  });

  it('doubles the required wait for each failure beyond the free ones', () => {
    const waits = [4, 5, 6, 7, 8, 9].map((count) => {
      const verdict = evaluateThrottle(failures(count), NOW, policy);
      return verdict.kind === 'delayed' ? verdict.retryAfterSeconds : verdict.kind;
    });

    expect(waits).toEqual([1, 2, 4, 8, 16, 32]);
  });

  it('allows the next attempt once the delay has passed', () => {
    expect(evaluateThrottle(failures(6, 4), NOW, policy)).toEqual({ kind: 'allowed' });
    expect(evaluateThrottle(failures(6, 3), NOW, policy)).toEqual({
      kind: 'delayed',
      retryAfterSeconds: 1,
    });
  });

  it('locks at the maximum, for the lock duration from the last failure', () => {
    expect(evaluateThrottle(failures(policy.maxFailures), NOW, policy)).toEqual({
      kind: 'locked',
      retryAfterSeconds: policy.lockSeconds,
    });
    expect(evaluateThrottle(failures(policy.maxFailures, 600), NOW, policy)).toEqual({
      kind: 'locked',
      retryAfterSeconds: policy.lockSeconds - 600,
    });
  });

  it('holds the lock for its full duration, even as the burst that caused it ages', () => {
    // The verdict is a pure function of recorded failures and the time. There
    // is no flag a password reset or anything else could clear (ACC-016), and
    // the failures that triggered the lock keep it in force until it ends.
    const lockedAt = failures(policy.maxFailures, policy.lockSeconds - 1);
    expect(evaluateThrottle(lockedAt, NOW, policy)).toEqual({
      kind: 'locked',
      retryAfterSeconds: 1,
    });

    const expired = failures(policy.maxFailures, policy.lockSeconds);
    expect(evaluateThrottle(expired, NOW, policy)).toEqual({ kind: 'allowed' });
  });

  it('counts a burst against its own window, so evenly paced guesses still lock', () => {
    // Ten failures each 90 seconds apart all fall within fifteen minutes of
    // the last one. Measured from "now", the first would already be out.
    const paced = Array.from(
      { length: policy.maxFailures },
      (_, index) => new Date(NOW.getTime() - index * 90_000),
    );

    expect(evaluateThrottle(paced, NOW, policy).kind).toBe('locked');
  });

  it('does not count failures more than one window apart as one burst', () => {
    const spread = Array.from(
      { length: policy.maxFailures },
      (_, index) => new Date(NOW.getTime() - index * (policy.windowSeconds * 1_000)),
    );

    expect(evaluateThrottle(spread, NOW, policy).kind).not.toBe('locked');
  });

  it('ignores failures from the future, and a burst whose lock has run out', () => {
    const old = Array.from(
      { length: 50 },
      () => new Date(NOW.getTime() - policy.lockSeconds * 1_000),
    );
    const future = [new Date(NOW.getTime() + 60_000)];

    expect(evaluateThrottle([...old, ...future], NOW, policy)).toEqual({ kind: 'allowed' });
  });

  it('looks back far enough to see a burst whose lock is still running', () => {
    expect(throttleLookbackSeconds(policy)).toBe(policy.windowSeconds + policy.lockSeconds);
  });

  it('does not depend on the order failures are supplied in', () => {
    const shuffled = [...failures(7)].reverse();

    expect(evaluateThrottle(shuffled, NOW, policy)).toEqual(
      evaluateThrottle(failures(7), NOW, policy),
    );
  });

  it('applies configured thresholds to source addresses', () => {
    const address = addressThrottlePolicy(20, 100);

    expect(evaluateThrottle(failures(20), NOW, address)).toEqual({ kind: 'allowed' });
    expect(evaluateThrottle(failures(21), NOW, address).kind).toBe('delayed');
    expect(evaluateThrottle(failures(100), NOW, address).kind).toBe('locked');
  });

  describe('attempts in flight', () => {
    const inFlight = (count: number) => Array.from({ length: count }, () => NOW);

    it('let an attempt through while the free allowance covers everything in flight', () => {
      expect(evaluateThrottle([], NOW, policy, inFlight(policy.freeFailures))).toEqual({
        kind: 'allowed',
      });
      expect(
        evaluateThrottle(failures(1, 60), NOW, policy, inFlight(policy.freeFailures - 1)),
      ).toEqual({
        kind: 'allowed',
      });
    });

    it('hold an attempt back for one base interval when they would exceed it', () => {
      expect(evaluateThrottle([], NOW, policy, inFlight(policy.freeFailures + 1))).toEqual({
        kind: 'delayed',
        retryAfterSeconds: policy.baseDelaySeconds,
      });
      expect(evaluateThrottle(failures(2, 60), NOW, policy, inFlight(2))).toEqual({
        kind: 'delayed',
        retryAfterSeconds: policy.baseDelaySeconds,
      });
    });

    it('never lock, however many there are: they are not failures yet', () => {
      expect(evaluateThrottle([], NOW, policy, inFlight(500))).toEqual({
        kind: 'delayed',
        retryAfterSeconds: policy.baseDelaySeconds,
      });
    });

    it('never shorten a lock or delay that settled failures have earned', () => {
      expect(evaluateThrottle(failures(policy.maxFailures), NOW, policy, inFlight(1))).toEqual({
        kind: 'locked',
        retryAfterSeconds: policy.lockSeconds,
      });
      expect(evaluateThrottle(failures(7), NOW, policy, inFlight(1))).toEqual({
        kind: 'delayed',
        retryAfterSeconds: 8,
      });
    });
  });

  describe('combining identifier and address verdicts', () => {
    const allowed: ThrottleVerdict = { kind: 'allowed' };
    const delayed = (seconds: number): ThrottleVerdict => ({
      kind: 'delayed',
      retryAfterSeconds: seconds,
    });
    const locked = (seconds: number): ThrottleVerdict => ({
      kind: 'locked',
      retryAfterSeconds: seconds,
    });

    it('takes a lock over a delay over nothing', () => {
      expect(stricterVerdict(allowed, delayed(4))).toEqual(delayed(4));
      expect(stricterVerdict(delayed(400), locked(5))).toEqual(locked(5));
    });

    it('takes the longer wait between two of a kind', () => {
      expect(stricterVerdict(delayed(2), delayed(8))).toEqual(delayed(8));
      expect(stricterVerdict(locked(900), locked(60))).toEqual(locked(900));
    });
  });

  describe('identifier digest', () => {
    const key = Buffer.alloc(32, 7);

    it('is stable, keyed and hex', () => {
      expect(digestIdentifier(key, 'ama@example.test')).toBe(
        digestIdentifier(key, 'ama@example.test'),
      );
      expect(digestIdentifier(key, 'ama@example.test')).toMatch(/^[0-9a-f]{64}$/);
      expect(digestIdentifier(Buffer.alloc(32, 8), 'ama@example.test')).not.toBe(
        digestIdentifier(key, 'ama@example.test'),
      );
    });
  });
});
