import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { OrganizationNoticeKind } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import {
  OutboxHandlerRegistry,
  OutboxService,
  type OutboxEventEntity,
} from '@/modules/outbox/public';
import { FeeCollectionPauses } from './fee-collection-pauses';
import { FeeEvent, type FeeEventPayload } from './fee-events';

const NOTICES: Record<
  FeeEvent,
  { kind: OrganizationNoticeKind; reason: (payload: FeeEventPayload) => string }
> = {
  [FeeEvent.InvoiceIssued]: {
    kind: OrganizationNoticeKind.ListingFeeInvoiceIssued,
    reason: (p) =>
      `A listing fee invoice of ${p.totalAmountMinor ?? 0} ${p.currency ?? ''} (minor units) was issued for ${p.periodStart} to ${p.periodEnd}.`,
  },
  [FeeEvent.InvoicePaid]: {
    kind: OrganizationNoticeKind.ListingFeeInvoicePaid,
    reason: (p) =>
      `The listing fee for ${p.periodStart} to ${p.periodEnd} was paid. Its receipt is ready.`,
  },
  [FeeEvent.PeriodEnding]: {
    kind: OrganizationNoticeKind.ListingFeePeriodEnding,
    reason: (p) => periodEndingReason(p),
  },
  [FeeEvent.ChargedBack]: {
    kind: OrganizationNoticeKind.ListingFeeChargedBack,
    reason: (p) =>
      `The payment of the listing fee for ${p.periodStart} to ${p.periodEnd} was charged back. Its period ended on ${p.endsOn ?? p.periodStart}; the listing is withdrawn until it is paid again.`,
  },
};

/**
 * A reminder of a period's end. Where fee collection being off moved the
 * lapse past that end, it says until when the listing stays published.
 */
function periodEndingReason(p: FeeEventPayload): string {
  const endsOn = p.endsOn ?? p.periodEnd;
  if (!p.lapsesAt) {
    return `The listing’s paid period ends on ${endsOn} and nothing is paid after it. Pay the next period to keep it published.`;
  }
  if (p.periodEnded) {
    return `The listing’s paid period ended on ${endsOn} and nothing is paid after it. Fee collection was off, so the listing stays published until ${p.lapsesAt}. Pay the next period to keep it published.`;
  }
  return `The listing’s paid period ends on ${endsOn} and nothing is paid after it. Fee collection was off for part of the month before it, so the listing stays published until ${p.lapsesAt}. Pay the next period to keep it published.`;
}

/**
 * Fee notices to the listing organization (MSG-012 to MSG-020, reread for
 * fees): an invoice issued, paid, a period about to end with nothing after
 * it, and a chargeback. A lapse is told by the listings module's
 * `listing_withdrawn` notice, with the cause `fee_lapsed`. Each is written
 * once per outbox event, however often it is delivered.
 */
@Injectable()
export class ListingFeeNoticeHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    for (const eventType of Object.values(FeeEvent)) {
      this.registry.register(eventType, (event) => this.handle(eventType, event));
    }
  }

  async handle(eventType: FeeEvent, event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as FeeEventPayload;
    const notice = NOTICES[eventType];
    await this.dataSource.transaction(async (manager) => {
      await this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: notice.kind,
        reason: notice.reason(payload),
        reference: { type: 'listing', id: payload.listingId },
        details: {
          invoiceId: payload.invoiceId,
          periodStart: payload.periodStart,
          periodEnd: payload.periodEnd,
          ...(payload.endsOn ? { endsOn: payload.endsOn } : {}),
          ...(payload.lapsesAt ? { lapsesAt: payload.lapsesAt } : {}),
        },
        sourceEventId: event.id,
      });
    });
  }
}

const TICK_MS = 60_000;
const BATCH = 200;

