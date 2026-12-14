import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode, ListingWithdrawalCause } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { ListingConditionProviders, ListingLifecycle } from '@/modules/listings/public';
import { IssueListingFeeInvoiceUseCase } from './fee-invoice.use-cases';
import { databaseRefusal } from './fee-support';

/** Refusals that mean a listing is not this run's to bill after all. */
const LEFT_FOR_THE_NEXT_RUN: ReadonlySet<ErrorCode> = new Set([
  ErrorCode.LISTING_FEE_INVOICE_OPEN,
  ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
  ErrorCode.LISTING_FEE_NOT_SCHEDULED,
]);

/** How often the jobs look; each decides for itself whether it is due. */
const TICK_MS = 60_000;

/**
 * A listing's fee standing at an instant, as the database computes it
 * (`pmtp_listing_fee_standing`), so the gate, the public read, the jobs and
 * the triggers cannot disagree:
 *
 * - `not_owed`: no fee is in force for its intent (FEE-018: the listing's
 *   price currency plays no part);
 * - `paid`: a paid period covers the present, in its property's calendar;
 * - `response_window`: published before the first fee for its intent took
 *   effect, and within that fee's first period, unless a fee payment of its
 *   was charged back (FEE-019);
 * - `unpaid`: none of these. A charged-back period covers nothing from the
 *   day it was charged back.
 */
export type FeeStandingValue = 'not_owed' | 'paid' | 'response_window' | 'unpaid';

const IN_STANDING: readonly FeeStandingValue[] = ['not_owed', 'paid', 'response_window'];

/**
 * FEE-010, INV-D8: answers the publish gate's fee condition and every public
 * read's, for the listings module, which cannot import this one.
 */
@Injectable()
export class ListingFeeStanding implements OnModuleInit {
  constructor(private readonly conditions: ListingConditionProviders) {}

  onModuleInit(): void {
    this.conditions.provideFeeStanding((manager, listingIds, at) =>
      this.inStanding(manager, listingIds, at),
    );
  }

  async of(manager: EntityManager, listingId: string, at: Date): Promise<FeeStandingValue | null> {
    const [row] = await manager.query<Array<{ standing: FeeStandingValue | null }>>(
      `SELECT pmtp_listing_fee_standing($1, $2) AS standing`,
      [listingId, at],
    );
    return row?.standing ?? null;
  }

  async inStanding(
    manager: EntityManager,
    listingIds: readonly string[],
    at: Date,
  ): Promise<ReadonlySet<string>> {
    const rows = await manager.query<Array<{ id: string }>>(
      `SELECT id FROM unnest($1::uuid[]) AS id
        WHERE pmtp_listing_fee_standing(id, $2) = ANY($3::text[])`,
      [[...new Set(listingIds)], at, IN_STANDING],
    );
    return new Set(rows.map((row) => row.id));
  }
}

/** Whether the scheduled jobs may run in this process now. */
function workerDue(config: AppConfig): boolean {
  return config.role !== 'api';
}

/**
 * FEE-011, FEE-012, INV-D8: withdraws each published listing whose fee has
 * lapsed, through the publish gate's withdrawal path, with the cause
 * `fee_lapsed` and the organization told. A listing whose next period was
 * paid before the current one ended never lapses: its standing is `paid`
 * from the first day of that period, so it is never off the public surface.
 *
 * Each listing is withdrawn in its own transaction. A renewal that commits
 * after this job read the listing as unpaid, and before it wrote, is caught
 * by the database (`listings_fee_lapse_only_when_unpaid`) and the listing
 * stays published. Every run is recorded.
 */
