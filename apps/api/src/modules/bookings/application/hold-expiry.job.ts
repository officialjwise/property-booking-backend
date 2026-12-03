import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { HoldStatus } from '@officialjwise/property-booking-contracts';
import { DataSource, LessThanOrEqual } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runWithConflictRetry } from '@/common/database/transaction';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { StayHoldEntity } from '../infrastructure/booking.entities';
import { HoldEndings } from './booking-support';

/** How often the reaper looks for holds that have lapsed. */
const HOLD_EXPIRY_TICK_MS = 15_000;
const BATCH = 200;

/**
 * BOOK-012: ends holds that have lapsed, gives their nights back, and
 * cancels any booking still waiting on one for its payment. Every run is
 * recorded.
 *
 * The reaper is tidiness, never correctness (INV-A5). A request that wants
 * a lapsed hold's nights ends that hold itself first, and a payment for a
 * lapsed hold confirms nothing, so a reaper that is late, stalled or never
 * runs blocks no inventory and sells nothing twice.
 */
@Injectable()
export class HoldExpiryJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly holds: HoldEndings,
  ) {}

  @Interval('stay-hold-expiry', HOLD_EXPIRY_TICK_MS)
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
    return this.runs.record('stay-hold-expiry', async () => {
      const now = this.clock.now();
      const due = await this.dataSource.getRepository(StayHoldEntity).find({
        select: { id: true },
        where: { status: HoldStatus.Active, expiresAt: LessThanOrEqual(now) },
        order: { expiresAt: 'ASC', id: 'ASC' },
        take: BATCH,
      });
      let affected = 0;
      // One transaction a hold: a hold a request ends first is skipped, not
      // a reason to undo the others.
      for (const { id } of due) {
        const ended = await runWithConflictRetry(this.dataSource, async (manager) => {
          const hold = await manager
            .getRepository(StayHoldEntity)
            .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
          if (!hold || hold.status !== HoldStatus.Active) {
            return false;
          }
          return this.holds.end(manager, hold, HoldStatus.Expired, now);
        });
        if (ended) {
          affected += 1;
        }
      }
      return { examined: due.length, affected };
    });
  }
}
