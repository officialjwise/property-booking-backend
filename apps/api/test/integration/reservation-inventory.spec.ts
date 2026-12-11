import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  ReservationDecision,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { CancelBookingUseCase } from '../../src/modules/bookings/application/booking-changes.use-cases';
import type { BookingRecord } from '../../src/modules/bookings/application/booking.use-cases';
import { ChannelInventoryEntry } from '../../src/modules/bookings/application/channel-inventory';
import { ReservationExpiryJob } from '../../src/modules/bookings/application/reservation-expiry.job';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';
import {
  STAY_START,
  availableByDate,
  claimedByDate,
  decideRequest,
  holdStay,
  localDay,
  poolWorld,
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
    /** Two holds of their own, far from the raced nights, for raw requests to hang from. */
    const templateAndHolds = async () => {
      const template = await request(guest, 100, 101);
      const holds = [
        await holdStay(harness, guest, world.listingId, day(103), day(104)),
        await holdStay(harness, guest, world.listingId, day(106), day(107)),
      ];
      return { templateId: template.booking.id, holdIds: holds.map((hold) => hold.id) };
    };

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
      const refusalOf = async (work: Promise<unknown>): Promise<DatabaseRefusal | null> => {
        try {
          await work;
          return null;
        } catch (error) {
          return error as DatabaseRefusal;
        }
      };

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
});