@Injectable()
export class ListingFeeLapseJob {
  private readonly logger = new Logger(ListingFeeLapseJob.name);
  private running = false;
  private lastStartedAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly lifecycle: ListingLifecycle,
    private readonly standing: ListingFeeStanding,
  ) {}

  @Interval('listing-fee-lapse', TICK_MS)
  async tick(): Promise<void> {
    const every = this.config.catalogue.eligibilitySweepMinutes * 60_000;
    if (
      !workerDue(this.config) ||
      this.running ||
      this.clock.nowMs() - this.lastStartedAt < every
    ) {
      return;
    }
    this.running = true;
    this.lastStartedAt = this.clock.nowMs();
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  /**
   * Walks every lapsed listing a page at a time, by a cursor on its id. One
   * run reaches them all: until phase 7 slice 7 it read one page a run, and
   * a lapsed listing past it waited for a later run.
   */
  run(): Promise<JobRunRecord> {
    return this.runs.record('listing-fee-lapse', async (runId) => {
      const now = this.clock.now();
      const pageSize = this.config.catalogue.jobBatch;
      let after: string | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const due: Array<{ listing_id: string }> = await this.dataSource.query(
          `SELECT listing_id FROM pmtp_listings_fee_lapsed($1, $2, $3)`,
          [now, after, pageSize],
        );
        examined += due.length;
        for (const { listing_id: listingId } of due) {
          if (await this.lapse(listingId, runId, now)) affected += 1;
        }
        const last = due[due.length - 1];
        if (due.length < pageSize || !last) break;
        after = last.listing_id;
      }
      return { examined, affected };
    });
  }

  private async lapse(listingId: string, runId: string, now: Date): Promise<boolean> {
    try {
      return await this.dataSource.transaction('READ COMMITTED', (manager) =>
        this.lifecycle.withdrawPublished(
          manager,
          listingId,
          {
            cause: ListingWithdrawalCause.FeeLapsed,
            reason:
              'The listing fee is owed and no paid period covers today. Pay its invoice, then publish it again.',
            actorId: null,
            sourceEventId: lapseEventId(runId, listingId),
          },
          async (locked) => (await this.standing.of(locked, listingId, now)) === 'unpaid',
        ),
      );
    } catch (error) {
      if (databaseRefusal(error) === 'listings_fee_lapse_only_when_unpaid') {
        // Renewed between this run's reading and its write: it stays published.
        this.logger.log(`Listing ${listingId} was renewed as its fee lapsed; left published.`);
        return false;
      }
      throw error;
    }
  }
}

/**
 * ADR-0010, settled 2026-12-13: the first fee for an intent
 * starts the invoicing of the listings already published under it. This
 * issues each one, in its response window and with no unpaid invoice, the
 * invoice for its next period, as the system. It never withdraws anything:
 * that is the lapse job's, once the window has ended unpaid.
 *
 * Invoicing needs `FEATURE_PAYMENTS`. With it off and a listing to bill,
 * the run fails and is recorded as failed, rather than skipping in silence.
 */
@Injectable()
export class ListingFeeBillingJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly invoices: IssueListingFeeInvoiceUseCase,
  ) {}

  @Interval('listing-fee-billing', TICK_MS)
  async tick(): Promise<void> {
    if (!workerDue(this.config) || this.running) {
      return;
    }
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  /**
   * Walks every listing due an invoice a page at a time, by a cursor on its
   * id. Until phase 7 slice 7 it read one page a run, and a listing it could
   * not invoice stayed at the head of that page, so past one page of those
   * nothing behind them was ever invoiced.
   */
  run(): Promise<JobRunRecord> {
    return this.runs.record('listing-fee-billing', async () => {
      const now = this.clock.now();
      const pageSize = this.config.catalogue.jobBatch;
      let after: string | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const due: Array<{ listing_id: string; fees_begin: Date }> = await this.dataSource.query(
          `SELECT listing_id, fees_begin FROM pmtp_listings_fee_uninvoiced($1, $2, $3)`,
          [now, after, pageSize],
        );
        examined += due.length;
        for (const { listing_id: listingId, fees_begin: begins } of due) {
          try {
            const { replayed } = await this.invoices.issueForSystem(
              listingId,
              `fee-billing:${listingId}:${new Date(begins).toISOString()}`,
            );
            if (!replayed) affected += 1;
          } catch (error) {
            // Its organization invoiced it first, or it changed under this run:
            // the next run looks again. Collection switched off is not skipped.
            if (error instanceof AppError && LEFT_FOR_THE_NEXT_RUN.has(error.code)) continue;
            throw error;
          }
        }
        const last = due[due.length - 1];
        if (due.length < pageSize || !last) break;
        after = last.listing_id;
      }
      return { examined, affected };
    });
  }
}

/**
 * One notice per listing per run of the lapse job: a UUID derived from both,
 * the same every time, as the listings module derives its notices' ids.
 */
function lapseEventId(runId: string, listingId: string): string {
  const hex = createHash('sha256')
    .update(['listing-fee-lapse', runId, listingId].join('\u0000'), 'utf8')
    .digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
