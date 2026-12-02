import type { DataSource } from 'typeorm';
import { SystemClock } from '../../src/common/clock/clock';
import { runWithContext } from '../../src/common/correlation/request-context';
import { buildAppConfig } from '../../src/config/app-config';
import { OutboxHandlerRegistry } from '../../src/modules/outbox/application/outbox-handler.registry';
import { OutboxRelayService } from '../../src/modules/outbox/application/outbox-relay.service';
import { OutboxService } from '../../src/modules/outbox/application/outbox.service';
import { OutboxEventEntity } from '../../src/modules/outbox/infrastructure/outbox-event.entity';
import { closeTestDataSource, getTestDataSource, truncateAll } from '../database-harness';

/**
 * PLT-006 to PLT-012.
 *
 * The outbox exists so that an external effect happens if and only if the
 * state change that caused it committed. Everything here tests one half of
 * that sentence or the other.
 */
describe('transactional outbox', () => {
  let dataSource: DataSource;
  let outbox: OutboxService;
  let registry: OutboxHandlerRegistry;
  let relay: OutboxRelayService;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
    outbox = new OutboxService();
  });

  beforeEach(async () => {
    await truncateAll(dataSource);
    registry = new OutboxHandlerRegistry();
    relay = new OutboxRelayService(dataSource, registry, new SystemClock(), buildAppConfig());
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  const publish = async (
    eventType: string,
    payload: Record<string, unknown> = {},
    options: { eraseOnDelivery?: boolean } = {},
  ) =>
    runWithContext({ correlationId: 'corr-outbox' }, () =>
      dataSource.transaction((manager) =>
        outbox.publish(
          { aggregateType: 'booking', aggregateId: 'booking-1', eventType, payload, ...options },
          manager,
        ),
      ),
    );

  it('writes the event in the caller transaction', async () => {
    await publish('booking.confirmed', { reference: 'BK-1' });

    const rows = await dataSource.getRepository(OutboxEventEntity).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.eventType).toBe('booking.confirmed');
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.correlationId).toBe('corr-outbox');
  });

  it('writes nothing when the transaction rolls back', async () => {
    // The whole point: no notification about a booking that was never made.
    await expect(
      dataSource.transaction(async (manager) => {
        await outbox.publish(
          {
            aggregateType: 'booking',
            aggregateId: 'b',
            eventType: 'booking.confirmed',
            payload: {},
          },
          manager,
        );
        throw new Error('deliberate rollback');
      }),
    ).rejects.toThrow('deliberate rollback');

    expect(await dataSource.getRepository(OutboxEventEntity).count()).toBe(0);
  });

  it('delivers a pending event to its handler and marks it delivered', async () => {
    const seen: string[] = [];
    registry.register('booking.confirmed', async (event) => {
      seen.push(event.eventType);
      await Promise.resolve();
    });

    await publish('booking.confirmed');
    const delivered = await relay.drain();

    expect(delivered).toBe(1);
    expect(seen).toEqual(['booking.confirmed']);

    const row = await dataSource.getRepository(OutboxEventEntity).findOneByOrFail({
      eventType: 'booking.confirmed',
    });
    expect(row.status).toBe('delivered');
    expect(row.deliveredAt).toBeInstanceOf(Date);
  });

  it('passes the payload through unchanged', async () => {
    let received: Record<string, unknown> | undefined;
    registry.register('booking.confirmed', async (event) => {
      received = event.payload;
      await Promise.resolve();
    });

    await publish('booking.confirmed', { reference: 'BK-9', nights: 3, nested: { a: [1, 2] } });
    await relay.drain();

    expect(received).toEqual({ reference: 'BK-9', nights: 3, nested: { a: [1, 2] } });
  });

  it('runs every handler registered for the event type', async () => {
    const calls: string[] = [];
    registry.register('booking.confirmed', async () => {
      calls.push('first');
      await Promise.resolve();
    });
    registry.register('booking.confirmed', async () => {
      calls.push('second');
      await Promise.resolve();
    });

    await publish('booking.confirmed');
    await relay.drain();

    expect(calls).toEqual(['first', 'second']);
  });

  it('marks an unhandled event delivered rather than retrying it forever', async () => {
    await publish('nobody.listens');
    const delivered = await relay.drain();

    expect(delivered).toBe(1);
    const row = await dataSource.getRepository(OutboxEventEntity).findOneByOrFail({
      eventType: 'nobody.listens',
    });
    expect(row.status).toBe('delivered');
  });

  it('does not claim the same row twice in one drain', async () => {
    let invocations = 0;
    registry.register('booking.confirmed', async () => {
      invocations += 1;
      await Promise.resolve();
    });

    await publish('booking.confirmed');
    await relay.drain();
    await relay.drain();

    expect(invocations).toBe(1);
  });

  it('claims nothing when the backlog is empty', async () => {
    let invocations = 0;
    registry.register('anything', async () => {
      invocations += 1;
      await Promise.resolve();
    });

    expect(await relay.drain()).toBe(0);
    expect(invocations).toBe(0);
  });

  describe('an event erased on delivery (ACC-036)', () => {
    const personal = { email: 'person@example.test' };
    const rows = () => dataSource.getRepository(OutboxEventEntity).find();

    it('is written like any other, marked to be erased', async () => {
      await publish('account.closed', personal, { eraseOnDelivery: true });
      await publish('booking.confirmed');

      expect(
        (await rows()).map(({ eventType, eraseOnDelivery }) => ({ eventType, eraseOnDelivery })),
      ).toEqual(
        expect.arrayContaining([
          { eventType: 'account.closed', eraseOnDelivery: true },
          { eventType: 'booking.confirmed', eraseOnDelivery: false },
        ]),
      );
    });

    it('reaches its handler with the payload, then the row is deleted', async () => {
      const received: Array<Record<string, unknown>> = [];
      registry.register('account.closed', async (event) => {
        received.push(event.payload);
        await Promise.resolve();
      });
      await publish('account.closed', personal, { eraseOnDelivery: true });
      await publish('booking.confirmed');

      expect(await relay.drain()).toBe(2);

      expect(received).toEqual([personal]);
      expect(await rows()).toEqual([
        expect.objectContaining({ eventType: 'booking.confirmed', status: 'delivered' }),
      ]);
    });

    it('is kept, payload and all, while its handler fails, and deleted once it succeeds', async () => {
      let failing = true;
      registry.register('account.closed', async () => {
        if (failing) {
          throw new Error('mail provider down');
        }
        await Promise.resolve();
      });
      await publish('account.closed', personal, { eraseOnDelivery: true });

      expect(await relay.drain()).toBe(0);
      expect(await rows()).toEqual([
        expect.objectContaining({ status: 'pending', attempts: 1, payload: personal }),
      ]);

      failing = false;
      await dataSource.query(`UPDATE outbox_events SET available_at = now()`);
      expect(await relay.drain()).toBe(1);
      expect(await rows()).toEqual([]);
    });

    it('is deleted when nobody handles it', async () => {
      await publish('nobody.listens', personal, { eraseOnDelivery: true });

      expect(await relay.drain()).toBe(1);
      expect(await rows()).toEqual([]);
    });
  });

  describe('failure handling', () => {
    it('backs off and keeps the event pending when a handler throws', async () => {
      registry.register('booking.confirmed', () => Promise.reject(new Error('downstream down')));

      await publish('booking.confirmed');
      const delivered = await relay.drain();

      expect(delivered).toBe(0);
      const row = await dataSource.getRepository(OutboxEventEntity).findOneByOrFail({
        eventType: 'booking.confirmed',
      });
      expect(row.status).toBe('pending');
      expect(row.attempts).toBe(1);
      expect(row.lastError).toContain('downstream down');
      expect(row.availableAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('moves an event to dead after the attempt ceiling', async () => {
      registry.register('booking.confirmed', () => Promise.reject(new Error('permanent')));
      await publish('booking.confirmed');

      // Pretend eight attempts have already been made and are due now.
      await dataSource.query(
        `UPDATE outbox_events SET attempts = 8, available_at = now() - interval '1 minute'`,
      );
      await relay.drain();

      const row = await dataSource.getRepository(OutboxEventEntity).findOneByOrFail({
        eventType: 'booking.confirmed',
      });
      expect(row.status).toBe('dead');
      expect(row.lastError).toContain('permanent');
    });

    it('recovers once the handler stops failing', async () => {
      let shouldFail = true;
      registry.register('booking.confirmed', async () => {
        if (shouldFail) {
          throw new Error('temporary');
        }
        await Promise.resolve();
      });

      await publish('booking.confirmed');
      await relay.drain();

      shouldFail = false;
      await dataSource.query(`UPDATE outbox_events SET available_at = now()`);
      expect(await relay.drain()).toBe(1);
    });
  });

  it('reports the backlog for alerting', async () => {
    await publish('a.pending');
    await dataSource.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, correlation_id, status, last_error)
       VALUES ('x', 'y', 'a.dead', '{}'::jsonb, 'c', 'dead', 'gave up')`,
    );

    const backlog = await relay.backlog();

    expect(backlog.pending).toBe(1);
    expect(backlog.dead).toBe(1);
    expect(backlog.oldestPendingSeconds).toBeGreaterThanOrEqual(0);
  });
});
