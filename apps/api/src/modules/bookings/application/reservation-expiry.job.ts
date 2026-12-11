import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { BookingStatus } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runWithConflictRetry } from '@/common/database/transaction';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { BookingTables } from '../infrastructure/booking-tables';
import { BookingTransitions, stayInventoryScope } from './booking-support';
import { ReservationEndings } from './reservation-support';

/** How often the sweeper looks for requests nobody answered. */
const RESERVATION_EXPIRY_TICK_MS = 15_000;
const BATCH = 200;

/**
 * BOOK-045: ends requested reservations whose deadline has passed, gives
 * their nights back and tells each guest. Every run is recorded.
 *
 * Like the hold reaper, it is tidiness, never correctness. A request that
 * wants a lapsed request's nights ends it itself first, and an answer after
 * the deadline ends it instead of confirming it, so a sweeper that is late,
 * stalled or never runs blocks no inventory and confirms nothing late.
 */
@Injectable()
export class ReservationExpiryJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly transitions: BookingTransitions,
    private readonly endings: ReservationEndings,
  ) {}

  @Interval('stay-reservation-expiry', RESERVATION_EXPIRY_TICK_MS)
  async tick(): Promise<void> {
    if (this.config.role === 'api' || this.running) {
      return;
    }
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('stay-reservation-expiry', async () => {
      const now = this.clock.now();
      const due = await BookingTables.bookings
        .createQueryBuilder(this.dataSource.manager, stayInventoryScope(), 'booking')
        .select('booking.id', 'id')
        .andWhere('booking.status = :requested', { requested: BookingStatus.Requested })
        .andWhere('booking.respondBy <= :now', { now })
        .orderBy('booking.respondBy', 'ASC')
        .addOrderBy('booking.id', 'ASC')
        .limit(BATCH)
        .getRawMany<{ id: string }>();
      let affected = 0;
      // One transaction a request: one answered or taken first is skipped,
      // not a reason to undo the others.
      for (const { id } of due) {
        const ended = await runWithConflictRetry(this.dataSource, async (manager) => {
          const booking = await this.transitions.find(manager, id, { lock: true });
          return booking ? this.endings.expire(manager, booking, now) : false;
        });
        if (ended) {
          affected += 1;
        }
      }
      return { examined: due.length, affected };
    });
  }
}
