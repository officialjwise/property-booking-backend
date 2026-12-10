import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { JobRuns } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Refunds } from './refunds';

/** Submits every refund that is due, once a minute, on worker nodes (PAY-035). */
@Injectable()
export class RefundSubmissionJob {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly refunds: Refunds,
    private readonly runs: JobRuns,
  ) {}

  @Interval('refund-submission', 60_000)
  async tick(): Promise<void> {
    if (this.config.role !== 'api' && this.config.features.payments) {
      await this.run();
    }
  }

  run() {
    return this.runs.record('refund-submission', () => this.refunds.submitDue());
  }
}
