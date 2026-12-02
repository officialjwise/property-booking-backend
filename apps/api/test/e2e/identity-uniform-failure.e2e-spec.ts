import { performance } from 'node:perf_hooks';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { Response } from 'supertest';
import { PASSWORD } from '../support/identity-flows';
import { api, bootHttp, registerOverHttp, type HttpHarness } from '../support/http-harness';

/**
 * ACC-014. An unknown address, a wrong password and an unverified account are
 * indistinguishable to the caller, in content and in timing.
 *
 * Content is asserted exactly. Timing is asserted statistically: medians over
 * interleaved samples, compared with a tolerance wide enough to absorb a busy
 * machine and narrow enough to catch the real failure, which is an order of
 * magnitude (no password hash at all for an unknown address).
 */
describe('uniform authentication failure (ACC-014, e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  const WRONG = 'not the password for this account';

  /** Headers whose value legitimately differs per request. */
  const VOLATILE_HEADERS = new Set(['date', 'x-correlation-id', 'etag', 'content-length']);

  function shape(response: Response) {
    const { correlationId, timestamp, ...error } = response.body.error as Record<string, unknown>;
    return {
      status: response.status,
      error,
      // Names only: rate-limit counters change value on every request.
      headerNames: Object.keys(response.headers)
        .filter((name) => !VOLATILE_HEADERS.has(name))
        .sort(),
      hasCorrelationId: typeof correlationId === 'string',
      hasTimestamp: typeof timestamp === 'string',
    };
  }

  const attempt = (email: string, password: string) =>
    harness.http().post(api('/auth/sessions')).send({ email, password });

  it('returns an identical response body for all three cases', async () => {
    await registerOverHttp(harness, 'real@example.test');
    await harness
      .http()
      .post(api('/auth/registrations'))
      .send({ email: 'unverified@example.test' })
      .expect(202);

    const unknown = await attempt('nobody@example.test', PASSWORD);
    const wrongPassword = await attempt('real@example.test', WRONG);
    const unverified = await attempt('unverified@example.test', PASSWORD);

    expect(shape(unknown)).toEqual(shape(wrongPassword));
    expect(shape(unverified)).toEqual(shape(wrongPassword));
    expect(shape(unknown)).toMatchObject({
      status: 401,
      error: { code: ErrorCode.INVALID_CREDENTIALS, message: 'Those credentials are not valid.' },
    });
    // Not even an unverified account's correct password changes the answer.
    expect(unverified.body.error).not.toHaveProperty('details');
  });

  it('takes the same time for all three cases', async () => {
    const SAMPLES = 12;
    const real = Array.from({ length: SAMPLES }, (_, n) => `real-${n}@example.test`);
    const pending = Array.from({ length: SAMPLES }, (_, n) => `pending-${n}@example.test`);
    const unknown = Array.from({ length: SAMPLES }, (_, n) => `unknown-${n}@example.test`);

    // One account per sample keeps every identifier inside its free attempts,
    // so no response is a fast throttling refusal.
    for (const email of real) {
      await registerOverHttp(harness, email);
    }
    for (const email of pending) {
      await harness.http().post(api('/auth/registrations')).send({ email }).expect(202);
    }

    // Warm the path so JIT compilation does not land on the first case measured.
    for (const email of ['warm-1@example.test', 'warm-2@example.test', 'warm-3@example.test']) {
      await attempt(email, WRONG).expect(401);
    }

    const timings = {
      unknown: [] as number[],
      wrongPassword: [] as number[],
      unverified: [] as number[],
    };
    const timed = async (bucket: number[], email: string, password: string): Promise<void> => {
      const started = performance.now();
      await attempt(email, password).expect(401);
      bucket.push(performance.now() - started);
    };

    // Interleaved, so drift in machine load affects all three alike.
    for (let n = 0; n < SAMPLES; n += 1) {
      await timed(timings.unknown, unknown[n]!, PASSWORD);
      await timed(timings.wrongPassword, real[n]!, WRONG);
      await timed(timings.unverified, pending[n]!, PASSWORD);
    }

    const medians = Object.values(timings).map(median);
    const ratio = Math.max(...medians) / Math.min(...medians);

    // Without the dummy hash an unknown address answers several times faster
    // than a wrong password. Within half again of each other is uniform.
    expect(ratio).toBeLessThan(1.5);
  });
});

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}