/** A period `pmtp_listing_fee_periods_ending` found due a reminder. */
interface DuePeriod {
  readonly period_id: string;
  readonly listing_id: string;
  readonly organization_id: string;
  readonly invoice_id: string;
  readonly ends_on: string;
  /** When the listing lapses unless the next period is paid. */
  readonly lapses_at: Date;
  /** Whether the period has ended: the listing is overdue. */
  readonly ended: boolean;
  /** Whether fee collection being off moved the lapse past the period's end. */
  readonly deferred: boolean;
}

/**
 * Reminds the organization, once per period, when a published listing's
 * paid period ends within `LISTING_FEE_REMINDER_DAYS` and nothing is paid
 * after it. The reminder's row and its outbox event are written together,
 * so a period is reminded once however often the job runs.
 *
 * Settled later on 2026-12-15, as the subscription billing job writes no
 * dunning step while fee collection is off: each run first records whether
 * collection is on, and while it is off reminds nobody, since nothing can
 * be paid. The days are counted to the listing's lapse by the clock, which
 * stops while collection is off, so a lapse moved later is reminded later,
 * and a listing whose period ended while collection was off is reminded
 * once it resumes, with the instant it lapses.
 */
@Injectable()
export class ListingFeeReminderJob {
  private running = false;
  private lastStartedAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly outbox: OutboxService,
    private readonly pauses: FeeCollectionPauses,
  ) {}

  @Interval('listing-fee-reminders', TICK_MS)
  async tick(): Promise<void> {
    const every = this.config.catalogue.eligibilitySweepMinutes * 60_000;
    if (
      this.config.role === 'api' ||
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

  run(): Promise<JobRunRecord> {
    return this.runs.record('listing-fee-reminders', async () => {
      const now = this.clock.now();
      const collecting = this.config.features.payments;
      await this.pauses.observe(this.dataSource.manager, collecting, now);
      if (!collecting) return { examined: 0, affected: 0 };
      let examined = 0;
      let affected = 0;
      // Each reminder takes its period out of the next page, so the loop
      // walks every due period, however many there are.
      for (;;) {
        const due = await this.dataSource.query<DuePeriod[]>(
          `SELECT period_id, listing_id, organization_id, invoice_id,
                  to_char(ends_on, 'YYYY-MM-DD') AS ends_on, lapses_at, ended,
                  lapses_at > (ends_on::timestamp AT TIME ZONE time_zone) AS deferred
             FROM pmtp_listing_fee_periods_ending($1, $2, $3)`,
          [now, this.config.fees.reminderDays, BATCH],
        );
        examined += due.length;
        for (const period of due) {
          if (await this.remind(period, now)) affected += 1;
        }
        if (due.length < BATCH) break;
      }
      return { examined, affected };
    });
  }

  private remind(period: DuePeriod, now: Date): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const inserted = await manager.query<unknown[]>(
        `INSERT INTO listing_fee_reminders (period_id, sent_at) VALUES ($1, $2)
         ON CONFLICT (period_id) DO NOTHING RETURNING period_id`,
        [period.period_id, now],
      );
      if (inserted.length === 0) return false;
      const [range] = await manager.query<Array<{ start: string; end: string }>>(
        `SELECT to_char(lower(period), 'YYYY-MM-DD') AS start,
                to_char(upper(period), 'YYYY-MM-DD') AS end
           FROM listing_fee_periods WHERE id = $1`,
        [period.period_id],
      );
      const payload: FeeEventPayload = {
        organizationId: period.organization_id,
        listingId: period.listing_id,
        invoiceId: period.invoice_id,
        periodStart: range!.start,
        periodEnd: range!.end,
        endsOn: period.ends_on,
        ...(period.deferred
          ? { lapsesAt: period.lapses_at.toISOString(), periodEnded: period.ended }
          : {}),
      };
      await this.outbox.publish(
        {
          aggregateType: 'listing_fee_period',
          aggregateId: period.period_id,
          eventType: FeeEvent.PeriodEnding,
          payload: { ...payload },
        },
        manager,
      );
      return true;
    });
  }
}
