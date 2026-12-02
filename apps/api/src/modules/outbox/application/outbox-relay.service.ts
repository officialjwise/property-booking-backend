import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import type { OutboxEventEntity } from '../infrastructure/outbox-event.entity';
import { OutboxHandlerRegistry } from './outbox-handler.registry';

const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 60;

interface ClaimedRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  event_version: number;
  payload: Record<string, unknown>;
  correlation_id: string;
  attempts: number;
  erase_on_delivery: boolean;
  created_at: Date;
  available_at: Date;
}

/**
 * Moves committed events out of the database and into their handlers.
 *
 * Claiming uses `FOR UPDATE SKIP LOCKED` inside the claiming statement itself,
 * so several relay instances can run at once without processing the same row
 * and without blocking each other. Each claim also pushes `available_at`
 * forward, which doubles as a lease: a relay that dies mid-batch releases its
 * rows automatically when the lease lapses.
 *
 * Delivery is at-least-once. Handlers are required to be idempotent.
 */
@Injectable()
export class OutboxRelayService {
  private readonly logger = new Logger(OutboxRelayService.name);
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Interval('outbox-relay', 2_000)
  async tick(): Promise<void> {
    if (this.config.role === 'api') {
      return; // the worker role owns delivery
    }
    if (this.running) {
      return; // never overlap with the previous tick
    }
    this.running = true;
    try {
      await this.drain();
    } catch (error) {
      this.logger.error(`Outbox relay tick failed: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Exposed so integration tests can drain deterministically. */
  async drain(): Promise<number> {
    const claimed = await this.claim(BATCH_SIZE);
    let delivered = 0;

    for (const row of claimed) {
      const succeeded = await this.deliver(row);
      if (succeeded) {
        delivered += 1;
      }
    }

    return delivered;
  }

  private async claim(limit: number): Promise<ClaimedRow[]> {
    /*
     * The UPDATE is wrapped in a CTE and the statement ends in a SELECT on
     * purpose. A top-level `UPDATE ... RETURNING` comes back from the driver
     * as `[rows, affectedCount]`, which is easy to iterate by accident and
     * yields one undefined "row" per call. Ending on a SELECT gives plain
     * rows and nothing to get wrong.
     */
    const rows = await this.dataSource.query<ClaimedRow[]>(
      `
      WITH due AS (
        SELECT id
        FROM outbox_events
        WHERE status = 'pending' AND available_at <= now()
        ORDER BY available_at, id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      ),
      claimed AS (
        UPDATE outbox_events o
           SET attempts = o.attempts + 1,
               available_at = now() + ($2 * interval '1 second')
          FROM due
         WHERE o.id = due.id
        RETURNING o.id, o.aggregate_type, o.aggregate_id, o.event_type, o.event_version,
                  o.payload, o.correlation_id, o.attempts, o.erase_on_delivery,
                  o.created_at, o.available_at
      )
      SELECT * FROM claimed
      `,
      [limit, LEASE_SECONDS],
    );

    return Array.isArray(rows) ? rows.filter((row) => typeof row?.id === 'string') : [];
  }

  private async deliver(row: ClaimedRow): Promise<boolean> {
    const event = toEntityShape(row);
    const handlers = this.registry.handlersFor(event.eventType);

    if (handlers.length === 0) {
      this.registry.warnIfUnhandled(event.eventType);
      await this.markDelivered(row);
      return true;
    }

    try {
      for (const handler of handlers) {
        await handler(event);
      }
      await this.markDelivered(row);
      return true;
    } catch (error) {
      await this.markFailed(row, error);
      return false;
    }
  }

  /**
   * A row whose payload holds personal data is deleted rather than kept. If
   * the relay dies between the handlers and this statement, the lease lapses
   * and the event is delivered again: a duplicate message at worst, then the
   * row goes.
   */
  private async markDelivered(row: ClaimedRow): Promise<void> {
    if (row.erase_on_delivery) {
      await this.dataSource.query(`DELETE FROM outbox_events WHERE id = $1`, [row.id]);
      return;
    }
    await this.dataSource.query(
      `UPDATE outbox_events SET status = 'delivered', delivered_at = now(), last_error = NULL
       WHERE id = $1`,
      [row.id],
    );
  }

  private async markFailed(row: ClaimedRow, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);

    if (row.attempts >= MAX_ATTEMPTS) {
      this.logger.error(
        `Outbox event ${row.id} (${row.event_type}) dead after ${row.attempts} attempts: ${message}`,
      );
      await this.dataSource.query(
        `UPDATE outbox_events SET status = 'dead', last_error = $2 WHERE id = $1`,
        [row.id, message.slice(0, 2_000)],
      );
      return;
    }

    // Exponential backoff with jitter, so a downstream outage does not turn
    // into a synchronised retry storm when it recovers.
    const base = Math.min(2 ** row.attempts, 300);
    const jitter = Math.random() * base * 0.25;
    const delaySeconds = Math.round(base + jitter);

    await this.dataSource.query(
      `UPDATE outbox_events
          SET available_at = now() + ($2 * interval '1 second'),
              last_error = $3
        WHERE id = $1`,
      [row.id, delaySeconds, message.slice(0, 2_000)],
    );
  }

  /** Operational metric: how far behind is delivery? */
  async backlog(): Promise<{ pending: number; dead: number; oldestPendingSeconds: number }> {
    const rows = await this.dataSource.query<
      Array<{ pending: string; dead: string; oldest: string | null }>
    >(
      `SELECT
         count(*) FILTER (WHERE status = 'pending')                       AS pending,
         count(*) FILTER (WHERE status = 'dead')                          AS dead,
         EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'pending'))) AS oldest
       FROM outbox_events`,
    );
    const row = rows[0];
    return {
      pending: Number(row?.pending ?? 0),
      dead: Number(row?.dead ?? 0),
      oldestPendingSeconds: Math.round(Number(row?.oldest ?? 0)),
    };
  }

  /** Clock is injected for symmetry with the rest of the codebase. */
  get now(): Date {
    return this.clock.now();
  }
}

function toEntityShape(row: ClaimedRow): OutboxEventEntity {
  return {
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    eventVersion: row.event_version,
    payload: row.payload,
    correlationId: row.correlation_id,
    eraseOnDelivery: row.erase_on_delivery,
    status: 'pending',
    attempts: row.attempts,
    availableAt: row.available_at,
    createdAt: row.created_at,
    deliveredAt: null,
    lastError: null,
  };
}
