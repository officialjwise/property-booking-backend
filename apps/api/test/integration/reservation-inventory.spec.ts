import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  ReservationDecision,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import { AppError } from '../../src/common/errors/app-error';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
} from '../../src/modules/bookings/application/booking-changes.use-cases';
import type { BookingRecord } from '../../src/modules/bookings/application/booking.use-cases';
import { ChannelInventoryEntry } from '../../src/modules/bookings/application/channel-inventory';
import {
  CreateHoldUseCase,
  STAY_RETRY_ATTEMPTS,
} from '../../src/modules/bookings/application/quote-hold.use-cases';
import { ReservationExpiryJob } from '../../src/modules/bookings/application/reservation-expiry.job';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';
import {
  STAY_START,
  availableByDate,
  bookHold,
  claimedByDate,
  decideRequest,
  holdStay,
  localDay,
  poolWorld,
  quoteStay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

interface DatabaseRefusal {
  readonly code?: string;
  readonly constraint?: string;
}

const DAY_SECONDS = 24 * 60 * 60;
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * INV-A on the free-reservation lifecycle (ADR-0010). Phase 6 proved INV-A1
 * to INV-A7 against bookings that waited for a payment while their hold
 * kept the nights, and were confirmed by a verified payment. A free
 * reservation is a different lifecycle: the booking itself holds the
 * nights, as `requested`, for up to 24 hours while the listing organization
 * decides, and lapses on its own deadline. So the proofs are run again
 * here, against that lifecycle, to the same standard: real transactions on
 * PostgreSQL at the same moment, through the use-cases and past them.
 *
 * The request's deadline is held to the hold's standard (INV-A5): a lapsed
 * request's nights go to exactly one of the guests racing for them whether
 * or not the sweeper has ever run, and an answer after the deadline confirms
 * nothing.
 *
 * Guest payments are off, as they are everywhere outside the dormant specs.
 */
describe('inventory is never double-sold on the free-reservation lifecycle (INV-A, BOOK-043, BOOK-045)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let agent: UserSubject;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  /**
   * The property's date n days after the test began. Pinned at the start,
   * because the clock moves past deadlines here and a date counted from the
   * moving clock would move with it.
   */
  let calendar: string[] = [];
  const day = (days: number) => calendar[days]!;

  const guests = async (count: number, prefix = 'racer'): Promise<UserSubject[]> => {
    const subjects: UserSubject[] = [];
    for (let index = 0; index < count; index += 1) {
      subjects.push(await (await person(harness, `${prefix}${index}@stay.test`)).subject());
    }
    return subjects;
  };

  const request = (who: UserSubject, from: number, to: number, listingId = world.listingId) =>
    requestStay(harness, who, listingId, day(from), day(to));
  const accept = (record: BookingRecord) =>
    decideRequest(harness, agent, record, ReservationDecision.Accept);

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

  /**
   * Pairs of bookings on one unit whose nights overlap and which both hold
   * them: requested, confirmed or in stay. Always zero on a single unit.
   */
  const overlappingLive = async (unitId: string): Promise<number> => {
    const [row] = await query<Array<{ pairs: number }>>(
      `SELECT count(*)::int AS pairs FROM bookings a JOIN bookings b
          ON a.unit_id = b.unit_id AND a.id < b.id
         AND daterange(a.arrival_date, a.departure_date, '[)')
          && daterange(b.arrival_date, b.departure_date, '[)')
       WHERE a.unit_id = $1 AND a.status IN ('requested', 'confirmed', 'in_stay')
         AND b.status IN ('requested', 'confirmed', 'in_stay')`,
      [unitId],
    );
    return row!.pairs;
  };

  /** RATE-020: what is left on each date is capacity less what the allocations claim. */
  const expectCountsToMatchAllocations = async (unitId: string): Promise<void> => {
    const claimed = await claimedByDate(harness, unitId);
    const days = await availableByDate(harness, unitId);
    for (const [date, entry] of days) {
      const taken = claimed.get(date) ?? 0;
      expect(taken).toBeLessThanOrEqual(entry.capacity);
      expect(entry.available).toBe(entry.capacity - taken);
    }
  };

  /** Every booking whose allocation is live is one that holds its nights, and the reverse. */
  const expectAllocationsFollowBookings = async (): Promise<void> => {
    const [row] = await query<Array<{ mismatched: number }>>(
      `SELECT count(*)::int AS mismatched FROM bookings b
         LEFT JOIN inventory_allocations a ON a.booking_id = b.id AND a.status <> 'released'
        WHERE (b.status IN ('requested', 'confirmed', 'in_stay')) <> (a.id IS NOT NULL)`,
    );
    expect(row!.mismatched).toBe(0);
  };

  const statusOf = async (bookingId: string) => {
    const [row] = await query<Array<{ status: string; version: number }>>(
      `SELECT status, version FROM bookings WHERE id = $1`,
      [bookingId],
    );
    return row!;
  };
  const sweeperRuns = async () => {
    const [row] = await query<Array<{ runs: number }>>(
      `SELECT count(*)::int AS runs FROM job_runs WHERE job = 'stay-reservation-expiry'`,
    );
    return row!.runs;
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

  /** As in `stay-inventory.spec.ts`: a deadlock is retried as production retries it. */
  const atBarrierRetryingDeadlocks = async <T>(
    clients: Client[],
    write: (client: Client, index: number) => Promise<T>,
  ): Promise<PromiseSettledResult<T>[]> =>
    atBarrier(clients, async (client, index) => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await write(client, index);
        } catch (error) {
          if ((error as DatabaseRefusal).code !== '40P01' || attempt === 5) throw error;
          await client.query('ROLLBACK');
          await client.query('BEGIN');
        }
      }
    });

  const backendOf = async (client: Client): Promise<number> => {
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    return rows[0]!.pid;
  };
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
  /**
   * The backend waiting on a lock `pid` holds, or null once `done()` says the
   * work that would be waiting has ended.
   */
  const waitingOn = async (pid: number, done: () => boolean): Promise<number | null> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (done()) return null;
      const [row] = await query<Array<{ pid: number }>>(
        `SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) LIMIT 1`,
        [pid],
      );
      if (row) return row.pid;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`nothing waited on backend ${pid}`);
  };
  const refusalOf = async (work: Promise<unknown>): Promise<DatabaseRefusal | null> => {
    try {
      await work;
      return null;
    } catch (error) {
      return error as DatabaseRefusal;
    }
  };

  const constraintsOf = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => {
        const refusal = result.reason as DatabaseRefusal;
        return `${refusal.code}:${refusal.constraint}`;
      });

  const reference = () =>
    Array.from({ length: 9 }, (_, index) =>
      index === 4 ? '-' : REFERENCE_ALPHABET[Math.floor(Math.random() * 32)],
    ).join('');

  /**
   * Writes a requested booking by a raw INSERT, past every use-case and with
   * no allocation behind it: only `bookings_no_overlap_excl` can refuse it.
   * Copies a real request's parties and price, under a hold of its own.
   */
  const insertRequest = (
    client: Client,
    templateId: string,
    holdId: string,
    arrival: string,
    departure: string,
  ) =>
    client.query(
      `INSERT INTO bookings
         (id, reference, organization_id, host_organization_id, listing_id, property_id, unit_id,
          guest_user_id, hold_id, quote_id, status, exclusive, arrival_date, departure_date, guests,
          time_zone, currency, total_minor, paid_minor, refunded_minor, payment_state,
          price_snapshot, listing_title, created_at, updated_at, version, collection, respond_by)
       SELECT $2, $3, organization_id, host_organization_id, listing_id, property_id, unit_id,
              guest_user_id, $4, quote_id, 'requested', exclusive, $5::date, $6::date, guests,
              time_zone, currency, total_minor, 0, 0, 'not_taken',
              jsonb_set(jsonb_set(price_snapshot, '{arrival}', to_jsonb($5::text)),
                        '{departure}', to_jsonb($6::text)),
              listing_title, now(), now(), 1, 'off_platform', now() + interval '1 day'
         FROM bookings WHERE id = $1`,
      [templateId, randomUUID(), reference(), holdId, arrival, departure],
    );

  const insertChannelAllocation = (client: Client, unitId: string, stay: string) =>
    client.query(
      `INSERT INTO inventory_allocations
         (id, unit_id, stay, exclusive, status, hold_id, booking_id, channel_reference, created_at, released_at)
       VALUES ($1, $2, $3::daterange, false, 'booked', NULL, NULL, $4, now(), NULL)`,
      [randomUUID(), unitId, stay, `raw-${randomUUID()}`],
    );

  /** Two holds of their own, far from the raced nights, for raw requests to hang from. */
  const templateAndHolds = async () => {
    const template = await request(guest, 100, 101);
    const holds = [
      await holdStay(harness, guest, world.listingId, day(103), day(104)),
      await holdStay(harness, guest, world.listingId, day(106), day(107)),
    ];
    return { templateId: template.booking.id, holdIds: holds.map((hold) => hold.id) };
  };

  beforeAll(async () => {
    harness = await bootApplication(STAY_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    calendar = Array.from({ length: 121 }, (_, days) => localDay(harness, days));
    world = await stayWorld(harness);
    guest = await world.guest.subject();
    agent = await world.agent.subject();
  });

  describe('INV-A1: the nights a request holds while the host decides', () => {
    it('gives the last nights to exactly one of eight guests racing the whole request path', async () => {
      const racers = await guests(8);

      const results = await settle(racers.map((racer) => () => request(racer, 30, 33)));

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(7).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(fulfilled(results)[0]!.value.booking.status).toBe(BookingStatus.Requested);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
      await expectAllocationsFollowBookings();
    });

    it('refuses every guest racing for nights a request holds, up to the last second before its deadline', async () => {
      const held = await request(guest, 30, 33);
      const racers = await guests(8);

      const deadline = held.booking.respondBy!.getTime();
      // At once, and a second before the deadline.
      for (const left of [DAY_SECONDS, 1]) {
        harness.clock.set(new Date(deadline - left * 1000).toISOString());
        const results = await settle(
          racers.map(
            (racer, index) => () =>
              // Every overlap: the same nights, one night inside, one night across each edge.
              request(racer, [30, 31, 29, 32][index % 4]!, [33, 32, 31, 34][index % 4]!),
          ),
        );
        expect(fulfilled(results)).toHaveLength(0);
        expect(refusalCodes(results)).toEqual(Array(8).fill(ErrorCode.UNIT_UNAVAILABLE));
      }

      expect(await statusOf(held.booking.id)).toEqual({
        status: BookingStatus.Requested,
        version: 1,
      });
      // Still the host's to answer, a second before the deadline.
      expect((await accept(held)).booking.status).toBe(BookingStatus.Confirmed);
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('keeps an accepted request’s nights past the deadline it no longer has', async () => {
      const held = await request(guest, 30, 33);
      harness.clock.advanceSeconds(DAY_SECONDS - 1);
      await accept(held);
      harness.clock.advanceSeconds(DAY_SECONDS);
      const racers = await guests(6);

      const results = await settle<unknown>([
        ...racers.map((racer) => () => request(racer, 31, 32)),
        () => use(ReservationExpiryJob).run(),
      ]);

      expect(fulfilled(results)).toHaveLength(1); // the sweeper's run, which ended nothing
      expect(refusalCodes(results)).toEqual(Array(6).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(await statusOf(held.booking.id)).toEqual({
        status: BookingStatus.Confirmed,
        version: 2,
      });
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  describe('INV-A2: a high-concurrency request and acceptance loop', () => {
    it('never holds or confirms two overlapping stays over five rounds of six guests and a doubled answer', async () => {
      const racers = await guests(6);
      const owner = await world.owner.subject();
      const windows: Array<[number, number]> = [
        [50, 53],
        [52, 55],
        [54, 57],
      ];
      for (let round = 0; round < 5; round += 1) {
        const requested = await settle(
          racers.map((racer, index) => () => {
            const [from, to] = windows[index % windows.length]!;
            return request(racer, from, to);
          }),
        );
        // [50, 53) and [54, 57) can both be had; [52, 55) overlaps each.
        expect(fulfilled(requested).length).toBeGreaterThanOrEqual(1);
        expect(fulfilled(requested).length).toBeLessThanOrEqual(2);
        expect(refusalCodes(requested).every((code) => code === ErrorCode.UNIT_UNAVAILABLE)).toBe(
          true,
        );
        expect(await overlappingLive(world.dwellingUnitId)).toBe(0);

        // Every answer is sent twice at once, as a double click or a retrying client would.
        const answers = await settle(
          fulfilled(requested).flatMap(({ value }) => [() => accept(value), () => accept(value)]),
        );
        expect(fulfilled(answers)).toHaveLength(fulfilled(requested).length);
        expect(refusalCodes(answers).every((code) => code === ErrorCode.STALE_VERSION)).toBe(true);

        const confirmed = await query<Array<{ id: string; version: number }>>(
          `SELECT id, version FROM bookings WHERE unit_id = $1 AND status = 'confirmed'`,
          [world.dwellingUnitId],
        );
        expect(confirmed).toHaveLength(fulfilled(requested).length);
        expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
        expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
        await expectCountsToMatchAllocations(world.dwellingUnitId);
        await expectAllocationsFollowBookings();
        // The host cancels everything, so the next round races for the same nights again.
        for (const { id, version } of confirmed) {
          await use(CancelBookingUseCase).execute(owner, id, {
            expectedVersion: version,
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
  });

  /**
   * A requested booking holds its nights in all three layers. The allocation
   * layers are the same rows phase 6 proved (a request's allocation is
   * `booked`, as a paid booking's was). The bookings layer is new: before
   * ADR-0010 `bookings_no_overlap_excl` covered confirmed and in-stay
   * bookings only, so two unpaid bookings could overlap there and only the
   * confirmation raced. Now `requested` is inside its predicate, so the race
   * is at the request itself, and it is proven here with every other layer
   * out of the way.
   */
  describe('INV-A1, INV-A2: each layer holds a request’s nights by itself', () => {
    it('by the counted decrement and by inventory_allocations_no_overlap: no allocation can be written over a request', async () => {
      await request(guest, 40, 43);
      const stay = `[${day(41)},${day(42)})`;
      const [client] = await connections(1);
      try {
        await expect(
          insertChannelAllocation(client!, world.dwellingUnitId, stay),
        ).rejects.toMatchObject({
          code: '23P01',
          constraint: 'inventory_allocations_within_availability',
        });
        // Fifty to sell on a single unit: the decrement lets it through, the exclusion does not.
        await client!.query(
          `UPDATE availability_days SET capacity = 50, available_count = available_count + 49 WHERE unit_id = $1`,
          [world.dwellingUnitId],
        );
        await expect(
          insertChannelAllocation(client!, world.dwellingUnitId, stay),
        ).rejects.toMatchObject({ code: '23P01', constraint: 'inventory_allocations_no_overlap' });
      } finally {
        await client!.end();
      }
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
    });

    it('by bookings_no_overlap_excl alone: of two overlapping requests written at a barrier, one lands', async () => {
      const { templateId, holdIds } = await templateAndHolds();
      const stays: Array<[string, string]> = [
        [day(60), day(63)],
        [day(61), day(64)],
      ];
      const clients = await connections(2);
      try {
        const results = await atBarrierRetryingDeadlocks(clients, (client, index) =>
          insertRequest(client, templateId, holdIds[index]!, ...stays[index]!),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(constraintsOf(results)).toEqual(['23P01:bookings_no_overlap_excl']);
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
    });

    describe('the interleaving an application check loses', () => {
      /**
       * The first writer requests the nights and does not commit. The second
       * asks what an application would ask, finds them free, and requests
       * them too; the test sees it wait on the first. Returns its refusal, or
       * null if it was accepted.
       */
      const interleaveRequests = async (firstWriterEnds: 'COMMIT' | 'ROLLBACK') => {
        const { templateId, holdIds } = await templateAndHolds();
        const [first, second] = await connections(2);
        try {
          await first!.query('BEGIN');
          await insertRequest(first!, templateId, holdIds[0]!, day(60), day(63));

          await second!.query('BEGIN');
          const secondPid = await backendOf(second!);
          const { rows } = await second!.query<{ taken: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM bookings
                WHERE unit_id = $1 AND status IN ('requested', 'confirmed', 'in_stay')
                  AND daterange(arrival_date, departure_date, '[)') && daterange($2::date, $3::date, '[)')
             ) AS taken`,
            [world.dwellingUnitId, day(61), day(64)],
          );
          expect(rows[0]!.taken).toBe(false);

          const write = refusalOf(
            insertRequest(second!, templateId, holdIds[1]!, day(61), day(64)),
          );
          await blockedOnLock(secondPid);
          await first!.query(firstWriterEnds);
          const refusal = await write;
          await second!.query(refusal ? 'ROLLBACK' : 'COMMIT');
          return refusal;
        } finally {
          await Promise.all([first!.end(), second!.end()]);
        }
      };

      it('by bookings_no_overlap_excl alone: a request checked and found clear is refused at the other’s commit', async () => {
        const refusal = await interleaveRequests('COMMIT');

        expect(refusal).toMatchObject({ code: '23P01', constraint: 'bookings_no_overlap_excl' });
        expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      });

      it('by bookings_no_overlap_excl alone: the same request is accepted when the other rolls back', async () => {
        const refusal = await interleaveRequests('ROLLBACK');

        expect(refusal).toBeNull();
        const live = await query<Array<{ arrival: string }>>(
          `SELECT arrival_date::text AS arrival FROM bookings
            WHERE unit_id = $1 AND status = 'requested' AND arrival_date < $2 ORDER BY 1`,
          [world.dwellingUnitId, day(100)],
        );
        expect(live).toEqual([{ arrival: day(61) }]);
        expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      });
    });
  });

  describe('INV-A3: a pool of capacity n', () => {
    it('lets exactly n of twelve guests request the same nights, and exactly n more once those lapse', async () => {
      const pool = await poolWorld(harness, world, 3);
      const first = await guests(12, 'first');
      const second = await guests(12, 'second');

      const before = await settle(
        first.map((racer) => () => request(racer, 20, 24, pool.listingId)),
      );
      expect(fulfilled(before)).toHaveLength(3);
      expect(refusalCodes(before)).toEqual(Array(9).fill(ErrorCode.UNIT_UNAVAILABLE));
      for (let date = 20; date < 24; date += 1) {
        expect((await availableByDate(harness, pool.unitId)).get(day(date))).toEqual({
          available: 0,
          capacity: 3,
        });
      }

      harness.clock.advanceSeconds(DAY_SECONDS);
      const after = await settle(
        second.map((racer) => () => request(racer, 21, 23, pool.listingId)),
      );

      expect(fulfilled(after)).toHaveLength(3);
      expect(refusalCodes(after)).toEqual(Array(9).fill(ErrorCode.UNIT_UNAVAILABLE));
      for (const { value } of fulfilled(before)) {
        expect((await statusOf(value.booking.id)).status).toBe(BookingStatus.Expired);
      }
      expect(await sweeperRuns()).toBe(0);
      const claimed = await claimedByDate(harness, pool.unitId);
      expect(Math.max(...claimed.values())).toBeLessThanOrEqual(3);
      await expectCountsToMatchAllocations(pool.unitId);
      await expectAllocationsFollowBookings();
    });
  });

  /**
   * BOOK-045 held to INV-A5's standard: a lapsed request stops holding at
   * whichever comes first, the sweeper or the next caller that wants its
   * nights. These run with the sweeper never running, then with it racing.
   */
  describe('INV-A5: a request lapsing at 24 hours, with the sweeper or without it', () => {
    it('gives a lapsed request’s nights to exactly one of six racing guests, the sweeper never having run', async () => {
      const lapsed = await request(guest, 20, 23);
      const racers = await guests(6);
      harness.clock.advanceSeconds(DAY_SECONDS);

      const results = await settle(racers.map((racer) => () => request(racer, 21, 22)));

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(await statusOf(lapsed.booking.id)).toEqual({
        status: BookingStatus.Expired,
        version: 2,
      });
      expect(await sweeperRuns()).toBe(0);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
      await expectAllocationsFollowBookings();
    });

    it('ends a lapsed request once, however many racing guests, sweepers and late answers find it', async () => {
      const lapsed = await request(guest, 20, 23);
      const racers = await guests(6);
      harness.clock.advanceSeconds(DAY_SECONDS);

      const results = await settle<unknown>([
        ...racers.map((racer) => () => request(racer, 20, 23)),
        () => use(ReservationExpiryJob).run(),
        () => use(ReservationExpiryJob).run(),
        () => accept(lapsed),
        () => decideRequest(harness, agent, lapsed, ReservationDecision.Decline, 'Too late.'),
      ]);

      const guestResults = results.slice(0, 6);
      expect(fulfilled(guestResults)).toHaveLength(1);
      expect(refusalCodes(guestResults)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      // The sweepers run; neither answer confirms or declines anything. Each
      // is refused as expired if it ended the request itself, or as stale if
      // someone else ended it first.
      expect(results.slice(6, 8).every((result) => result.status === 'fulfilled')).toBe(true);
      for (const code of refusalCodes(results.slice(8))) {
        expect([ErrorCode.RESERVATION_EXPIRED, ErrorCode.STALE_VERSION]).toContain(code);
      }
      expect(fulfilled(results.slice(8))).toHaveLength(0);

      expect(await statusOf(lapsed.booking.id)).toEqual({
        status: BookingStatus.Expired,
        version: 2,
      });
      const [ended] = await query<Array<{ events: number; audits: number; notices: number }>>(
        `SELECT (SELECT count(*)::int FROM booking_events WHERE booking_id = $1 AND type = 'expired') AS events,
                (SELECT count(*)::int FROM audit_events WHERE target_id = $1::text AND actor_type = 'system') AS audits,
                (SELECT count(*)::int FROM outbox_events WHERE event_type = 'booking.reservation_expired'
                    AND payload->>'bookingId' = $1::text) AS notices`,
        [lapsed.booking.id],
      );
      expect(ended).toEqual({ events: 1, audits: 1, notices: 1 });
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
      await expectAllocationsFollowBookings();
    });

    it('at the deadline, gives the nights to one racing guest and never to the host’s late acceptance', async () => {
      const lapsed = await request(guest, 20, 23);
      const racers = await guests(5);
      harness.clock.advanceSeconds(DAY_SECONDS);

      const results = await settle<unknown>([
        () => accept(lapsed),
        ...racers.map((racer) => () => request(racer, 20, 23)),
      ]);

      const [answer, ...guestResults] = results;
      expect(answer!.status).toBe('rejected');
      expect([ErrorCode.RESERVATION_EXPIRED, ErrorCode.STALE_VERSION]).toContain(
        refusalCodes([answer!])[0],
      );
      expect(fulfilled(guestResults)).toHaveLength(1);
      expect(refusalCodes(guestResults)).toEqual(Array(4).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect((await statusOf(lapsed.booking.id)).status).toBe(BookingStatus.Expired);
      expect(await sweeperRuns()).toBe(0);
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });

    it('one second before the deadline, gives the nights to the host’s acceptance and to no racing guest', async () => {
      const held = await request(guest, 20, 23);
      const racers = await guests(5);
      harness.clock.advanceSeconds(DAY_SECONDS - 1);

      const results = await settle<unknown>([
        () => accept(held),
        ...racers.map((racer) => () => request(racer, 20, 23)),
      ]);

      const [answer, ...guestResults] = results;
      expect(answer!.status).toBe('fulfilled');
      expect(refusalCodes(guestResults)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect(await statusOf(held.booking.id)).toEqual({
        status: BookingStatus.Confirmed,
        version: 2,
      });
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  /**
   * INV-A6 on the free-reservation lifecycle (CR-001). An amendment moves a
   * reservation's nights in one transaction: the new nights are taken before
   * the old are given back, and the old are free to anyone else only once
   * the amendment has committed. It is never a cancellation followed by a
   * request. These race amendments, in rounds, against other guests wanting
   * the nights an amendment moves into and the nights it moves out of; then
   * they hold a move open and watch the second writer wait for it, through
   * the whole request path and at each database layer alone.
   */
  describe('INV-A6: an amendment takes its new nights before it gives back the old (BOOK-030, CR-001)', () => {
    const amend = (who: UserSubject, record: BookingRecord, from: number, to: number) =>
      use(AmendBookingUseCase).execute(who, record.booking.id, {
        expectedVersion: record.booking.version,
        arrival: asIsoDate(day(from)),
        departure: asIsoDate(day(to)),
      });
    /** A reservation on [from, to), accepted or still requested. */
    const reservation = async (who: UserSubject, from: number, to: number, accepted: boolean) => {
      const record = await request(who, from, to);
      return accepted ? accept(record) : record;
    };

    interface StayState {
      readonly arrival: string;
      readonly departure: string;
      readonly version: number;
      readonly status: string;
      readonly allocation: string | null;
    }
    /** A reservation's dates, version and status, and the stay its live allocation claims. */
    const stayOf = async (bookingId: string): Promise<StayState> => {
      const [row] = await query<StayState[]>(
        `SELECT b.arrival_date::text AS arrival, b.departure_date::text AS departure, b.version,
                b.status,
                (SELECT a.stay::text FROM inventory_allocations a
                  WHERE a.booking_id = b.id AND a.status <> 'released') AS allocation
           FROM bookings b WHERE b.id = $1`,
        [bookingId],
      );
      return row!;
    };
    const unchanged = (record: BookingRecord): StayState => ({
      arrival: record.booking.arrivalDate,
      departure: record.booking.departureDate,
      version: record.booking.version,
      status: record.booking.status,
      allocation: `[${record.booking.arrivalDate},${record.booking.departureDate})`,
    });
    const moved = (record: BookingRecord, from: number, to: number): StayState => ({
      arrival: day(from),
      departure: day(to),
      version: record.booking.version + 1,
      status: record.booking.status,
      allocation: `[${day(from)},${day(to)})`,
    });

    /** Every live booking claims exactly its own dates: a move took both or neither. */
    const expectBookingsToMatchAllocations = async (): Promise<void> => {
      const [row] = await query<Array<{ mismatched: number }>>(
        `SELECT count(*)::int AS mismatched FROM bookings b
           JOIN inventory_allocations a ON a.booking_id = b.id AND a.status <> 'released'
          WHERE a.stay <> daterange(b.arrival_date, b.departure_date, '[)')`,
      );
      expect(row!.mismatched).toBe(0);
    };
    const expectInventoryConsistent = async (): Promise<void> => {
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
      await expectAllocationsFollowBookings();
      await expectBookingsToMatchAllocations();
    };

    it('gives a night an amendment moves into to exactly one of it, a second amendment and four guests, over four rounds', async () => {
      const racers = await guests(4);
      const [mover] = await guests(1, 'mover');
      for (let round = 0; round < 4; round += 1) {
        const a = 10 + round * 10;
        // Night a + 3 is free, and every one of them wants it.
        const moving = await reservation(guest, a, a + 3, round % 2 === 1);
        const other = await reservation(mover!, a + 4, a + 6, round % 2 === 0);

        const results = await settle<unknown>([
          () => amend(guest, moving, a + 1, a + 4),
          () => amend(mover!, other, a + 3, a + 5),
          ...racers.map((racer) => () => request(racer, a + 3, a + 4)),
        ]);

        expect(fulfilled(results)).toHaveLength(1);
        expect(refusalCodes(results)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
        const [first, second] = results;
        expect(await stayOf(moving.booking.id)).toEqual(
          first!.status === 'fulfilled' ? moved(moving, a + 1, a + 4) : unchanged(moving),
        );
        expect(await stayOf(other.booking.id)).toEqual(
          second!.status === 'fulfilled' ? moved(other, a + 3, a + 5) : unchanged(other),
        );
        expect((await claimedByDate(harness, world.dwellingUnitId)).get(day(a + 3))).toBe(1);
        await expectInventoryConsistent();
      }
    });

    it('lets no guest take a night an amendment gives up unless the amendment commits, over six rounds', async () => {
      const racers = await guests(5);
      const [blocker] = await guests(1, 'blocker');
      for (let round = 0; round < 6; round += 1) {
        const b = 10 + round * 8;
        // On odd rounds one new night is already someone else's, so the amendment must fail.
        const fails = round % 2 === 1;
        const moving = await reservation(guest, b, b + 3, round % 4 < 2);
        if (fails) {
          await request(blocker!, b + 5, b + 6);
        }

        const [amendment, ...wanting] = await settle<unknown>([
          () => amend(guest, moving, b + 3, b + 6),
          ...racers.map((racer) => () => request(racer, b, b + 2)),
        ]);

        expect(refusalCodes(wanting).every((code) => code === ErrorCode.UNIT_UNAVAILABLE)).toBe(
          true,
        );
        if (fails) {
          expect(refusalCodes([amendment!])).toEqual([ErrorCode.UNIT_UNAVAILABLE]);
          // The old nights were never free: every guest racing for them was refused.
          expect(fulfilled(wanting)).toHaveLength(0);
          expect(await stayOf(moving.booking.id)).toEqual(unchanged(moving));
        } else {
          expect(amendment!.status).toBe('fulfilled');
          // Free once it committed, and then to one guest at most.
          expect(fulfilled(wanting).length).toBeLessThanOrEqual(1);
          expect(await stayOf(moving.booking.id)).toEqual(moved(moving, b + 3, b + 6));
        }
        await expectInventoryConsistent();
      }
    });

    it('decides both ends of an overlapping move at once, over four rounds: one owner for the night it wants, the night it gives up only if it lands', async () => {
      const racers = await guests(6);
      for (let round = 0; round < 4; round += 1) {
        const c = 10 + round * 6;
        const moving = await reservation(guest, c, c + 3, round % 2 === 0);

        // [c, c + 3) to [c + 1, c + 4): it gives up night c and wants night c + 3.
        const [amendment, ...others] = await settle<unknown>([
          () => amend(guest, moving, c + 1, c + 4),
          ...racers.map(
            (racer, index) => () =>
              index % 2 === 0 ? request(racer, c, c + 1) : request(racer, c + 3, c + 4),
          ),
        ]);
        const forGiven = others.filter((_, index) => index % 2 === 0);
        const forWanted = others.filter((_, index) => index % 2 === 1);

        expect(fulfilled([amendment!, ...forWanted])).toHaveLength(1);
        expect(fulfilled(forGiven).length).toBeLessThanOrEqual(
          amendment!.status === 'fulfilled' ? 1 : 0,
        );
        expect(
          refusalCodes([amendment!, ...others]).every(
            (code) => code === ErrorCode.UNIT_UNAVAILABLE,
          ),
        ).toBe(true);
        expect(await stayOf(moving.booking.id)).toEqual(
          amendment!.status === 'fulfilled' ? moved(moving, c + 1, c + 4) : unchanged(moving),
        );
        await expectInventoryConsistent();
      }
    });

    it('lands one of a doubled amendment and the host’s answer to the same request, and moves its nights once, over three rounds', async () => {
      for (let round = 0; round < 3; round += 1) {
        const a = 10 + round * 10;
        const record = await request(guest, a, a + 3);

        const results = await settle<unknown>([
          () => amend(guest, record, a + 1, a + 4),
          () => amend(guest, record, a + 1, a + 4),
          () => accept(record),
        ]);

        expect(fulfilled(results)).toHaveLength(1);
        expect(refusalCodes(results)).toEqual([ErrorCode.STALE_VERSION, ErrorCode.STALE_VERSION]);
        expect(await stayOf(record.booking.id)).toEqual(
          results[2]!.status === 'fulfilled'
            ? { ...unchanged(record), version: 2, status: BookingStatus.Confirmed }
            : moved(record, a + 1, a + 4),
        );
        await expectInventoryConsistent();
      }
    });

    /** Some backend of this database waiting on a lock: a use-case's, whose pid the test does not hold. */
    const someoneBlockedOnLock = async (): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [row] = await query<Array<{ waiting: number }>>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (row!.waiting > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('no request ever waited on the open move');
    };

    /** As the amendment writes it: the allocation, then the booking, [60, 63) to [61, 64). */
    const openMove = async (
      client: Client,
      bookingId: string,
      layers: 'both' | 'allocation' | 'booking',
    ) => {
      await client.query('BEGIN');
      if (layers !== 'booking') {
        await client.query(
          `UPDATE inventory_allocations SET stay = daterange($2::date, $3::date, '[)')
            WHERE booking_id = $1 AND status = 'booked'`,
          [bookingId, day(61), day(64)],
        );
      }
      if (layers !== 'allocation') {
        // bookings_snapshot_agrees: the snapshot carries the dates it priced.
        await client.query(
          `UPDATE bookings SET arrival_date = $2::date, departure_date = $3::date,
                  price_snapshot = jsonb_set(jsonb_set(price_snapshot, '{arrival}', to_jsonb($2::text)),
                                             '{departure}', to_jsonb($3::text)),
                  version = version + 1
            WHERE id = $1`,
          [bookingId, day(61), day(64)],
        );
      }
    };

    /** Settles, or reports that it is still waiting after five seconds. */
    const withinFiveSeconds = <T>(work: Promise<T>): Promise<T | 'still waiting'> =>
      Promise.race([
        work,
        new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), 5000)),
      ]);

    /**
     * A move held open, as the amendment writes it, and a guest going through
     * the hold and request use-cases. The guest looked while the night was
     * free: a quote holds nothing (BOOK-003), so it is taken first.
     */
    describe('a move held open, against the whole request path', () => {
      const asking = async (racer: UserSubject, quoteId: string) => {
        const hold = await use(CreateHoldUseCase).execute(racer, quoteId);
        return bookHold(harness, racer, hold.id);
      };

      it.each([
        { end: 'COMMIT', after: 'takes it' },
        { end: 'ROLLBACK', after: 'is refused' },
      ] as const)(
        'a guest asking for the night the move gives up is refused while it is open, and after its $end $after',
        async ({ end, after }) => {
          const [racer] = await guests(1);
          const quote = await quoteStay(harness, racer!, world.listingId, day(60), day(61));
          const moving = await request(guest, 60, 63);
          const [first] = await connections(1);
          try {
            await openMove(first!, moving.booking.id, 'both');
            // The night is not free while the move is undecided, so nobody waits for it.
            expect(await withinFiveSeconds(refusalOf(asking(racer!, quote.id)))).toMatchObject({
              code: ErrorCode.UNIT_UNAVAILABLE,
            });
            await first!.query(end);
          } finally {
            await first!.end();
          }
          const later = await refusalOf(asking(racer!, quote.id));
          if (after === 'takes it') {
            expect(later).toBeNull();
          } else {
            expect(later).toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });
          }
          expect(await stayOf(moving.booking.id)).toEqual(
            end === 'COMMIT' ? moved(moving, 61, 64) : unchanged(moving),
          );
          await expectInventoryConsistent();
        },
      );

      it.each([
        { end: 'COMMIT', outcome: 'is refused' },
        { end: 'ROLLBACK', outcome: 'takes it' },
      ] as const)(
        'a guest asking for the night the move wants waits for it, and at its $end $outcome',
        async ({ end, outcome }) => {
          const [racer] = await guests(1);
          const quote = await quoteStay(harness, racer!, world.listingId, day(63), day(64));
          const moving = await request(guest, 60, 63);
          const [first] = await connections(1);
          try {
            await openMove(first!, moving.booking.id, 'both');
            const asked = refusalOf(asking(racer!, quote.id));
            await someoneBlockedOnLock();
            await first!.query(end);
            const refusal = await asked;
            if (outcome === 'takes it') {
              expect(refusal).toBeNull();
            } else {
              expect(refusal).toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });
            }
          } finally {
            await first!.end();
          }
          expect(await stayOf(moving.booking.id)).toEqual(
            end === 'COMMIT' ? moved(moving, 61, 64) : unchanged(moving),
          );
          await expectInventoryConsistent();
        },
      );
    });

    /**
     * Each guard alone decides a writer that wants a night a move holds open,
     * by the move's commit or rollback. The move and the second writer are
     * raw, past every use-case: the allocation guards see only the
     * allocation moving, `bookings_no_overlap_excl` only the booking. The
     * second writer waits for the move, except where the counted decrement
     * finds the night the move gives up still taken and refuses at once.
     */
    describe('a move held open, at each database layer alone', () => {
      const LAYERS = {
        'the counted decrement': 'inventory_allocations_within_availability',
        inventory_allocations_no_overlap: 'inventory_allocations_no_overlap',
        bookings_no_overlap_excl: 'bookings_no_overlap_excl',
      } as const;
      type Layer = keyof typeof LAYERS;

      /** The move [60, 63) to [61, 64) held open on one connection, and a second ready to write. */
      const heldOpen = async (layer: Layer) => {
        const moving = await request(guest, 60, 63);
        const bookingsAlone = layer === 'bookings_no_overlap_excl';
        const { templateId, holdIds } = bookingsAlone
          ? await templateAndHolds()
          : { templateId: '', holdIds: [] as string[] };
        if (layer === 'inventory_allocations_no_overlap') {
          // Fifty to sell on a single unit: the decrement lets anything through.
          await query(
            `UPDATE availability_days SET capacity = 50, available_count = available_count + 49
              WHERE unit_id = $1`,
            [world.dwellingUnitId],
          );
        }
        const [first, second] = await connections(2);
        await openMove(first!, moving.booking.id, bookingsAlone ? 'booking' : 'allocation');
        let raw = 0;
        const writeFor = (date: number) =>
          bookingsAlone
            ? insertRequest(second!, templateId, holdIds[raw++]!, day(date), day(date + 1))
            : insertChannelAllocation(
                second!,
                world.dwellingUnitId,
                `[${day(date)},${day(date + 1)})`,
              );
        return { first: first!, second: second!, writeFor };
      };

      const waiting = (
        [
          'the counted decrement',
          'inventory_allocations_no_overlap',
          'bookings_no_overlap_excl',
        ] as const
      )
        .flatMap(
          (layer) =>
            [
              { layer, night: 'gives up', date: 60, end: 'COMMIT', outcome: 'accepted' },
              { layer, night: 'gives up', date: 60, end: 'ROLLBACK', outcome: 'refused' },
              { layer, night: 'wants', date: 63, end: 'COMMIT', outcome: 'refused' },
              { layer, night: 'wants', date: 63, end: 'ROLLBACK', outcome: 'accepted' },
            ] as const,
        )
        .filter(
          (entry) => !(entry.layer === 'the counted decrement' && entry.night === 'gives up'),
        );

      it.each(waiting)(
        'by $layer: a writer for the night the move $night waits, and is $outcome at its $end',
        async ({ layer, date, end, outcome }) => {
          const { first, second, writeFor } = await heldOpen(layer);
          try {
            await second.query('BEGIN');
            const secondPid = await backendOf(second);
            const write = refusalOf(writeFor(date));
            await blockedOnLock(secondPid);
            await first.query(end);
            const refusal = await write;
            await second.query(refusal ? 'ROLLBACK' : 'COMMIT');
            if (outcome === 'accepted') {
              expect(refusal).toBeNull();
            } else {
              expect(refusal).toMatchObject({ code: '23P01', constraint: LAYERS[layer] });
            }
          } finally {
            await Promise.all([first.end(), second.end()]);
          }
          expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
          expect(await overlappingLive(world.dwellingUnitId)).toBe(0);
        },
      );

      it.each([
        { end: 'COMMIT', after: 'accepted' },
        { end: 'ROLLBACK', after: 'refused' },
      ] as const)(
        'by the counted decrement: a writer for the night the move gives up is refused while it is open, and one after its $end is $after',
        async ({ end, after }) => {
          const { first, second, writeFor } = await heldOpen('the counted decrement');
          try {
            await second.query('BEGIN');
            expect(await withinFiveSeconds(refusalOf(writeFor(60)))).toMatchObject({
              code: '23P01',
              constraint: 'inventory_allocations_within_availability',
            });
            await second.query('ROLLBACK');
            await first.query(end);
            const later = await refusalOf(writeFor(60));
            if (after === 'accepted') {
              expect(later).toBeNull();
            } else {
              expect(later).toMatchObject({
                code: '23P01',
                constraint: 'inventory_allocations_within_availability',
              });
            }
          } finally {
            await Promise.all([first.end(), second.end()]);
          }
          expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
          await expectCountsToMatchAllocations(world.dwellingUnitId);
        },
      );
    });
  });

  describe('INV-A7: a channel against a lapsed request', () => {
    it('lets a channel and direct guests race for a lapsed request’s nights, and gives them to exactly one', async () => {
      const lapsed = await request(guest, 30, 32);
      const racers = await guests(5);
      harness.clock.advanceSeconds(DAY_SECONDS);

      const results = await settle<unknown>([
        ...racers.map((racer) => () => request(racer, 30, 32)),
        () =>
          use(ChannelInventoryEntry).allocate({
            unitId: world.dwellingUnitId,
            arrival: day(30),
            departure: day(32),
            channelReference: 'CHANNEL-0003',
          }),
      ]);

      expect(fulfilled(results)).toHaveLength(1);
      expect(refusalCodes(results)).toEqual(Array(5).fill(ErrorCode.UNIT_UNAVAILABLE));
      expect((await statusOf(lapsed.booking.id)).status).toBe(BookingStatus.Expired);
      expect(await sweeperRuns()).toBe(0);
      expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      await expectCountsToMatchAllocations(world.dwellingUnitId);
    });
  });

  /**
   * The race above is the one CI lost on 2026-12-18 (4f3440b): a claimant
   * aborted as unserializable on every one of its attempts, and its caller
   * got the driver's `40001` instead of `UNIT_UNAVAILABLE`. Nothing was
   * double-sold; the loser was answered in the wrong words.
   *
   * Here a claimant loses every attempt on purpose. Each claim ends the
   * lapsed claim in its way first (BOOK-012, BOOK-045). Two raw connections
   * take turns holding that lapsed row's lock. The claimant, at
   * SERIALIZABLE, reaches the row and waits; the next connection queues
   * behind it; the holder writes the row and commits. The claimant then
   * meets a row changed after its snapshot, and the engine aborts it with a
   * real `40001` ("could not serialize access due to concurrent update"). It
   * runs again, waits on the next holder, and loses again, for exactly
   * `STAY_RETRY_ATTEMPTS` rounds.
   */
  describe('a stay path that loses every attempt is refused with its own code (INV-A7, BOOK-025)', () => {
    interface Contest {
      /** The row the claimant must lock or change first, and a write to it the guards allow. */
      readonly lockRow: string;
      readonly writeRow: string;
      readonly rowId: string;
      readonly claim: () => Promise<unknown>;
      readonly refusal: ErrorCode;
      /** Live allocations on the unit afterwards: the claimant added none. */
      readonly allocations: number;
    }
    const lapsedRequestRow = {
      lockRow: `SELECT 1 FROM bookings WHERE id = $1 FOR UPDATE`,
      writeRow: `UPDATE bookings SET version = version + 1, updated_at = now() WHERE id = $1`,
    };
    const lapsedHoldRow = {
      lockRow: `SELECT 1 FROM stay_holds WHERE id = $1 FOR UPDATE`,
      writeRow: `UPDATE stay_holds SET status = status WHERE id = $1`,
    };

    const contests: Record<string, () => Promise<Contest>> = {
      // INV-A7's own race: a channel against a lapsed request.
      'a channel claiming a lapsed request’s nights': async () => {
        const lapsed = await request(guest, 30, 32);
        harness.clock.advanceSeconds(DAY_SECONDS);
        return {
          ...lapsedRequestRow,
          rowId: lapsed.booking.id,
          claim: () =>
            use(ChannelInventoryEntry).allocate({
              unitId: world.dwellingUnitId,
              arrival: day(30),
              departure: day(32),
              channelReference: 'CHANNEL-LOSES',
            }),
          refusal: ErrorCode.UNIT_UNAVAILABLE,
          allocations: 1,
        };
      },
      // Quoted while the nights were free, since a quote ends a lapsed claim
      // itself, and claimed once the other hold had lapsed.
      'a guest holding a lapsed hold’s nights': async () => {
        const [racer] = await guests(1);
        const quote = await quoteStay(harness, racer!, world.listingId, day(30), day(32));
        const lapsed = await holdStay(harness, guest, world.listingId, day(30), day(32));
        harness.clock.advanceSeconds(1_000);
        return {
          ...lapsedHoldRow,
          rowId: lapsed.id,
          claim: () => use(CreateHoldUseCase).execute(racer!, quote.id),
          refusal: ErrorCode.UNIT_UNAVAILABLE,
          allocations: 1,
        };
      },
      'a guest amending into a lapsed hold’s nights': async () => {
        const [mover] = await guests(1);
        const record = await request(mover!, 20, 22);
        const lapsed = await holdStay(harness, guest, world.listingId, day(30), day(32));
        harness.clock.advanceSeconds(1_000);
        return {
          ...lapsedHoldRow,
          rowId: lapsed.id,
          claim: () =>
            use(AmendBookingUseCase).execute(mover!, record.booking.id, {
              expectedVersion: record.booking.version,
              arrival: asIsoDate(day(30)),
              departure: asIsoDate(day(32)),
            }),
          refusal: ErrorCode.UNIT_UNAVAILABLE,
          allocations: 2,
        };
      },
      // A decision and a cancellation lock the booking itself first.
      'the front desk answering a request someone else keeps writing': async () => {
        const record = await request(guest, 30, 32);
        return {
          ...lapsedRequestRow,
          rowId: record.booking.id,
          claim: () => accept(record),
          refusal: ErrorCode.STALE_VERSION,
          allocations: 1,
        };
      },
      'a guest cancelling a request someone else keeps writing': async () => {
        const record = await request(guest, 30, 32);
        return {
          ...lapsedRequestRow,
          rowId: record.booking.id,
          claim: () =>
            use(CancelBookingUseCase).execute(guest, record.booking.id, {
              expectedVersion: record.booking.version,
              reason: 'Plans changed.',
            }),
          refusal: ErrorCode.STALE_VERSION,
          allocations: 1,
        };
      },
    };

    it.each(Object.keys(contests))(
      'refuses %s with its code, never the driver’s 40001, after every attempt',
      async (name) => {
        const contest = await contests[name]!();
        const holders = await connections(2);
        const pids = await Promise.all(holders.map(backendOf));
        const lockRow = (client: Client) => client.query(contest.lockRow, [contest.rowId]);
        try {
          await holders[0]!.query('BEGIN');
          await lockRow(holders[0]!);

          let settled = false;
          const refusal = refusalOf(
            contest.claim().finally(() => {
              settled = true;
            }),
          );

          for (let round = 0; round < STAY_RETRY_ATTEMPTS; round += 1) {
            const holder = holders[round % 2]!;
            const next = holders[(round + 1) % 2]!;
            const claimant = await waitingOn(pids[round % 2]!, () => settled);
            expect(claimant, `attempt ${round + 1} never reached the contested row`).not.toBeNull();
            await next.query('BEGIN');
            const queued = lockRow(next);
            await blockedOnLock(pids[(round + 1) % 2]!);
            await holder.query(contest.writeRow, [contest.rowId]);
            await holder.query('COMMIT');
            // The next holder has the row only once the claimant gave it up.
            await queued;
          }

          // No attempt is left: the claimant does not wait again, and is refused.
          expect(await waitingOn(pids[STAY_RETRY_ATTEMPTS % 2]!, () => settled)).toBeNull();
          const refused = await refusal;
          expect(refused).toBeInstanceOf(AppError);
          expect(refused).toMatchObject({ code: contest.refusal, httpStatus: 409 });
          expect(refused).not.toHaveProperty('driverError');
          expect(refused).not.toHaveProperty('query');
        } finally {
          await Promise.all(holders.map((client) => client.query('ROLLBACK')));
          await Promise.all(holders.map((client) => client.end()));
        }

        // It wrote nothing: no claim of its own, and every request still requested.
        const [claims] = await query<Array<{ allocations: number; holds: number; moved: number }>>(
          `SELECT (SELECT count(*)::int FROM inventory_allocations
                    WHERE unit_id = $1 AND released_at IS NULL) AS allocations,
                  (SELECT count(*)::int FROM stay_holds
                    WHERE guest_user_id <> $2 AND quote_id NOT IN (
                      SELECT quote_id FROM bookings)) AS holds,
                  (SELECT count(*)::int FROM bookings WHERE status <> 'requested') AS moved`,
          [world.dwellingUnitId, guest.userId],
        );
        expect(claims).toEqual({ allocations: contest.allocations, holds: 0, moved: 0 });
        expect(await overlappingAllocations(world.dwellingUnitId)).toBe(0);
      },
    );
  });
});
