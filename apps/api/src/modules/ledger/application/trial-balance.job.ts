import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { FinanceAlertKind } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { FinanceAlerts } from './finance-alerts';
import { LedgerQueries } from './ledger-queries';

/** How often the books are checked. */
const TRIAL_BALANCE_TICK_MS = 60 * 60 * 1_000;

/**
 * PAY-031, INV-B6: proves the books balance, on a schedule, and raises an
 * alert on anything that does not: a posting whose lines do not sum to zero
 * or are not the lines it declared, or a currency whose whole ledger does
 * not sum to zero. Every run is recorded, clean or not.
 *
 * The database refuses an unbalanced posting at commit, so this job finds
 * nothing while that guard stands. It is the second line: the one that
 * notices if the first is ever removed, bypassed or broken.
 */
@Injectable()
export class TrialBalanceJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly queries: LedgerQueries,
    private readonly alerts: FinanceAlerts,
  ) {}

  @Interval('ledger-trial-balance', TRIAL_BALANCE_TICK_MS)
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
    return this.runs.record('ledger-trial-balance', async (runId) => {
      const examined = await this.queries.postingCount();
      let affected = 0;
      for (const defect of await this.queries.postingDefects()) {
        const raised = await this.alerts.raise(this.dataSource.manager, {
          kind: FinanceAlertKind.LedgerImbalance,
          subjectType: 'ledger_posting',
          subjectId: defect.postingId,
          dedupeKey: `ledger_imbalance:posting:${defect.postingId}`,
          summary:
            `Posting ${defect.postingId} (${defect.currency}) has ${defect.foundLines} of the ` +
            `${defect.declaredLines} lines it declared, summing to ${defect.total}`,
          details: {
            currency: defect.currency,
            declaredLines: defect.declaredLines,
            foundLines: defect.foundLines,
            total: defect.total.toString(),
            runId,
          },
        });
        affected += raised.raised ? 1 : 0;
      }
      for (const defect of await this.queries.currencyDefects()) {
        const raised = await this.alerts.raise(this.dataSource.manager, {
          kind: FinanceAlertKind.LedgerImbalance,
          subjectType: 'currency',
          subjectId: defect.currency,
          dedupeKey: `ledger_imbalance:currency:${defect.currency}:${defect.total}`,
          summary: `The ${defect.currency} ledger does not sum to zero: debits exceed credits by ${defect.total}`,
          details: { currency: defect.currency, total: defect.total.toString(), runId },
        });
        affected += raised.raised ? 1 : 0;
      }
      return { examined, affected };
    });
  }
}
