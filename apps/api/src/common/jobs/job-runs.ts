import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '../clock/clock';

export interface JobCounts {
  readonly examined: number;
  readonly affected: number;
}

export interface JobRunRecord extends JobCounts {
  readonly id: string;
  readonly job: string;
  readonly outcome: 'succeeded' | 'failed';
  readonly startedAt: Date;
  readonly finishedAt: Date;
}

/**
 * Records every run of a scheduled job in `job_runs`, with what it examined
 * and changed, whether it succeeded or not. A job that stops running, or
 * keeps failing, then shows up as a gap or a row of failures rather than as
 * silence: an expiry that was never detected is the failure INV-D names
 * ("a stale mandate left in force because a scheduled job failed quietly").
 */
@Injectable()
export class JobRuns {
  private readonly logger = new Logger(JobRuns.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Runs `work`, recording the run around it. The run's id is passed in, for rows that cite it. */
  async record(job: string, work: (runId: string) => Promise<JobCounts>): Promise<JobRunRecord> {
    const startedAt = this.clock.now();
    // A CTE ending in SELECT, so the driver returns plain rows.
    const [started] = await this.dataSource.query<Array<{ id: string }>>(
      `WITH started AS (INSERT INTO job_runs (job, started_at) VALUES ($1, $2) RETURNING id)
       SELECT id FROM started`,
      [job, startedAt],
    );
    const id = started!.id;
    try {
      const counts = await work(id);
      const finishedAt = this.clock.now();
      await this.dataSource.query(
        `UPDATE job_runs SET outcome = 'succeeded', finished_at = $2, examined = $3, affected = $4
          WHERE id = $1`,
        [id, finishedAt, counts.examined, counts.affected],
      );
      return { id, job, outcome: 'succeeded', startedAt, finishedAt, ...counts };
    } catch (error) {
      const finishedAt = this.clock.now();
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Job ${job} run ${id} failed: ${message}`);
      await this.dataSource.query(
        `UPDATE job_runs SET outcome = 'failed', finished_at = $2, error = $3 WHERE id = $1`,
        [id, finishedAt, message.slice(0, 2_000)],
      );
      return { id, job, outcome: 'failed', startedAt, finishedAt, examined: 0, affected: 0 };
    }
  }
}
