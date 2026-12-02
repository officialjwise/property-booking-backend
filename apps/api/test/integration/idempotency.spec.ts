import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock';
import type { AppError } from '../../src/common/errors/app-error';
import { IdempotencyRecordEntity } from '../../src/common/idempotency/idempotency-record.entity';
import { IdempotencyService } from '../../src/common/idempotency/idempotency.service';
import { closeTestDataSource, getTestDataSource, truncateAll } from '../database-harness';

/**
 * PLT-013 to PLT-016 and BOOK-017, BOOK-018.
 *
 * A client that times out and retries must not create a second booking or a
 * second charge. The unique index is the mechanism; these tests prove the
 * behaviour it produces, including under genuine concurrency.
 */
describe('idempotency', () => {
  let dataSource: DataSource;
  let clock: FixedClock;
  let service: IdempotencyService;

  const request = {
    key: 'idem-key-00000001',
    endpoint: 'POST /bookings',
    subjectId: 'user-1',
  };

  beforeAll(async () => {
    dataSource = await getTestDataSource();
  });

  beforeEach(async () => {
    await truncateAll(dataSource);
    clock = new FixedClock('2026-12-02T09:00:00.000Z');
    service = new IdempotencyService(dataSource, clock);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  const digest = (body: unknown) => service.digest(body);

  it('claims an unseen key', async () => {
    const claim = await service.claim({ ...request, requestDigest: digest({ unitId: 'u-1' }) });

    expect(claim.outcome).toBe('claimed');
    const row = await dataSource.getRepository(IdempotencyRecordEntity).findOneByOrFail({
      idempotencyKey: request.key,
    });
    expect(row.status).toBe('in_progress');
    expect(row.expiresAt.getTime()).toBe(clock.nowMs() + 24 * 3_600_000);
  });

  it('reports the original as in progress while it is still running', async () => {
    const body = digest({ unitId: 'u-1' });
    await service.claim({ ...request, requestDigest: body });

    await expect(service.claim({ ...request, requestDigest: body })).rejects.toMatchObject({
      code: ErrorCode.IDEMPOTENT_REQUEST_IN_PROGRESS,
    });
  });

  it('replays the stored response once the original completed', async () => {
    const body = digest({ unitId: 'u-1' });
    const first = await service.claim({ ...request, requestDigest: body });
    await service.complete(first.recordId, 201, { id: 'booking-1', reference: 'BK-1' });

    const second = await service.claim({ ...request, requestDigest: body });

    expect(second.outcome).toBe('replay');
    expect(second.replayStatus).toBe(201);
    expect(second.replayBody).toEqual({ id: 'booking-1', reference: 'BK-1' });
  });

  it('rejects the same key with a different body', async () => {
    // BOOK-018: silently accepting this is how one key creates two different
    // bookings.
    const first = await service.claim({ ...request, requestDigest: digest({ unitId: 'u-1' }) });
    await service.complete(first.recordId, 201, { id: 'booking-1' });

    await expect(
      service.claim({ ...request, requestDigest: digest({ unitId: 'u-2' }) }),
    ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });
  });

  it('scopes keys to the caller, so two users may use the same key', async () => {
    const body = digest({ unitId: 'u-1' });
    await service.claim({ ...request, requestDigest: body });

    const other = await service.claim({ ...request, subjectId: 'user-2', requestDigest: body });

    expect(other.outcome).toBe('claimed');
  });

  it('scopes keys to the endpoint, so one key cannot be replayed elsewhere', async () => {
    const body = digest({ unitId: 'u-1' });
    await service.claim({ ...request, requestDigest: body });

    const other = await service.claim({
      ...request,
      endpoint: 'POST /payment-intents',
      requestDigest: body,
    });

    expect(other.outcome).toBe('claimed');
  });

  it('frees the key when the request failed, so a retry can proceed', async () => {
    const body = digest({ unitId: 'u-1' });
    const first = await service.claim({ ...request, requestDigest: body });
    await service.release(first.recordId);

    const retry = await service.claim({ ...request, requestDigest: body });
    expect(retry.outcome).toBe('claimed');
  });

  it('does not free a key whose request already completed', async () => {
    const body = digest({ unitId: 'u-1' });
    const first = await service.claim({ ...request, requestDigest: body });
    await service.complete(first.recordId, 201, { id: 'booking-1' });

    await service.release(first.recordId);

    const again = await service.claim({ ...request, requestDigest: body });
    expect(again.outcome).toBe('replay');
  });

  it('lets exactly one of many concurrent identical requests through', async () => {
    // The real scenario: a mobile client on a flaky connection fires the same
    // request five times before any response arrives.
    const body = digest({ unitId: 'u-1' });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.claim({ ...request, requestDigest: body })),
    );

    const claimed = results.filter(
      (result) => result.status === 'fulfilled' && result.value.outcome === 'claimed',
    );
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(claimed).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const result of rejected) {
      const reason = result.reason as AppError;
      expect(reason).toMatchObject({ code: ErrorCode.IDEMPOTENT_REQUEST_IN_PROGRESS });
    }

    expect(await dataSource.getRepository(IdempotencyRecordEntity).count()).toBe(1);
  });

  describe('expiry', () => {
    it('purges records that have passed their retention', async () => {
      await service.claim({ ...request, requestDigest: digest({ unitId: 'u-1' }) });

      clock.advanceHours(25);
      const purged = await service.purgeExpired();

      expect(purged).toBe(1);
      expect(await dataSource.getRepository(IdempotencyRecordEntity).count()).toBe(0);
    });

    it('leaves records that are still within retention', async () => {
      await service.claim({ ...request, requestDigest: digest({ unitId: 'u-1' }) });

      clock.advanceHours(23);

      expect(await service.purgeExpired()).toBe(0);
    });

    it('treats a key reused after purge as new', async () => {
      const body = digest({ unitId: 'u-1' });
      const first = await service.claim({ ...request, requestDigest: body });
      await service.complete(first.recordId, 201, { id: 'booking-1' });

      clock.advanceHours(25);
      await service.purgeExpired();

      const after = await service.claim({ ...request, requestDigest: body });
      expect(after.outcome).toBe('claimed');
    });
  });
});
