import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  FeeReconciliationOutcome,
  FinanceAlertKind,
  PAGINATION_DEFAULT_LIMIT,
  type CursorPage,
  type FeeReconciliationItemListQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { canonicalDigest } from '@/common/idempotency/idempotency.service';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { decodeCursor, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { FinanceAlerts } from '@/modules/ledger/public';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
  type SettlementLine,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import { databaseRefusal } from './fee-support';

export type ReconciliationKind = 'payment' | 'chargeback';

/** What a provider event that moved no invoice came to (PAY-020). */
export type EventItemOutcome =
  | 'amount_mismatch'
  | 'invoice_already_paid'
  | 'invoice_void'
  | 'unmatched_dispute'
  | 'dispute_on_unpaid_invoice'
  | 'subscription_dispute';

export interface FeeReconciliationItemRow {
  readonly id: string;
  readonly origin: 'provider_event' | 'settlement';
  readonly outcome: FeeReconciliationOutcome;
  readonly kind: ReconciliationKind;
  readonly provider: string;
  readonly provider_event_id: string | null;
  readonly provider_reference: string | null;
  readonly invoice_id: string | null;
  readonly subscription_invoice_id: string | null;
  readonly settlement_date: string | null;
  readonly platform_amount_minor: string | null;
  readonly provider_amount_minor: string | null;
  readonly currency: string | null;
  readonly note: string;
  readonly found_at: Date;
  readonly resolved_at: Date | null;
  readonly resolved_by: string | null;
  readonly resolution_note: string | null;
  /** Whole days since it was found, as of the read. */
  readonly age_days: number;
}

const ITEM_COLUMNS = `i.id, i.origin, i.outcome, i.kind, i.provider, i.provider_event_id,
  i.provider_reference, i.invoice_id, i.subscription_invoice_id, to_char(i.settlement_date, 'YYYY-MM-DD') AS settlement_date,
  i.platform_amount_minor::text AS platform_amount_minor,
  i.provider_amount_minor::text AS provider_amount_minor, i.currency, i.note, i.found_at,
  r.resolved_at, r.resolved_by, r.note AS resolution_note,
  greatest(0, floor(extract(epoch FROM ($1::timestamptz - i.found_at)) / 86400))::int AS age_days`;

/**
 * The finance queue (PAY-020, PAY-052): money the platform cannot account
 * for by itself. Append-only. Each item is recorded once, however often the
 * event behind it is delivered or the run that found it is repeated.
 */
@Injectable()
export class FeeReconciliationQueue {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** A verified provider event that paid nothing, or a dispute with nothing to act on. */
  async fromEvent(
    manager: EntityManager,
    draft: {
      readonly outcome: EventItemOutcome;
      readonly kind: ReconciliationKind;
      readonly event: VerifiedPaymentEvent;
      readonly invoiceId: string | null;
      /** For a subscription's payment: its invoice, in place of `invoiceId`. */
      readonly subscriptionInvoiceId?: string | null;
      /** The invoice's total, when there is an invoice in the same currency. */
      readonly platformAmountMinor: number | null;
      readonly note: string;
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO fee_reconciliation_items
         (id, origin, outcome, kind, provider, provider_event_id, provider_reference, invoice_id,
          subscription_invoice_id, platform_amount_minor, provider_amount_minor, currency, note,
          found_at)
       VALUES ($1, 'provider_event', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (provider, provider_event_id) WHERE origin = 'provider_event' DO NOTHING`,
      [
        randomUUID(),
        draft.outcome,
        draft.kind,
        draft.event.provider,
        draft.event.id,
        draft.event.providerReference,
        draft.invoiceId,
        draft.subscriptionInvoiceId ?? null,
        draft.platformAmountMinor,
        draft.event.amountMinor,
        draft.event.currency,
        draft.note.slice(0, 500),
        this.clock.now(),
      ],
    );
  }
}

/** One line of a run, before it is stored. */
interface RunLine {
  readonly outcome: 'matched' | 'mismatched' | 'missing' | 'unexpected';
  readonly kind: ReconciliationKind;
  readonly providerEventId: string;
  readonly providerReference: string;
  readonly invoiceId: string | null;
  /**
   * Present only on a subscription payment's line, so a run over listing
   * fees alone has the digest it had before subscriptions existed.
   */
  readonly subscriptionInvoiceId?: string;
  readonly platformAmountMinor: number | null;
  readonly providerAmountMinor: number | null;
  readonly currency: string;
  readonly note: string;
}

interface PlatformMovement {
  readonly provider_event_id: string;
  readonly type: string;
  readonly provider_reference: string;
  readonly amount_minor: string;
  readonly currency: string;
  /** One of the two is set: a listing fee's invoice, or a subscription's. */
  readonly invoice_id: string | null;
  readonly subscription_invoice_id: string | null;
}

export interface FeeReconciliationRunRecord {
  readonly id: string;
  readonly provider: string;
  readonly settlementDate: string;
  readonly matched: number;
  readonly mismatched: number;
  readonly missing: number;
  readonly unexpected: number;
  readonly resultDigest: string;
  readonly ranAt: Date;
  readonly replayed: boolean;
}

export const RUN_ATTEMPTS = 3;

/**
 * Compares what the platform recorded moving on a settlement date with the
 * provider's settlement report for it (PAY-050): the provider's verified
 * captures and lost disputes, by the provider's id for each, against the
 * report's lines. Every line becomes an item: matched, mismatched (amount
 * or currency differ), missing (the platform's, not the report's), or
 * unexpected (the report's, not the platform's).
 *
 * Re-runnable with no side effects (PAY-051). The result's digest is over
 * its lines alone, so a run that finds what an earlier one found writes
 * nothing and returns the earlier run, marked `replayed`. A run that finds
 * something new is recorded beside the earlier one, and adds only the items
 * the earlier one did not have. Nothing here moves money or touches an
 * invoice: what a mismatch means is finance's to decide.
 */
@Injectable()
export class RunFeeReconciliationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, settlementDate: string): Promise<FeeReconciliationRunRecord> {
    this.authorization.ensure(subject, Action.FeeReconciliationRun, { type: 'platform_setting' });
    const today = this.clock.now().toISOString().slice(0, 10);
    if (settlementDate > today) {
      throw validationFailed([
        {
          field: 'settlementDate',
          rule: 'not_future',
          message: 'A settlement date that has not happened has nothing to reconcile.',
        },
      ]);
    }
    return this.run(settlementDate, subject.userId);
  }

  /** The scheduled run, as the system. */
  forSystem(settlementDate: string): Promise<FeeReconciliationRunRecord> {
    return this.run(settlementDate, null);
  }

  private async run(
    settlementDate: string,
    ranBy: string | null,
  ): Promise<FeeReconciliationRunRecord> {
    const report = await this.gateway.settlementReport(settlementDate);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.record(manager, settlementDate, report, ranBy),
        );
      } catch (error) {
        const lost =
          isRetryableConflict(error) ||
          databaseRefusal(error) === 'fee_reconciliation_runs_once_per_result';
        if (!lost || attempt === RUN_ATTEMPTS) throw refusingLostConflict(error);
      }
    }
  }

  private async record(
    manager: EntityManager,
    settlementDate: string,
    report: readonly SettlementLine[],
    ranBy: string | null,
  ): Promise<FeeReconciliationRunRecord> {
    const provider = this.gateway.provider;
    // The provider settles every payment it took for the platform: listing
    // fees and subscriptions alike, so both are compared, or a subscription
    // payment would read as money the platform never recorded.
    const platform = await manager.query<PlatformMovement[]>(
      `SELECT provider_event_id, type, provider_reference, amount_minor::text AS amount_minor,
              currency, invoice_id, NULL::uuid AS subscription_invoice_id
         FROM listing_fee_payment_events
        WHERE provider = $1
          AND type IN ('payment.succeeded', 'dispute.lost')
          AND occurred_at >= $2::date AND occurred_at < $2::date + 1
       UNION ALL
       SELECT provider_event_id, type, provider_reference, amount_minor::text AS amount_minor,
              currency, NULL::uuid AS invoice_id, invoice_id AS subscription_invoice_id
         FROM subscription_payment_events
        WHERE provider = $1
          AND type IN ('payment.succeeded', 'dispute.lost')
          AND occurred_at >= $2::date AND occurred_at < $2::date + 1
        ORDER BY provider_event_id`,
      [provider, settlementDate],
    );
    const lines = compare(platform, report);
    const counts = {
      matched: lines.filter((line) => line.outcome === 'matched').length,
      mismatched: lines.filter((line) => line.outcome === 'mismatched').length,
      missing: lines.filter((line) => line.outcome === 'missing').length,
      unexpected: lines.filter((line) => line.outcome === 'unexpected').length,
    };
    const resultDigest = canonicalDigest({ provider, settlementDate, lines });

    const [earlier] = await manager.query<
      Array<{
        id: string;
        ran_at: Date;
        matched: number;
        mismatched: number;
        missing: number;
        unexpected: number;
      }>
    >(
      `SELECT id, ran_at, matched, mismatched, missing, unexpected FROM fee_reconciliation_runs
        WHERE provider = $1 AND settlement_date = $2 AND result_digest = $3`,
      [provider, settlementDate, resultDigest],
    );
    if (earlier) {
      return {
        id: earlier.id,
        provider,
        settlementDate,
        matched: earlier.matched,
        mismatched: earlier.mismatched,
        missing: earlier.missing,
        unexpected: earlier.unexpected,
        resultDigest,
        ranAt: earlier.ran_at,
        replayed: true,
      };
    }

    const id = randomUUID();
    const now = this.clock.now();
    await manager.query(
      `INSERT INTO fee_reconciliation_runs
         (id, provider, settlement_date, result_digest, matched, mismatched, missing, unexpected,
          ran_at, ran_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        provider,
        settlementDate,
        resultDigest,
        counts.matched,
        counts.mismatched,
        counts.missing,
        counts.unexpected,
        now,
        ranBy,
      ],
    );
    for (const line of lines) {
      await manager.query(
        `INSERT INTO fee_reconciliation_items
           (id, origin, outcome, kind, provider, provider_event_id, provider_reference, invoice_id,
            subscription_invoice_id, settlement_date, run_id, platform_amount_minor,
            provider_amount_minor, currency, note, found_at)
         VALUES ($1, 'settlement', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (provider, settlement_date, kind, provider_event_id, outcome)
           WHERE origin = 'settlement' DO NOTHING`,
        [
          randomUUID(),
          line.outcome,
          line.kind,
          provider,
          line.providerEventId,
          line.providerReference,
          line.invoiceId,
          line.subscriptionInvoiceId ?? null,
          settlementDate,
          id,
          line.platformAmountMinor,
          line.providerAmountMinor,
          line.currency,
          line.note,
          now,
        ],
      );
    }
    await this.audit.record(
      {
        action: AuditAction.FeeReconciliationRun,
        actorType: ranBy === null ? 'system' : 'user',
        actorId: ranBy,
        targetType: 'fee_reconciliation_run',
        targetId: id,
        metadata: { provider, settlementDate, ...counts, resultDigest },
      },
      manager,
    );
    return {
      id,
      provider,
      settlementDate,
      ...counts,
      resultDigest,
      ranAt: now,
      replayed: false,
    };
  }
}

/** The lines of a run, in a fixed order, so equal results have equal digests. */
function compare(
  platform: readonly PlatformMovement[],
  report: readonly SettlementLine[],
): RunLine[] {
  const kindOf = (type: string): ReconciliationKind =>
    type === 'dispute.lost' ? 'chargeback' : 'payment';
  const reported = new Map(report.map((line) => [`${line.kind}:${line.transactionId}`, line]));
  const lines: RunLine[] = [];
  for (const movement of platform) {
    const kind = kindOf(movement.type);
    const key = `${kind}:${movement.provider_event_id}`;
    const line = reported.get(key);
    reported.delete(key);
    const platformAmountMinor = Number(movement.amount_minor);
    const subscription =
      movement.subscription_invoice_id === null
        ? {}
        : { subscriptionInvoiceId: movement.subscription_invoice_id };
    if (!line) {
      lines.push({
        outcome: 'missing',
        kind,
        providerEventId: movement.provider_event_id,
        providerReference: movement.provider_reference,
        invoiceId: movement.invoice_id,
        ...subscription,
        platformAmountMinor,
        providerAmountMinor: null,
        currency: movement.currency,
        note: 'Recorded by the platform and absent from the provider’s settlement report.',
      });
      continue;
    }
    const agrees = line.amountMinor === platformAmountMinor && line.currency === movement.currency;
    lines.push({
      outcome: agrees ? 'matched' : 'mismatched',
      kind,
      providerEventId: movement.provider_event_id,
      providerReference: movement.provider_reference,
      invoiceId: movement.invoice_id,
      ...subscription,
      platformAmountMinor,
      providerAmountMinor: line.amountMinor,
      currency: movement.currency,
      note: agrees
        ? 'The provider settled what the platform recorded.'
        : `The provider settled ${line.amountMinor} ${line.currency}; the platform recorded ${platformAmountMinor} ${movement.currency}.`,
    });
  }
  for (const line of reported.values()) {
    lines.push({
      outcome: 'unexpected',
      kind: line.kind,
      providerEventId: line.transactionId,
      providerReference: line.providerReference,
      invoiceId: null,
      platformAmountMinor: null,
      providerAmountMinor: line.amountMinor,
      currency: line.currency,
      note: 'In the provider’s settlement report and not recorded by the platform.',
    });
  }
  return lines.sort((a, b) =>
    `${a.kind}:${a.providerEventId}:${a.outcome}` < `${b.kind}:${b.providerEventId}:${b.outcome}`
      ? -1
      : 1,
  );
}

/** `GET /admin/fee-reconciliation-items`: the open queue by default, oldest first (PAY-052). */
@Injectable()
export class ListFeeReconciliationItemsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: FeeReconciliationItemListQuery,
  ): Promise<CursorPage<FeeReconciliationItemRow>> {
    this.authorization.ensure(subject, Action.FeeReconciliationRead, { type: 'platform_setting' });
    const limit = query.limit ?? PAGINATION_DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const open = query.open ?? true;
    const rows = await this.dataSource.query<FeeReconciliationItemRow[]>(
      `SELECT ${ITEM_COLUMNS}
         FROM fee_reconciliation_items i
         LEFT JOIN fee_reconciliation_resolutions r ON r.item_id = i.id
        WHERE ($2::boolean IS FALSE OR (i.outcome <> 'matched' AND r.id IS NULL))
          AND ($3::timestamptz IS NULL OR (i.found_at, i.id) > ($3::timestamptz, $4::uuid))
        ORDER BY i.found_at, i.id
        LIMIT $5`,
      [this.clock.now(), open, after?.at ?? null, after?.id ?? null, limit + 1],
    );
    return toCursorPage(
      rows,
      limit,
      (row) => ({ at: row.found_at, id: row.id }),
      (row) => row,
    );
  }
}

