import { describe, expect, it } from 'vitest';
import { REFUND_ALERT_AFTER_ATTEMPTS, REFUND_MAX_ATTEMPTS, refundBackoffMs } from './refunds';

describe('refund backoff (PAY-035)', () => {
  it('waits a minute after the first failure, doubling, never more than an hour', () => {
    expect(
      [1, 2, 3, 4, 5, 6, 7, 8, 20].map((attempts) => refundBackoffMs(attempts) / 60_000),
    ).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
  });

  it('alerts finance before it stops retrying', () => {
    expect(REFUND_ALERT_AFTER_ATTEMPTS).toBeLessThan(REFUND_MAX_ATTEMPTS);
  });
});
