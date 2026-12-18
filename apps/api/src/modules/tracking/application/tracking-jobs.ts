import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, TrackingSessionStatus } from '@officialjwise/property-booking-contracts';
import { DataSource, In, IsNull } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { PlatformSettings } from '@/modules/settings/public';
import { OPEN_SESSION_STATUSES } from '../domain/tracking-rules';
import { TrackingSamples } from '../infrastructure/tracking-store';
import { TrackingTables } from '../infrastructure/tracking-tables';
import { TrackingSessions } from './tracking-support';

/** How often the jobs look; how often they run is `TRACKING_SWEEP_SECONDS`. */
const TRACKING_JOB_TICK_MS = 5_000;
const BATCH = 200;

/**
 * A job that runs on worker nodes, at most once per `TRACKING_SWEEP_SECONDS`.
 * It runs whether or not `FEATURE_LIVE_TRACKING` is on: switching the
 * feature off stops new positions arriving, never the ending of sessions or
 * the deletion of positions already held (TRK-037, INV-C9).
 */
abstract class ThrottledJob {
  private running = false;
  private lastStartedAt = Number.NEGATIVE_INFINITY;

  protected constructor(
    protected readonly clock: Clock,
    protected readonly config: AppConfig,
  ) {}

  protected async throttled(run: () => Promise<JobRunRecord>): Promise<void> {
    if (
      this.config.role === 'api' ||
      this.running ||
      this.clock.nowMs() - this.lastStartedAt < this.config.tracking.sweepSeconds * 1000
    ) {
      return;
    }
    this.running = true;
    this.lastStartedAt = this.clock.nowMs();
    try {
      await run();
    } finally {
      this.running = false;
    }
  }
}

/**
 * TRK-020, INV-C2: a session ends at its expiry with no client action. Every
 * other cause ends a session in the transaction that caused it; expiry needs
 * no write to happen, so this finds what has passed its time and ends it,
 * each in its own transaction, telling every node's streams.
 */
@Injectable()
export class TrackingExpirySweepJob extends ThrottledJob {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly runs: JobRuns,
    private readonly sessions: TrackingSessions,
  ) {
    super(clock, config);
  }

  @Interval('tracking-expiry-sweep', TRACKING_JOB_TICK_MS)
  async tick(): Promise<void> {
    await this.throttled(() => this.run());
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('tracking-expiry-sweep', async () => {
      const now = this.clock.now();
      const due = await this.dataSource.transaction((manager) =>
        TrackingTables.sessions
          .createQueryBuilder(manager, OrganizationScope.forSystem('scheduled-sweep'), 'session')
          .andWhere('session.status IN (:...open)', { open: OPEN_SESSION_STATUSES })
          .andWhere('session.expiresAt <= :now', { now })
          .orderBy('session.expiresAt', 'ASC')
          .limit(BATCH)
          .getMany(),
      );
      let ended = 0;
      for (const session of due) {
        const cause = await this.dataSource.transaction((manager) =>
          this.sessions.endIfDue(manager, session.id, now),
        );
        if (cause !== null) {
          ended += 1;
        }
      }
      return { examined: due.length, affected: ended };
    });
  }
}

/**
 * TRK-037 to TRK-039, INV-C9: raw positions are deleted for good once the
 * retention period after a session ends has passed, and the deletion is
 * recorded with its count, on the session and in the audit log. What is
 * kept holds no location: that the session existed, its parties, how it
 * ended, and the access log of who saw a position when.
 */
@Injectable()
export class TrackingSamplePurgeJob extends ThrottledJob {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly runs: JobRuns,
    private readonly samples: TrackingSamples,
    private readonly audit: AuditService,
    private readonly settings: PlatformSettings,
  ) {
    super(clock, config);
  }

  @Interval('tracking-sample-purge', TRACKING_JOB_TICK_MS)
  async tick(): Promise<void> {
    await this.throttled(() => this.run());
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('tracking-sample-purge', async () => {
      const now = this.clock.now();
      // TRK-037: the retention in force at this run (ADM-028), 24 hours at most.
      const retentionHours = await this.settings.wholeNumber('tracking.raw_retention_hours');
      const cutoff = new Date(now.getTime() - retentionHours * 3_600_000);
      const scope = OrganizationScope.forSystem('scheduled-sweep');
      const due = await this.dataSource.transaction((manager) =>
        TrackingTables.sessions
          .createQueryBuilder(manager, scope, 'session')
          .andWhere('session.samplesPurgedAt IS NULL')
          .andWhere(
            `((session.status = :terminated AND session.terminatedAt <= :cutoff)
              OR (session.status = :declined AND session.declinedAt <= :cutoff))`,
            {
              terminated: TrackingSessionStatus.Terminated,
              declined: TrackingSessionStatus.Declined,
              cutoff,
            },
          )
          .orderBy('session.updatedAt', 'ASC')
          .limit(BATCH)
          .getMany(),
      );
      let purged = 0;
      for (const candidate of due) {
        purged += await this.dataSource.transaction(async (manager) => {
          const session = await TrackingTables.sessions.findOne(
            manager,
            scope,
            {
              id: candidate.id,
              samplesPurgedAt: IsNull(),
              status: In([TrackingSessionStatus.Terminated, TrackingSessionStatus.Declined]),
            },
            { lock: 'pessimistic_write' },
          );
          if (!session) {
            return 0;
          }
          const count = await this.samples.purge(manager, session.id);
          await TrackingTables.sessions.update(
            manager,
            scope,
            { id: session.id },
            { samplesPurgedAt: now, samplesPurgedCount: count, updatedAt: now },
          );
          await this.audit.record(
            {
              action: AuditAction.TrackingSamplesPurged,
              actorType: 'system',
              actorId: null,
              organizationId: session.organizationId,
              targetType: 'tracking_session',
              targetId: session.id,
              metadata: { samplesDeleted: count, viewingId: session.viewingId },
            },
            manager,
          );
          return count;
        });
      }
      return { examined: due.length, affected: purged };
    });
  }
}