/**
 * `POST /admin/fee-reconciliation-items/{itemId}/resolutions` (PAY-052):
 * finance records what it found and did. The item is never edited; the
 * resolution sits beside it, once.
 */
@Injectable()
export class ResolveFeeReconciliationItemUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    itemId: string,
    note: string,
  ): Promise<FeeReconciliationItemRow> {
    this.authorization.ensure(subject, Action.FeeReconciliationResolve, {
      type: 'platform_setting',
    });
    try {
      return await this.dataSource.transaction(async (manager) => {
        const item = await itemById(manager, itemId, this.clock.now());
        if (!item) throw notFound('Reconciliation item');
        if (item.outcome === FeeReconciliationOutcome.Matched || item.resolved_at !== null) {
          throw notOpen();
        }
        await manager.query(
          `INSERT INTO fee_reconciliation_resolutions (id, item_id, resolved_by, resolved_at, note)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), itemId, subject.userId, this.clock.now(), note],
        );
        await this.audit.record(
          {
            action: AuditAction.FeeReconciliationItemResolved,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'fee_reconciliation_item',
            targetId: itemId,
            metadata: { outcome: item.outcome, kind: item.kind },
          },
          manager,
        );
        return (await itemById(manager, itemId, this.clock.now()))!;
      });
    } catch (error) {
      const refusal = databaseRefusal(error);
      if (
        refusal === 'fee_reconciliation_resolutions_once' ||
        refusal === 'fee_reconciliation_resolutions_open_item'
      ) {
        throw notOpen();
      }
      throw error;
    }
  }
}

function notOpen(): AppError {
  return new AppError(
    ErrorCode.RECONCILIATION_ITEM_NOT_OPEN,
    'The item is matched or already resolved.',
  );
}

async function itemById(
  manager: EntityManager,
  itemId: string,
  now: Date,
): Promise<FeeReconciliationItemRow | null> {
  const [row] = await manager.query<FeeReconciliationItemRow[]>(
    `SELECT ${ITEM_COLUMNS}
       FROM fee_reconciliation_items i
       LEFT JOIN fee_reconciliation_resolutions r ON r.item_id = i.id
      WHERE i.id = $2`,
    [now, itemId],
  );
  return row ?? null;
}

/** How often the jobs look; each decides for itself whether it is due. */
const TICK_MS = 60_000;
const AGEING_BATCH = 200;

/**
 * Reconciles yesterday, UTC, once a day as the system (PAY-050), and raises
 * a finance alert for each open item older than
 * `FEE_RECONCILIATION_ALERT_DAYS` (PAY-052), once per item.
 */
@Injectable()
export class FeeReconciliationJob {
  private readonly logger = new Logger(FeeReconciliationJob.name);
  private running = false;
  private lastDay: string | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly reconcile: RunFeeReconciliationUseCase,
    private readonly alerts: FinanceAlerts,
  ) {}

  @Interval('fee-reconciliation', TICK_MS)
  async tick(): Promise<void> {
    const today = this.clock.now().toISOString().slice(0, 10);
    if (this.config.role === 'api' || this.running || this.lastDay === today) return;
    this.running = true;
    try {
      await this.run();
      this.lastDay = today;
    } catch (error) {
      this.logger.error(`Fee reconciliation failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('fee-reconciliation', async () => {
      const yesterday = new Date(this.clock.nowMs() - 86_400_000).toISOString().slice(0, 10);
      const result = await this.reconcile.forSystem(yesterday);
      const aged = await this.raiseAged();
      return {
        examined: result.matched + result.mismatched + result.missing + result.unexpected,
        affected: aged,
      };
    });
  }

  /** One alert per open item older than the configured days. Returns how many were raised. */
  async raiseAged(): Promise<number> {
    const days = this.config.fees.reconciliationAlertDays;
    const cutoff = new Date(this.clock.nowMs() - days * 86_400_000);
    const rows = await this.dataSource.query<
      Array<{ id: string; outcome: string; kind: string; found_at: Date }>
    >(
      `SELECT i.id, i.outcome, i.kind, i.found_at
         FROM fee_reconciliation_items i
        WHERE i.outcome <> 'matched' AND i.found_at <= $1
          AND NOT EXISTS (SELECT 1 FROM fee_reconciliation_resolutions r WHERE r.item_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM finance_alerts a
                           WHERE a.dedupe_key = 'fee_reconciliation_item_aged:' || i.id::text)
        ORDER BY i.found_at, i.id
        LIMIT $2`,
      [cutoff, AGEING_BATCH],
    );
    let raised = 0;
    for (const row of rows) {
      const result = await this.alerts.raise(this.dataSource.manager, {
        kind: FinanceAlertKind.ReconciliationItemAged,
        subjectType: 'fee_reconciliation_item',
        subjectId: row.id,
        dedupeKey: `fee_reconciliation_item_aged:${row.id}`,
        summary: `A ${row.kind} reconciliation item (${row.outcome}) has been open for more than ${days} days.`,
        details: { outcome: row.outcome, kind: row.kind, foundAt: row.found_at.toISOString() },
      });
      if (result.raised) raised += 1;
    }
    return raised;
  }
}
