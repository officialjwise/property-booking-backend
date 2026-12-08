import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { JobRuns } from '@/common/jobs/job-runs';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../domain/payment-gateway';
import { PaymentInbox } from './payment-inbox';

@Injectable()
export class PaymentPollJob {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly inbox: PaymentInbox,
    private readonly runs: JobRuns,
  ) {}

  @Interval('payment-poll', 60_000)
  async tick(): Promise<void> {
    if (this.config.role !== 'api' && this.config.features.payments) await this.run();
  }
  run() {
    return this.runs.record('payment-poll', async () => {
      const reports = await this.gateway.missedDeliveries(100);
      let affected = 0;
      for (const report of reports) {
        const receipt = await this.inbox.accept(report.raw, report.signature);
        if (!receipt.duplicate) affected++;
      }
      return { examined: reports.length, affected };
    });
  }
}
