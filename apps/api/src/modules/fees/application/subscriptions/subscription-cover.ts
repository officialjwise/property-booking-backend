import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DUNNING_SCHEDULE, type DunningStep } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { startOfUtcDate, type UtcDate } from '../../domain/subscription-rules';

/**
 * Where a subscription's cover stands at an instant, as
 * `pmtp_subscription_cover` decides it. The entitlement function reads the
 * same rule, so a request, the billing job and the database never disagree.
 *
 * A period covers its dates up to an upgrade's ending or a chargeback,
 * whichever came first. Neither edits it.
 */
export interface SubscriptionCover {
  /**
   * The first day no period still covers, or the latest upgrade's day if
   * later; the day the subscription began while neither exists.
   */
  readonly coveredUntil: UtcDate;
  /**
   * The days of the dunning sequence after the cover: 14 after a cover that
   * ran out; none after a cancelled one, or one a chargeback cut short.
   */
  readonly graceDays: number;
  /**
   * When the entitlements end unless the next month is paid, counting no
   * time while fee collection is off; while it is off, as if it resumed now.
   */
  readonly endsAt: Date;
  /** The kind of the period that covers the instant, if one does. */
  readonly coveredBy: 'paid' | 'trial' | null;
}

export async function coverOf(
  manager: EntityManager,
  subscriptionId: string,
  at: Date,
): Promise<SubscriptionCover> {
  const [row] = await manager.query<
    Array<{
      covered_until: string;
      grace_days: number;
      ends_at: Date;
      now_kind: 'paid' | 'trial' | null;
    }>
  >(
    `SELECT to_char(covered_until, 'YYYY-MM-DD') AS covered_until, grace_days, ends_at, now_kind
       FROM pmtp_subscription_cover($1, $2)`,
    [subscriptionId, at],
  );
  if (!row) {
    throw new Error('A subscription that does not exist has no cover.');
  }
  return {
    coveredUntil: row.covered_until,
    graceDays: row.grace_days,
    endsAt: row.ends_at,
    coveredBy: row.now_kind,
  };
}

/**
 * Where the next month starts: the first day no paid month or trial still
 * covers, or the day of the latest upgrade if later, because an upgrade's
 * fresh month starts on its own day. Null before anything was granted, and
 * while nothing a period granted still covers a date and no upgrade was made.
 */
export async function coveredUntil(
  manager: EntityManager,
  subscriptionId: string,
): Promise<UtcDate | null> {
  const [row] = await manager.query<Array<{ until: string | null }>>(
    `SELECT to_char(pmtp_subscription_cover_end($1), 'YYYY-MM-DD') AS until`,
    [subscriptionId],
  );
  return row?.until ?? null;
}

/**
 * ADS-024, FEE-017: the instant a dunning clock started at the beginning of
 * `from` has run `days` days, counting no time while fee collection was off.
 * While it is off, the answer assumes it resumes at `at`.
 */
export async function dunningClockReaches(
  manager: EntityManager,
  from: UtcDate,
  days: number,
  at: Date,
): Promise<Date> {
  const [row] = await manager.query<Array<{ reaches: Date }>>(
    `SELECT pmtp_dunning_clock_reaches($1, $2, $3) AS reaches`,
    [startOfUtcDate(from), days, at],
  );
  return row!.reaches;
}

/** Each step of the dunning sequence of a month unpaid from `from`, with the instant it falls due. */
export async function dunningStepsOf(
  manager: EntityManager,
  from: UtcDate,
  at: Date,
): Promise<Array<{ readonly step: DunningStep; readonly dueAt: Date }>> {
  const schedule = Object.entries(DUNNING_SCHEDULE) as Array<[DunningStep, number]>;
  const rows = await manager.query<Array<{ step: DunningStep; due_at: Date }>>(
    `SELECT s.step, pmtp_dunning_clock_reaches($1, s.days, $2) AS due_at
       FROM unnest($3::text[], $4::int[]) AS s(step, days)
      ORDER BY s.days`,
    [startOfUtcDate(from), at, schedule.map(([step]) => step), schedule.map(([, day]) => day)],
  );
  return rows.map((row) => ({ step: row.step, dueAt: row.due_at }));
}

/**
 * When `FEATURE_PAYMENTS` was off, as the subscription billing job saw it
 * (ADS-024, FEE-017). Collection being unavailable is not a customer failing
 * to pay, so the dunning clock does not run while a pause is open.
 *
 * Only the job records a pause, at the start of each run, so a switch is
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
