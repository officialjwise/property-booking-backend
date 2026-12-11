import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  HoldStatus,
  PaymentState,
  ReconciliationReason,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
} from '../../src/modules/bookings/application/booking-changes.use-cases';
import type { BookingRecord } from '../../src/modules/bookings/application/booking.use-cases';
import { ChannelInventoryEntry } from '../../src/modules/bookings/application/channel-inventory';
import { HoldExpiryJob } from '../../src/modules/bookings/application/hold-expiry.job';
import { ReceivePaymentEventUseCase } from '../../src/modules/bookings/application/payment.use-cases';
import { CreateHoldUseCase } from '../../src/modules/bookings/application/quote-hold.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';
import {
  STAY_START,
  availableByDate,
  bookHold,
  claimedByDate,
  confirmedStay,
  holdStay,
  localDay,
  paySandbox,
  poolWorld,
  quoteStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

interface DatabaseRefusal {
  readonly code?: string;
  readonly constraint?: string;
}

/**
 * INV-A: inventory is never double-sold. Every proof here runs real
 * transactions against the real schema at the same moment, never one after
 * another and never in memory (the phase's "do not").
 *
 * Two kinds of race. Through the use-cases, guests compete with
 * `Promise.allSettled`, each on its own pooled connection, retried as
 * production retries. Underneath, separate connections each open a
 * transaction and wait at a barrier until all are open, then write at once:
 * the database alone decides, and each of its layers (the counted decrement,
 * the allocation exclusion constraint, the bookings exclusion constraint) is
 * shown to hold by itself.
 */
describe('inventory is never double-sold (INV-A1 to INV-A7)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error as { code: string; message: string };
    }
    throw new Error('Expected the call to be refused');
  };

  /** `count` signed-in people, each a subject read now, before the clock moves. */
  const guests = async (count: number, prefix = 'racer'): Promise<UserSubject[]> => {
    // Signed up one at a time: each reads its own verification link from the outbox.
    const subjects: UserSubject[] = [];
    for (let index = 0; index < count; index += 1) {
      subjects.push(await (await person(harness, `${prefix}${index}@stay.test`)).subject());
    }
    return subjects;
  };

  /** Pairs of live allocations on one single unit whose nights overlap. Always zero. */
  const overlappingAllocations = async (unitId: string): Promise<number> => {
    const [row] = await query<Array<{ pairs: number }>>(
      `SELECT count(*)::int AS pairs FROM inventory_allocations a JOIN inventory_allocations b
          ON a.unit_id = b.unit_id AND a.id < b.id AND a.stay && b.stay
       WHERE a.unit_id = $1 AND a.status <> 'released' AND b.status <> 'released'`,
      [unitId],
    );
    return row!.pairs;
  };

  /** Pairs of confirmed or in-stay bookings on one unit whose nights overlap. Always zero. */
  const overlappingConfirmed = async (unitId: string): Promise<number> => {
    const [row] = await query<Array<{ pairs: number }>>(
      `SELECT count(*)::int AS pairs FROM bookings a JOIN bookings b
          ON a.unit_id = b.unit_id AND a.id < b.id
         AND daterange(a.arrival_date, a.departure_date, '[)')
          && daterange(b.arrival_date, b.departure_date, '[)')
       WHERE a.unit_id = $1 AND a.status IN ('confirmed', 'in_stay')
         AND b.status IN ('confirmed', 'in_stay')`,
      [unitId],
    );
    return row!.pairs;
  };

  /** RATE-020: what is left on each date is capacity less what the allocations claim. */
  const expectCountsToMatchAllocations = async (unitId: string): Promise<void> => {
    const claimed = await claimedByDate(harness, unitId);
    const days = await availableByDate(harness, unitId);
    for (const [date, day] of days) {
      const taken = claimed.get(date) ?? 0;
      expect(taken).toBeLessThanOrEqual(day.capacity);
      expect(day.available).toBe(day.capacity - taken);
    }
  };

  const settle = <T>(work: Array<() => Promise<T>>) => Promise.allSettled(work.map((run) => run()));
  const fulfilled = <T>(results: PromiseSettledResult<T>[]) =>
    results.filter((result): result is PromiseFulfilledResult<T> => result.status === 'fulfilled');
  const refusalCodes = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => (result.reason as { code?: string }).code);

  /* ----------------------------------------------- raw connections at a barrier */

  const connections = async (count: number): Promise<Client[]> => {
    const clients = Array.from(
      { length: count },
      () => new Client({ connectionString: process.env.DATABASE_URL }),
    );
    await Promise.all(clients.map((client) => client.connect()));
    return clients;
  };

  /**
   * Every client opens a transaction; only once all are open does any write.
   * Each commits if its write was accepted and rolls back if refused.
   */
  const atBarrier = async <T>(
    clients: Client[],
    write: (client: Client, index: number) => Promise<T>,
  ): Promise<PromiseSettledResult<T>[]> => {
    await Promise.all(clients.map((client) => client.query('BEGIN')));
    return Promise.allSettled(
      clients.map(async (client, index) => {
        try {
          const result = await write(client, index);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }),
    );
  };

  /**
   * As `atBarrier`, except that a transaction the deadlock detector aborts is
   * rolled back and run again, as `runWithConflictRetry` retries `40P01` in
   * production. Two writers that change different rows at the same instant
   * can each find the other's uncommitted entry when their exclusion checks
   * run, and wait on each other. PostgreSQL breaks the wait by aborting one.
   * Its retry then meets the survivor's row and is refused by the
   * constraint. Any other failure is final. Returns how many deadlocks were
   * retried, so a run can show it.
   */
  const atBarrierRetryingDeadlocks = async <T>(
    clients: Client[],
    write: (client: Client, index: number) => Promise<T>,
  ): Promise<{ results: PromiseSettledResult<T>[]; deadlocks: number }> => {
    let deadlocks = 0;
    const results = await atBarrier(clients, async (client, index) => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await write(client, index);
        } catch (error) {
          if ((error as DatabaseRefusal).code !== '40P01' || attempt === 5) throw error;
          deadlocks += 1;
          await client.query('ROLLBACK');
          await client.query('BEGIN');
        }
      }
    });
    return { results, deadlocks };
  };

  const constraintsOf = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => {
        const refusal = result.reason as DatabaseRefusal;
        return `${refusal.code}:${refusal.constraint}`;
      });

  const insertChannelAllocation = (client: Client, unitId: string, stay: string) =>
    client.query(
      `INSERT INTO inventory_allocations
         (id, unit_id, stay, exclusive, status, hold_id, booking_id, channel_reference, created_at, released_at)
       VALUES ($1, $2, $3::daterange, false, 'booked', NULL, NULL, $4, now(), NULL)`,
      [randomUUID(), unitId, stay, `raw-${randomUUID()}`],
    );

  /** Confirms a booking by a raw write, past every use-case: only the database can refuse it. */
  const confirmBooking = (client: Client, bookingId: string) =>
    client.query(
      `UPDATE bookings SET status = 'confirmed', payment_state = 'paid', paid_minor = total_minor,
              confirmed_at = now(), version = version + 1, updated_at = now()
        WHERE id = $1`,
      [bookingId],
    );

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    harness = await bootApplication(STAY_START, { guestPayments: true });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    guest = await world.guest.subject();
  });

  describe('INV-A1: concurrent holds for the last unit', () => {
    it('gives the nights to exactly one of eight guests racing for them; every other is refused UNIT_UNAVAILABLE', async () => {
      const racers = await guests(8);
      const [arrival, departure] = [localDay(harness, 30), localDay(harness, 33)];
      // Every quote first: a quote holds nothing, so all eight see the nights free (RATE-021).
      const quotes = await Promise.all(
        racers.map((racer) => quoteStay(harness, racer, world.listingId, arrival, departure)),
      );

      const results = await settle(
        racers.map(
          (racer, index) => () => use(CreateHoldUseCase).execute(racer, quotes[index]!.id),
        ),
      );

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(7).fill(ErrorCode.UNIT_UNAVAILABLE));
      const [winner] = fulfilled(results);
      expect(winner!.value.status).toBe(HoldStatus.Active);
      const [allocations] = await query<Array<{ live: number }>>(
        `SELECT count(*)::int AS live FROM inventory_allocations WHERE unit_id = $1 AND status <> 'released'`,
        [world.dwellingUnitId],
      );
      expect(allocations!.live).toBe(1);
      const [holds] = await query<Array<{ held: number }>>(
        `SELECT count(*)::int AS held FROM stay_holds WHERE unit_id = $1`,
        [world.dwellingUnitId],
      );
      // A refused hold leaves nothing behind: its row went with its transaction.
      expect(holds!.held).toBe(1);
      const days = await availableByDate(harness, world.dwellingUnitId);
      for (const date of [arrival, localDay(harness, 31), localDay(harness, 32)]) {
        expect(days.get(date)).toEqual({ available: 0, capacity: 1 });
      }
      expect(days.get(departure)).toEqual({ available: 1, capacity: 1 });
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('refuses a stay that overlaps by one night, and lets a departure and an arrival share a date', async () => {
      const [next] = await guests(2, 'neighbour');
      await holdStay(harness, guest, world.listingId, localDay(harness, 30), localDay(harness, 33));

      expect(
        (
          await failure(
            holdStay(harness, next!, world.listingId, localDay(harness, 32), localDay(harness, 34)),
          )
        ).code,
      ).toBe(ErrorCode.UNIT_UNAVAILABLE);
      // [30, 33) and [33, 35) touch at the 33rd and share no night (ADR-0002's half-open range).
      const touching = await holdStay(
        harness,
        next!,
        world.listingId,
        localDay(harness, 33),
        localDay(harness, 35),
      );
      expect(touching.status).toBe(HoldStatus.Active);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
    });

    it('holds in the database alone: twelve raw transactions released at a barrier, one allocation lands', async () => {
      const clients = await connections(12);
      try {
        const stay = `[${localDay(harness, 40)},${localDay(harness, 43)})`;
        const results = await atBarrier(clients, (client) =>
          insertChannelAllocation(client, world.dwellingUnitId, stay),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        // The counted decrement refuses first: each loser finds the night already taken.
        expect(constraintsOf(results)).toEqual(
          Array(11).fill('23P01:inventory_allocations_within_availability'),
        );
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('holds by the exclusion constraint alone, with the counts made wrong on purpose', async () => {
      // Say the single unit had fifty to sell: the counted decrement would let
      // every writer through, and only inventory_allocations_no_overlap stands.
      await query(
        `UPDATE availability_days SET capacity = 50, available_count = 50 WHERE unit_id = $1`,
        [world.dwellingUnitId],
      );
      const clients = await connections(12);
      try {
        const stay = `[${localDay(harness, 40)},${localDay(harness, 43)})`;
        const results = await atBarrier(clients, (client) =>
          insertChannelAllocation(client, world.dwellingUnitId, stay),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(constraintsOf(results)).toEqual(
          Array(11).fill('23P01:inventory_allocations_no_overlap'),
        );
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
    });
  });

  describe('INV-A2: a high-concurrency confirmation loop', () => {
    it('never confirms two overlapping stays over five rounds of six guests racing the whole path', async () => {
      const racers = await guests(6);
      const host = await world.owner.subject();
      const windows: Array<[number, number]> = [
        [50, 53],
        [52, 55],
        [54, 57],
      ];
      for (let round = 0; round < 5; round += 1) {
        const outcomes = await settle(
          racers.map((racer, index) => async () => {
            const [from, to] = windows[index % windows.length]!;
            const hold = await holdStay(
              harness,
              racer,
              world.listingId,
              localDay(harness, from),
              localDay(harness, to),
            );
            const record = await bookHold(harness, racer, hold.id);
            // Every payment is delivered twice at once, as a provider retrying would.
            const receipts = await Promise.all([
              paySandbox(harness, racer, record),
              paySandbox(harness, racer, record),
            ]);
            return { record, receipts };
          }),
        );
        const confirmed = await query<Array<{ id: string }>>(
          `SELECT id FROM bookings WHERE unit_id = $1 AND status = 'confirmed'`,
          [world.dwellingUnitId],
        );
        // [50, 53) and [54, 57) can both be had; [52, 55) overlaps each.
        expect(confirmed.length).toBeGreaterThanOrEqual(1);
        expect(confirmed.length).toBeLessThanOrEqual(2);
        expect(await overlappingConfirmed(world.dwellingUnitId)).toBe(0);
        expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
        for (const outcome of fulfilled(outcomes)) {
          // One delivery confirmed; its twin was the same event and changed nothing.
          const kinds = outcome.value.receipts.map((receipt) => receipt.duplicate).sort();
          expect(kinds).toEqual([false, true]);
          expect(outcome.value.receipts.find((receipt) => !receipt.duplicate)!.outcome).toBe(
            'confirmed',
          );
        }
        expect(fulfilled(outcomes)).toHaveLength(confirmed.length);
        expect(refusalCodes(outcomes).every((code) => code === ErrorCode.UNIT_UNAVAILABLE)).toBe(
          true,
        );
        await expectCountsToMatchAllocations(world.dwellingUnitId);
        // The host cancels everything, so the next round races for the same nights again.
        for (const { id } of confirmed) {
          const [row] = await query<Array<{ version: number }>>(
            `SELECT version FROM bookings WHERE id = $1`,
            [id],
          );
          await use(CancelBookingUseCase).execute(host, id, {
            expectedVersion: row!.version,
            reason: 'The host closed these nights.',
          });
        }
        expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      }
      const [row] = await query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total FROM bookings WHERE unit_id = $1 AND confirmed_at IS NOT NULL`,
        [world.dwellingUnitId],
      );
      expect(row!.total).toBeGreaterThanOrEqual(5);
    });

    it('refuses the second of two overlapping confirmations racing at a barrier, by bookings_no_overlap_excl alone', async () => {
      const [other] = await guests(1, 'second');
      const firstHold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 60),
        localDay(harness, 63),
      );
      const first = await bookHold(harness, guest, firstHold.id);
      // Take the allocation layer away from the first booking so a second can
      // be made for the same nights: only the bookings constraint is left.
      await query(
        `UPDATE inventory_allocations SET status = 'released', released_at = now() WHERE hold_id = $1`,
        [firstHold.id],
      );
      const secondHold = await holdStay(
        harness,
        other!,
        world.listingId,
        localDay(harness, 61),
        localDay(harness, 64),
      );
      const second = await bookHold(harness, other!, secondHold.id);

      // Each confirmation changes a different row, so no row lock orders them:
      // both exclusion checks can run at once and wait on each other. The
      // deadlock that follows is retried, as production retries it, and the
      // retry is refused by the constraint. Either way only one is confirmed.
      const clients = await connections(2);
      try {
        const { results } = await atBarrierRetryingDeadlocks(clients, (client, index) =>
          client.query(
            `UPDATE bookings SET status = 'confirmed', payment_state = 'paid', paid_minor = total_minor,
                    confirmed_at = now(), version = version + 1, updated_at = now()
              WHERE id = $1`,
            [[first, second][index]!.booking.id],
          ),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(constraintsOf(results)).toEqual(['23P01:bookings_no_overlap_excl']);
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
      expect(await overlappingConfirmed(world.dwellingUnitId)).toBe(0);
    });
  });

  /**
   * The barrier races above make an overlap of the two transactions all but
   * certain. These make it certain, and show what it means. The first writer
   * takes the nights and does not commit. The second then makes the check an
   * application would make before writing, and it finds the nights free,
   * because the first writer's change is not yet visible to anyone. An
   * application check would let it through. The second writes anyway; the
   * test sees it blocked on the first, in pg_stat_activity, before the first
   * decides. If the first commits, the database refuses the second. If the
   * first rolls back, the second succeeds. So the answer is decided at the
   * first writer's commit, which no check made beforehand can know: only a
   * constraint, evaluated against uncommitted work, can give it.
   */
  describe('INV-A1, INV-A2: the interleaving an application check loses', () => {
    const backendOf = async (client: Client): Promise<number> => {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      return rows[0]!.pid;
    };

    /** Waits until `pid` is waiting on a lock, which here can only be the first writer's. */
    const blockedOnLock = async (pid: number): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [row] = await query<Array<{ wait: string | null }>>(
          `SELECT wait_event_type AS wait FROM pg_stat_activity WHERE pid = $1`,
          [pid],
        );
        if (row?.wait === 'Lock') return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`backend ${pid} never waited on the first writer`);
    };

    /** What an application would ask before writing: does any live allocation overlap? */
    const appCheckSeesOverlap = async (client: Client, unitId: string, stay: string) => {
      const { rows } = await client.query<{ taken: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM inventory_allocations
            WHERE unit_id = $1 AND status <> 'released' AND stay && $2::daterange
         ) AS taken`,
        [unitId, stay],
      );
      return rows[0]!.taken;
    };

    const refusalOf = async (work: Promise<unknown>): Promise<DatabaseRefusal | null> => {
      try {
        await work;
        return null;
      } catch (error) {
        return error as DatabaseRefusal;
      }
    };

    /**
     * Runs the interleaving for two allocations of one stay. Returns the
     * second writer's refusal, or null if it was accepted.
     */
    const interleaveAllocations = async (
      firstWriterEnds: 'COMMIT' | 'ROLLBACK',
    ): Promise<DatabaseRefusal | null> => {
      const stay = `[${localDay(harness, 40)},${localDay(harness, 43)})`;
      const [first, second] = await connections(2);
      try {
        await first!.query('BEGIN');
        await insertChannelAllocation(first!, world.dwellingUnitId, stay);

        await second!.query('BEGIN');
        // Asked before the write: a client runs one query at a time, and the write will wait.
        const secondPid = await backendOf(second!);
        // The check passes: the first writer's allocation is not visible.
        expect(await appCheckSeesOverlap(second!, world.dwellingUnitId, stay)).toBe(false);
        const { rows } = await second!.query<{ available: number }>(
          `SELECT min(available_count)::int AS available FROM availability_days
            WHERE unit_id = $1 AND date >= lower($2::daterange) AND date < upper($2::daterange)`,
          [world.dwellingUnitId, stay],
        );
        expect(rows[0]!.available).toBe(1);

        const write = refusalOf(insertChannelAllocation(second!, world.dwellingUnitId, stay));
        await blockedOnLock(secondPid);
        await first!.query(firstWriterEnds);
        const refusal = await write;
        await second!.query(refusal ? 'ROLLBACK' : 'COMMIT');
        return refusal;
      } finally {
        await Promise.all([first!.end(), second!.end()]);
      }
    };

    it('by the counted decrement: the second writer, checked and found clear, is refused at the first one’s commit', async () => {
      const refusal = await interleaveAllocations('COMMIT');

      expect(refusal).toMatchObject({
        code: '23P01',
        constraint: 'inventory_allocations_within_availability',
      });
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('by the counted decrement: the same second writer is accepted when the first rolls back', async () => {
      const refusal = await interleaveAllocations('ROLLBACK');

      expect(refusal).toBeNull();
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      expect((await claimedByDate(harness, world.dwellingUnitId)).get(localDay(harness, 40))).toBe(
        1,
      );
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('by inventory_allocations_no_overlap alone, with the counts made wrong on purpose', async () => {
      // Fifty to sell on a single unit: the decrement lets both through, so the
      // exclusion constraint is all that stands between them.
      await query(
        `UPDATE availability_days SET capacity = 50, available_count = 50 WHERE unit_id = $1`,
        [world.dwellingUnitId],
      );
      const stay = `[${localDay(harness, 40)},${localDay(harness, 43)})`;
      const [first, second] = await connections(2);
      try {
        await first!.query('BEGIN');
        await insertChannelAllocation(first!, world.dwellingUnitId, stay);
        await second!.query('BEGIN');
        // Asked before the write: a client runs one query at a time, and the write will wait.
        const secondPid = await backendOf(second!);
        expect(await appCheckSeesOverlap(second!, world.dwellingUnitId, stay)).toBe(false);

        const write = refusalOf(insertChannelAllocation(second!, world.dwellingUnitId, stay));
        await blockedOnLock(secondPid);
        await first!.query('COMMIT');

        expect(await write).toMatchObject({
          code: '23P01',
          constraint: 'inventory_allocations_no_overlap',
        });
        await second!.query('ROLLBACK');
      } finally {
        await Promise.all([first!.end(), second!.end()]);
      }
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
    });

    /**
     * Two bookings waiting for payment on overlapping nights, with the
     * allocation layer taken away from both so that only the bookings
     * constraint is left. Then the interleaving, on their confirmations.
     */
    const interleaveConfirmations = async (
      firstWriterEnds: 'COMMIT' | 'ROLLBACK',
    ): Promise<{ refusal: DatabaseRefusal | null; firstId: string }> => {
      const [other] = await guests(1, 'second');
      const ids: string[] = [];
      for (const [who, from, to] of [
        [guest, 60, 63],
        [other!, 61, 64],
      ] as const) {
        const hold = await holdStay(
          harness,
          who,
          world.listingId,
          localDay(harness, from),
          localDay(harness, to),
        );
        ids.push((await bookHold(harness, who, hold.id)).booking.id);
        await query(
          `UPDATE inventory_allocations SET status = 'released', released_at = now() WHERE hold_id = $1`,
          [hold.id],
        );
      }
      const [first, second] = await connections(2);
      try {
        await first!.query('BEGIN');
        await confirmBooking(first!, ids[0]!);
        await second!.query('BEGIN');
        // Asked before the write: a client runs one query at a time, and the write will wait.
        const secondPid = await backendOf(second!);
        // The check passes: the first confirmation is not visible.
        const { rows } = await second!.query<{ taken: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM bookings
              WHERE unit_id = $1 AND status IN ('confirmed', 'in_stay')
                AND daterange(arrival_date, departure_date, '[)') && daterange($2::date, $3::date, '[)')
           ) AS taken`,
          [world.dwellingUnitId, localDay(harness, 61), localDay(harness, 64)],
        );
        expect(rows[0]!.taken).toBe(false);

        const write = refusalOf(confirmBooking(second!, ids[1]!));
        await blockedOnLock(secondPid);
        await first!.query(firstWriterEnds);
        const refusal = await write;
        await second!.query(refusal ? 'ROLLBACK' : 'COMMIT');
        return { refusal, firstId: ids[0]! };
      } finally {
        await Promise.all([first!.end(), second!.end()]);
      }
    };

    it('by bookings_no_overlap_excl alone: a confirmation checked and found clear is refused at the other’s commit', async () => {
      const { refusal } = await interleaveConfirmations('COMMIT');

      expect(refusal).toMatchObject({ code: '23P01', constraint: 'bookings_no_overlap_excl' });
      expect(await overlappingConfirmed(world.dwellingUnitId)).toBe(0);
    });

    it('by bookings_no_overlap_excl alone: the same confirmation is accepted when the other rolls back, and the other can then never be confirmed', async () => {
      const { refusal, firstId } = await interleaveConfirmations('ROLLBACK');

      expect(refusal).toBeNull();
      const [client] = await connections(1);
      try {
        expect(await refusalOf(confirmBooking(client!, firstId))).toMatchObject({
          code: '23P01',
          constraint: 'bookings_no_overlap_excl',
        });
      } finally {
        await client!.end();
      }
      expect(await overlappingConfirmed(world.dwellingUnitId)).toBe(0);
    });
  });

  describe('INV-A3: a pool of capacity n', () => {
    it('allocates exactly n of twelve guests racing for the same nights, and never more than n on any date', async () => {
      const pool = await poolWorld(harness, world, 3);
      const racers = await guests(12);
      const [arrival, departure] = [localDay(harness, 20), localDay(harness, 24)];
      const quotes = await Promise.all(
        racers.map((racer) => quoteStay(harness, racer, pool.listingId, arrival, departure)),
      );

      const results = await settle(
        racers.map(
          (racer, index) => () => use(CreateHoldUseCase).execute(racer, quotes[index]!.id),
        ),
      );

      expect(fulfilled(results)).toHaveLength(3);
      expect(refusalCodes(results)).toEqual(Array(9).fill(ErrorCode.UNIT_UNAVAILABLE));
      const days = await availableByDate(harness, pool.unitId);
      for (let day = 20; day < 24; day += 1) {
        expect(days.get(localDay(harness, day))).toEqual({ available: 0, capacity: 3 });
      }
      await expectCountsToMatchAllocations(pool.unitId);
    });

    it('stays within n on every date under staggered, overlapping load, through confirmation and cancellation', async () => {
      const pool = await poolWorld(harness, world, 3);
      const racers = await guests(12);
      const results = await settle(
        racers.map((racer, index) => async () => {
          // Twelve stays of two to four nights scattered over a week.
          const from = 30 + (index % 5);
          const hold = await holdStay(
            harness,
            racer,
            pool.listingId,
            localDay(harness, from),
            localDay(harness, from + 2 + (index % 3)),
          );
          const record = await bookHold(harness, racer, hold.id);
          await paySandbox(harness, racer, record);
          return record;
        }),
      );
      expect(fulfilled(results).length).toBeGreaterThanOrEqual(3);
      expect(refusalCodes(results).every((code) => code === ErrorCode.UNIT_UNAVAILABLE)).toBe(true);
      const claimed = await claimedByDate(harness, pool.unitId);
      expect(Math.max(...claimed.values())).toBeLessThanOrEqual(3);
      await expectCountsToMatchAllocations(pool.unitId);
      const [row] = await query<Array<{ confirmed: number }>>(
        `SELECT count(*)::int AS confirmed FROM bookings WHERE unit_id = $1 AND status = 'confirmed'`,
        [pool.unitId],
      );
      expect(row!.confirmed).toBe(fulfilled(results).length);
    });

    it('holds the count at the database: thirty raw transactions at a barrier, exactly n land', async () => {
      const pool = await poolWorld(harness, world, 3);
      const clients = await connections(30);
      try {
        const stay = `[${localDay(harness, 70)},${localDay(harness, 72)})`;
        const results = await atBarrier(clients, (client) =>
          insertChannelAllocation(client, pool.unitId, stay),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
        expect(constraintsOf(results)).toEqual(
          Array(27).fill('23P01:inventory_allocations_within_availability'),
        );
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
      const claimed = await claimedByDate(harness, pool.unitId);
      expect(claimed.get(localDay(harness, 70))).toBe(3);
      await expectCountsToMatchAllocations(pool.unitId);
    });

    it('refuses any write that would take a date below zero or above capacity (RATE-017)', async () => {
      const pool = await poolWorld(harness, world, 3);
      const date = localDay(harness, 20);
      for (const count of [-1, 4]) {
        const refusal = await failure(
          query(
            `UPDATE availability_days SET available_count = $3 WHERE unit_id = $1 AND date = $2`,
            [pool.unitId, date, count],
          ),
        );
        expect(refusal).toMatchObject({
          driverError: { constraint: 'availability_days_count_within_capacity' },
        });
      }
    });
  });

  describe('INV-A4: an expired hold releases its allocation, and a late payment does not revive it', () => {
    it('releases at expiry by the reaper; the payment that arrives after lands in reconciliation', async () => {
      const hold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      const record = await bookHold(harness, guest, hold.id);
      harness.clock.advanceSeconds(15 * 60 + 1);

      const run = await use(HoldExpiryJob).run();

      expect(run).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 1 });
      await expectReleased(hold.id, record);
      const receipt = await paySandbox(harness, guest, record);
      expect(receipt).toEqual({
        eventId: expect.any(String),
        outcome: 'reconciliation',
        duplicate: false,
      });
      await expectNotRevived(hold.id, record);
    });

    it('refuses the late payment even when nothing has ended the hold yet: the payment ends it itself', async () => {
      const hold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      const record = await bookHold(harness, guest, hold.id);
      harness.clock.advanceSeconds(15 * 60 + 1);

      const receipt = await paySandbox(harness, guest, record);

      expect(receipt.outcome).toBe('reconciliation');
      await expectNotRevived(hold.id, record);
    });

    async function expectReleased(holdId: string, record: BookingRecord): Promise<void> {
      const [hold] = await query<Array<{ status: string }>>(
        `SELECT status FROM stay_holds WHERE id = $1`,
        [holdId],
      );
      expect(hold!.status).toBe(HoldStatus.Expired);
      const [allocation] = await query<Array<{ status: string }>>(
        `SELECT status FROM inventory_allocations WHERE hold_id = $1`,
        [holdId],
      );
      expect(allocation!.status).toBe('released');
      const [booking] = await query<
        Array<{ status: string; cancelled_by: string; payment_state: string }>
      >(`SELECT status, cancelled_by, payment_state FROM bookings WHERE id = $1`, [
        record.booking.id,
      ]);
      expect(booking).toEqual({
        status: BookingStatus.CancelledByPlatform,
        cancelled_by: 'system',
        payment_state: PaymentState.NotTaken,
      });
      await expectCountsToMatchAllocations(world.dwellingUnitId);
      expect(
        (await availableByDate(harness, world.dwellingUnitId)).get(localDay(harness, 20)),
      ).toEqual({
        available: 1,
        capacity: 1,
      });
    }

    async function expectNotRevived(holdId: string, record: BookingRecord): Promise<void> {
      await expectReleased(holdId, record);
      const [confirmed] = await query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM bookings WHERE status = 'confirmed' OR confirmed_at IS NOT NULL`,
      );
      expect(confirmed!.count).toBe(0);
      const items = await query<
        Array<{ reason: string; amount_minor: string; currency: string; booking_id: string }>
      >(`SELECT reason, amount_minor, currency, booking_id FROM reconciliation_items`);
      expect(items).toEqual([
        {
          reason: ReconciliationReason.PaymentAfterHoldEnded,
          amount_minor: record.booking.totalMinor,
          currency: 'GHS',
          booking_id: record.booking.id,
        },
      ]);
      const events = await query<Array<{ type: string }>>(
        `SELECT type FROM booking_events WHERE booking_id = $1 ORDER BY booking_version`,
        [record.booking.id],
      );
      expect(events.map((event) => event.type)).toEqual(['created', 'cancelled']);
    }
  });

  describe('INV-A5: a reaper outage cannot let an expired hold block inventory', () => {
    it('gives a lapsed hold’s nights to the next guest who asks, with no reaper ever running', async () => {
      const [next] = await guests(1, 'next');
      const stale = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      const waiting = await bookHold(harness, guest, stale.id);
      harness.clock.advanceSeconds(15 * 60 + 1);

      // The same nights, asked for again: quoted, held and booked.
      const fresh = await holdStay(
        harness,
        next!,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      const booked = await bookHold(harness, next!, fresh.id);
      expect(fresh.status).toBe(HoldStatus.Active);
      expect(booked.booking.status).toBe(BookingStatus.PendingPayment);

      const [jobRuns] = await query<Array<{ runs: number }>>(
        `SELECT count(*)::int AS runs FROM job_runs WHERE job = 'stay-hold-expiry'`,
      );
      expect(jobRuns!.runs).toBe(0);
      const [ended] = await query<Array<{ status: string }>>(
        `SELECT status FROM stay_holds WHERE id = $1`,
        [stale.id],
      );
      expect(ended!.status).toBe(HoldStatus.Expired);
      const [cancelled] = await query<Array<{ status: string }>>(
        `SELECT status FROM bookings WHERE id = $1`,
        [waiting.booking.id],
      );
      expect(cancelled!.status).toBe(BookingStatus.CancelledByPlatform);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('lets a lapsed hold’s nights go to whichever of several racing guests wins, and to one only', async () => {
      const racers = await guests(6);
      await holdStay(harness, guest, world.listingId, localDay(harness, 20), localDay(harness, 23));
      harness.clock.advanceSeconds(15 * 60 + 1);

      const results = await settle(
        racers.map(
          (racer) => () =>
            holdStay(harness, racer, world.listingId, localDay(harness, 21), localDay(harness, 22)),
        ),
      );

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  describe('INV-A6: an amendment takes the new nights before giving back the old', () => {
    it('moves a confirmed stay by a night, the shared nights never given up', async () => {
      const record = await confirmedStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );

      const amended = await use(AmendBookingUseCase).execute(guest, record.booking.id, {
        expectedVersion: 2,
        arrival: localDay(harness, 21) as never,
        departure: localDay(harness, 24) as never,
      });

      expect(amended.booking).toMatchObject({
        arrivalDate: localDay(harness, 21),
        departureDate: localDay(harness, 24),
        version: 3,
        status: BookingStatus.Confirmed,
      });
      const [allocation] = await query<Array<{ stay: string; status: string; booking_id: string }>>(
        `SELECT stay::text AS stay, status, booking_id FROM inventory_allocations WHERE booking_id = $1`,
        [record.booking.id],
      );
      expect(allocation).toEqual({
        stay: `[${localDay(harness, 21)},${localDay(harness, 24)})`,
        status: 'booked',
        booking_id: record.booking.id,
      });
      const days = await availableByDate(harness, world.dwellingUnitId);
      expect(days.get(localDay(harness, 20))!.available).toBe(1);
      for (const day of [21, 22, 23]) {
        expect(days.get(localDay(harness, day))!.available).toBe(0);
      }
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('fails with no side effect when one new night is gone', async () => {
      const [other] = await guests(1, 'other');
      const record = await confirmedStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      await confirmedStay(
        harness,
        other!,
        world.listingId,
        localDay(harness, 24),
        localDay(harness, 26),
      );
      const snapshot = async () => ({
        booking: await query(
          `SELECT arrival_date::text, departure_date::text, version, total_minor, refunded_minor, price_snapshot
             FROM bookings WHERE id = $1`,
          [record.booking.id],
        ),
        allocations: await query(
          `SELECT id, stay::text, status FROM inventory_allocations WHERE unit_id = $1 ORDER BY id`,
          [world.dwellingUnitId],
        ),
        days: [...(await availableByDate(harness, world.dwellingUnitId)).entries()],
        events: await query(`SELECT id FROM booking_events WHERE booking_id = $1 ORDER BY id`, [
          record.booking.id,
        ]),
        refunds: await query(`SELECT id FROM refunds`),
      });
      const before = await snapshot();

      const refusal = await failure(
        use(AmendBookingUseCase).execute(guest, record.booking.id, {
          expectedVersion: 2,
          arrival: localDay(harness, 22) as never,
          departure: localDay(harness, 25) as never,
        }),
      );

      expect(refusal.code).toBe(ErrorCode.UNIT_UNAVAILABLE);
      expect(await snapshot()).toEqual(before);
    });

    it('keeps every night consistent while an amendment races holds for the night it gives up and the night it wants', async () => {
      const [early, late] = await guests(2, 'racer');
      const record = await confirmedStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );

      const results = await settle<unknown>([
        () =>
          use(AmendBookingUseCase).execute(guest, record.booking.id, {
            expectedVersion: 2,
            arrival: localDay(harness, 21) as never,
            departure: localDay(harness, 24) as never,
          }),
        () =>
          holdStay(harness, early!, world.listingId, localDay(harness, 20), localDay(harness, 21)),
        () =>
          holdStay(harness, late!, world.listingId, localDay(harness, 23), localDay(harness, 24)),
      ]);

      const [amendment, , wanted] = results;
      // The amendment and the hold for the 23rd want the same night: exactly one has it.
      expect([amendment!.status, wanted!.status].sort()).toEqual(['fulfilled', 'rejected']);
      const [booking] = await query<Array<{ arrival: string; departure: string }>>(
        `SELECT arrival_date::text AS arrival, departure_date::text AS departure FROM bookings WHERE id = $1`,
        [record.booking.id],
      );
      const [allocation] = await query<Array<{ stay: string }>>(
        `SELECT stay::text AS stay FROM inventory_allocations WHERE booking_id = $1 AND status = 'booked'`,
        [record.booking.id],
      );
      // The booking and its allocation always agree: never moved in one and not the other.
      expect(allocation!.stay).toBe(`[${booking!.arrival},${booking!.departure})`);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  describe('INV-A7: a channel’s booking passes through the same serialization', () => {
    it('lets a channel and direct guests race for the last nights, and gives them to exactly one', async () => {
      const racers = await guests(5);
      const [arrival, departure] = [localDay(harness, 30), localDay(harness, 32)];
      const quotes = await Promise.all(
        racers.map((racer) => quoteStay(harness, racer, world.listingId, arrival, departure)),
      );

      const results = await settle<unknown>([
        ...racers.map(
          (racer, index) => () => use(CreateHoldUseCase).execute(racer, quotes[index]!.id),
        ),
        () =>
          use(ChannelInventoryEntry).allocate({
            unitId: world.dwellingUnitId,
            arrival,
            departure,
            channelReference: 'CHANNEL-0001',
          }),
      ]);

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('takes nothing more for the same channel reference delivered again, and blocks the nights to guests', async () => {
      const entry = use(ChannelInventoryEntry);
      const stay = {
        unitId: world.dwellingUnitId,
        arrival: localDay(harness, 30),
        departure: localDay(harness, 32),
        channelReference: 'CHANNEL-0002',
      };
      const first = await entry.allocate(stay);
      const again = await entry.allocate(stay);

      expect(again).toEqual({ allocationId: first.allocationId, duplicate: true });
      expect((await claimedByDate(harness, world.dwellingUnitId)).get(stay.arrival)).toBe(1);
      expect(
        (await failure(quoteStay(harness, guest, world.listingId, stay.arrival, stay.departure)))
          .code,
      ).toBe(ErrorCode.UNIT_UNAVAILABLE);
      expect(
        (await failure(entry.allocate({ ...stay, departure: localDay(harness, 33) }))).code,
      ).toBe(ErrorCode.CONFLICT);

      expect(await entry.release(stay.channelReference)).toBe(true);
      expect(await entry.release(stay.channelReference)).toBe(false);
      const hold = await holdStay(harness, guest, world.listingId, stay.arrival, stay.departure);
      expect(hold.status).toBe(HoldStatus.Active);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  describe('INV-B1 and INV-B5: money the server did not compute, and money too late', () => {
    it('INV-B1: refuses a booking whose client-supplied total differs from the server’s, and records the attempt', async () => {
      const hold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );

      const refusal = await failure(
        bookHold(harness, guest, hold.id, { amountMinor: 1_00, currency: asCurrencyCode('GHS') }),
      );

      expect(refusal.code).toBe(ErrorCode.PRICE_MISMATCH);
      const [bookings] = await query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM bookings`,
      );
      expect(bookings!.count).toBe(0);
      const audits = await query<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_events WHERE action = 'stay.price_rejected' AND target_id = $1`,
        [hold.id],
      );
      expect(audits).toEqual([
        {
          metadata: {
            acknowledgedMinor: 100,
            acknowledgedCurrency: 'GHS',
            totalMinor: 145_000,
            currency: 'GHS',
          },
        },
      ]);
      // The hold still holds: the guest may book at the server's total.
      const booked = await bookHold(harness, guest, hold.id, {
        amountMinor: 145_000,
        currency: asCurrencyCode('GHS'),
      });
      expect(booked.booking.totalMinor).toBe('145000');
    });

    it('INV-B5: a verified payment for a hold that has expired makes no booking and is reconciled', async () => {
      const hold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 23),
      );
      const record = await bookHold(harness, guest, hold.id);
      harness.clock.advanceSeconds(15 * 60 + 1);
      await use(HoldExpiryJob).run();

      const receipt = await use(ReceivePaymentEventUseCase).process({
        provider: 'sandbox',
        id: 'sbx_evt_late_0001',
        type: 'payment.succeeded',
        providerReference: record.intent!.providerReference,
        amountMinor: 145_000,
        currency: 'GHS',
        occurredAt: harness.clock.now(),
      });

      expect(receipt.outcome).toBe('reconciliation');
      const [booking] = await query<
        Array<{ status: string; paid_minor: string; confirmed_at: Date | null }>
      >(`SELECT status, paid_minor, confirmed_at FROM bookings WHERE id = $1`, [record.booking.id]);
      expect(booking).toEqual({
        status: BookingStatus.CancelledByPlatform,
        paid_minor: '0',
        confirmed_at: null,
      });
      const [event] = await query<Array<{ outcome: string; booking_id: string }>>(
        `SELECT outcome, booking_id FROM payment_events WHERE provider_event_id = 'sbx_evt_late_0001'`,
      );
      expect(event).toEqual({ outcome: 'reconciliation', booking_id: record.booking.id });
      const [item] = await query<Array<{ reason: string; payment_event_id: string | null }>>(
        `SELECT reason, payment_event_id FROM reconciliation_items`,
      );
      expect(item!.reason).toBe(ReconciliationReason.PaymentAfterHoldEnded);
      expect(item!.payment_event_id).toBe(receipt.eventId);
      // Nothing was held or allocated of the money either.
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      const [holds] = await query<Array<{ active: number }>>(
        `SELECT count(*)::int AS active FROM stay_holds WHERE status = 'active'`,
      );
      expect(holds!.active).toBe(0);
    });
  });
});
