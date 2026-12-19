import { Client } from 'pg';
import type { ApplicationHarness } from './identity-harness';

/** A statement with its parameters. */
export type Statement = readonly [text: string, values: readonly unknown[]];

/**
 * Waits, inside the server, until a backend waits on this one's locks.
 * `pg_stat_activity` is read once per transaction unless cleared.
 */
const WAIT_FOR_A_WAITER = `DO $$
  DECLARE
    deadline constant timestamptz := clock_timestamp() + interval '20 seconds';
  BEGIN
    LOOP
      PERFORM pg_stat_clear_snapshot();
      EXIT WHEN EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY (pg_blocking_pids(pid))
      );
      IF clock_timestamp() > deadline THEN
        RAISE EXCEPTION 'nothing waited on the rival';
      END IF;
      PERFORM pg_sleep(0.002);
    END LOOP;
  END
$$`;

/**
 * The rival's own `deadlock_timeout`. Far longer than the attempt's (the
 * default second), so the rival's check never runs before the attempt's.
 */
const RIVAL_DEADLOCK_TIMEOUT = '20s';

/** The statement with its parameters written in as literals, to send with others in one query. */
export function inline(client: Client, [text, values]: Statement): string {
  return text.replace(/\$(\d+)/g, (_, index: string) =>
    client.escapeLiteral(String(values[Number(index) - 1])),
  );
}

/**
 * Makes `work` lose each of its `attempts` to a real deadlock (`40P01`),
 * and resolves to what it was refused with. For a path whose retry loop
 * runs out, to assert the code it then refuses with.
 *
 * A rival connection, in one transaction:
 *
 *  1. holds a lock the path needs late (`hold`), so each attempt takes its
 *     early locks and then waits on the rival;
 *  2. as soon as the attempt waits, asks inside a savepoint for a lock the
 *     attempt holds (`close`). Each now waits on the other;
 *  3. once the engine has aborted the attempt and granted it, rolls back to
 *     the savepoint, giving that lock up for the next attempt.
 *
 * **Which of the two the engine aborts.** Each backend checks for a
 * deadlock once, `deadlock_timeout` after it starts to wait, and the first
 * to check is aborted. Left at the default on both sides, the two checks
 * fire within milliseconds of each other and either can lose. So:
 *
 *  - the rival's `deadlock_timeout` is 20 s, and the attempt keeps the
 *    default second, so the attempt always checks first;
 *  - the rival watches for the attempt's wait and closes the cycle in one
 *    round trip inside the server, so the cycle exists by the time the
 *    attempt checks, with no client latency or pause between.
 *
 * Setting `deadlock_timeout` needs a superuser, which the test role is,
 * locally and in CI.
 *
 * **Never a pass that proves nothing.** If the rival were aborted instead,
 * its statement would throw and fail the test; that was shown by giving it
 * a 10 ms timeout (`lost-race-refusals.md`). The same holds for a round in
 * which the attempt never waits, which times out, and for an attempt left
 * after the budget, which is caught waiting again.
 */
export async function loseEveryAttempt(
  harness: ApplicationHarness,
  race: {
    readonly attempts: number;
    /** Takes, inside the rival's transaction, the lock each attempt will wait for. */
    readonly hold: (rival: Client) => Promise<unknown>;
    /** A statement asking for a lock the attempt holds by the time it waits, for each round. */
    readonly close: Statement | ((round: number) => Statement);
    readonly work: () => Promise<unknown>;
  },
): Promise<unknown> {
  const rival = new Client({ connectionString: process.env.DATABASE_URL });
  await rival.connect();
  const { rows } = await rival.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  const rivalPid = rows[0]!.pid;
  await rival.query(`SET deadlock_timeout = '${RIVAL_DEADLOCK_TIMEOUT}'`);
  const closeFor = (round: number): Statement =>
    typeof race.close === 'function' ? race.close(round) : race.close;
  /** Whether a backend waits on the rival, asked until it does or the work settles. */
  const waitingOnRival = async (done: () => boolean): Promise<boolean> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (done()) return false;
      const [row] = await harness.dataSource.query<unknown[]>(
        `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) LIMIT 1`,
        [rivalPid],
      );
      if (row) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('nothing waited on the rival');
  };

  let outcome: Promise<unknown> = Promise.resolve(null);
  try {
    await rival.query('BEGIN');
    await race.hold(rival);

    let settled = false;
    outcome = race
      .work()
      .then(
        () => null,
        (error: unknown) => error,
      )
      .finally(() => {
        settled = true;
      });

    for (let round = 1; round <= race.attempts; round += 1) {
      // Returns once the engine has aborted the attempt and granted the rival.
      await rival.query(
        `${WAIT_FOR_A_WAITER}; SAVEPOINT closing; ${inline(rival, closeFor(round))}`,
      );
      await rival.query('ROLLBACK TO SAVEPOINT closing');
      if (round < race.attempts) {
        expect(settled, `the work settled after attempt ${round}`).toBe(false);
      }
    }

    // No attempt is left: the path does not wait again, and is refused.
    expect(await waitingOnRival(() => settled)).toBe(false);
    return await outcome;
  } finally {
    await rival.query('ROLLBACK');
    await rival.end();
    // On a failure part way, the work is let go and finishes here, never in
    // the next test. It never rejects: its refusal is its value.
    await outcome;
  }
}
