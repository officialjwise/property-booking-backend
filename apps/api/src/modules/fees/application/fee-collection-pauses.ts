import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';

/**
 * When `FEATURE_PAYMENTS` was off, as the fee jobs saw it (FEE-017, with
 * ADS-024 for subscriptions and FEE-010 to FEE-012 for listing fees).
 * Collection being unavailable is not an organization failing to pay, so no
 * clock that ends a subscription's entitlements or lapses a listing runs
 * while a pause is open. The database reads the clocks from these records
 * (`pmtp_fee_clock_reaches`), so the gate, the public read and the jobs see
 * the same pause.
 *
 * Only the jobs record a pause, each at the start of its run, so a switch is
 * seen within one tick. A boot does not record one: every test boots an
 * application, and the documentation build boots one, without being a
 * deployment that collects or stops collecting.
 */
@Injectable()
export class FeeCollectionPauses {
  /**
   * Collection off opens a pause unless one is open; on closes the open
   * one. Two runs at once meet `fee_collection_pauses_one_open`, or the
   * closed row, and the second does nothing.
   */
  async observe(
    manager: EntityManager,
    collecting: boolean,
    now: Date,
  ): Promise<'opened' | 'closed' | null> {
    if (!collecting) {
      const opened = await manager.query<Array<{ id: string }>>(
        `INSERT INTO fee_collection_pauses (id, started_at) VALUES ($1, $2)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [randomUUID(), now],
      );
      return opened.length > 0 ? 'opened' : null;
    }
    // A CTE ending on a SELECT: a top-level UPDATE ... RETURNING comes back
    // from the driver as [rows, count].
    const closed = await manager.query<Array<{ id: string }>>(
      `WITH closed AS (
         UPDATE fee_collection_pauses SET ended_at = $1
          WHERE ended_at IS NULL AND started_at < $1
         RETURNING id
       )
       SELECT id FROM closed`,
      [now],
    );
    return closed.length > 0 ? 'closed' : null;
  }

  /** Whether collection was off at `at`, as recorded. */
  async pausedAt(manager: EntityManager, at: Date): Promise<boolean> {
    const [row] = await manager.query<Array<{ paused: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM fee_collection_pauses
          WHERE started_at <= $1 AND (ended_at IS NULL OR ended_at > $1)
       ) AS paused`,
      [at],
    );
    return row?.paused ?? false;
  }
}
