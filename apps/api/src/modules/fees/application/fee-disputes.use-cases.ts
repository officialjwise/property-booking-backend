import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  FinanceAlertKind,
  LedgerPostingKind,
  ListingFeeDisputeStatus,
  ListingFeeInvoiceStatus,
  PAGINATION_DEFAULT_LIMIT,
  asIsoDate,
  asIsoDateTime,
  type CursorPage,
  type ListingFeeDisputeEvidenceView,
  type ListingFeeDisputeListQuery,
  type SandboxListingFeeDisputeRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { canonicalDigest } from '@/common/idempotency/idempotency.service';
import { decodeCursor, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { FinanceAlerts, Ledger, LedgerQueries } from '@/modules/ledger/public';
import { OutboxService } from '@/modules/outbox/public';
import {
  PAYMENT_GATEWAY,
  PaymentEventRouter,
  PaymentInbox,
  SANDBOX_PROVIDER,
  SandboxPaymentGateway,
  type PaymentGateway,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import { localDateIn } from '../domain/fee-rules';
import { FeeTables } from '../infrastructure/fee-tables';
import {
  ListingFeePaymentEventEntity,
  type ListingFeeInvoiceEntity,
} from '../infrastructure/fee.entities';
import { FeeEvent, type FeeEventPayload } from './fee-events';
import { FeeReconciliationQueue } from './fee-reconciliation.use-cases';
import {
  anyInvoice,
  databaseRefusal,
  ensureFeeCollectionEnabled,
  invoiceSource,
} from './fee-support';
import { isSubscriptionReference } from './subscriptions/subscription-support';
import { money, presentInvoice } from './fee-views';

export interface ListingFeeDisputeRow {
  readonly id: string;
  readonly invoice_id: string;
  readonly provider: string;
  readonly provider_reference: string;
  readonly status: ListingFeeDisputeStatus;
  readonly amount_minor: string;
  readonly currency: string;
  readonly opened_at: Date;
  readonly evidence: Omit<ListingFeeDisputeEvidenceView, 'digest'> | null;
  readonly evidence_digest: string | null;
  readonly evidence_submitted_at: Date | null;
  readonly decided_at: Date | null;
  readonly chargeback_ends_on: string | null;
  readonly charged_back_at: Date | null;
}

/** A dispute with what it needs to be shown: its invoice's listing and organization, and its reversal. */
export interface ListingFeeDisputeRecord {
  readonly dispute: ListingFeeDisputeRow;
  readonly listingId: string;
  readonly organizationId: string;
  readonly reversalPostingId: string | null;
}

const DISPUTE_COLUMNS = `d.id, d.invoice_id, d.provider, d.provider_reference, d.status,
  d.amount_minor::text AS amount_minor, d.currency, d.opened_at, d.evidence, d.evidence_digest,
  d.evidence_submitted_at, d.decided_at, to_char(c.ends_on, 'YYYY-MM-DD') AS chargeback_ends_on,
  c.charged_back_at`;

const FINAL: ReadonlySet<string> = new Set([
  ListingFeeDisputeStatus.Won,
  ListingFeeDisputeStatus.Lost,
]);

/**
 * Reverses the `listing_fee_paid` posting of a charged-back invoice, once:
 * the ledger keys a reversal by the posting it reverses. Returns the
 * reversal's id. Both the chargeback and a payment that arrives after it
 * come here, so whichever of them finds the invoice paid posts it.
 */
export async function reverseChargedBackPayment(
  manager: EntityManager,
  ledger: Ledger,
  postings: LedgerQueries,
  invoiceId: string,
): Promise<string> {
  const paid = await postings.bySource(
    invoiceSource(invoiceId),
    LedgerPostingKind.ListingFeePaid,
    manager,
  );
  if (!paid) {
    throw new Error(
      `Charged-back invoice ${invoiceId} is paid and has no listing_fee_paid posting.`,
    );
  }
  if (paid.reversedByPostingId) return paid.reversedByPostingId;
  const reversal = await ledger.reverse(
    manager,
    paid.posting.id,
    'The payer’s bank charged the listing fee payment back (FEE-019).',
    null,
  );
  return reversal.postingId;
}

/**
 * Refusals that mean a concurrent transaction moved first: the dispute was
 * recorded, the chargeback written, the payment applied, or the event
 * itself applied. The event is looked at again against what committed.
 */
const LOST_TO_A_CONCURRENT_WRITE = new Set([
  'listing_fee_payment_events_once',
  'listing_fee_disputes_one_per_payment',
  'listing_fee_disputes_transition',
  'listing_fee_chargebacks_once_per_invoice',
  'listing_fee_chargebacks_once_per_dispute',
  // The payment committed while this chargeback read the invoice unpaid:
  // run again, find it paid, and reverse it.
  'listing_fee_chargebacks_reversed',
]);
export const APPLY_ATTEMPTS = 5;

export interface DisputeReceipt {
  readonly invoiceId: string | null;
  readonly outcome: ListingFeePaymentEventEntity['outcome'] | 'unmatched';
  readonly duplicate: boolean;
}

/**
 * A provider's dispute of a fee payment, verified and applied once
 * (PAY-053, FEE-019). This module claims every `dispute.*` event but one of
 * a subscription payment: one for a reference nothing issued has nowhere
 * else to go, and goes to the finance queue as `unmatched_dispute`.
 *
 * - `dispute.opened`: the dispute is recorded and finance is alerted.
 *   Nothing moves while it is open.
 * - `dispute.won`: decided for the platform. Nothing moves.
 * - `dispute.lost`: the chargeback. In one transaction: the dispute is lost;
 *   the invoice's `listing_fee_paid` posting is reversed, if it was paid; a
 *   chargeback is recorded, ending the period the payment bought on today's
 *   date in the property's calendar, or before it began. The period's row
 *   is never touched. The organization is told.
 *
 * The listing then stands `unpaid`: it fails the publish gate, every public
 * read hides it at once, and the slice 5 lapse job withdraws it as
 * `fee_lapsed`. It stays invoiceable from today.
 *
 * A dispute of money that paid nothing (an invoice voided, or an amount that
 * is not the invoice's) changes no invoice and goes to the finance queue.
 *
 * Nothing here locks the invoice first. A payment applied at the same moment
 * is ordered against this by the database: whichever commits second finds
 * the other, and a paid invoice with a chargeback and no reversal is refused
 * at commit (`listing_fee_chargebacks_reversed`). That refusal sends this
 * back to run again, and it then finds the invoice paid and reverses it.
 */
@Injectable()
export class ApplyListingFeeDisputeUseCase implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly router: PaymentEventRouter,
    private readonly ledger: Ledger,
    private readonly postings: LedgerQueries,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly alerts: FinanceAlerts,
    private readonly queue: FeeReconciliationQueue,
  ) {}

  onModuleInit(): void {
    this.router.claim({
      // Every dispute but one of a subscription payment, which subscriptions
      // claim, whichever claimant the router asks first.
      claims: async (event) =>
        event.type.startsWith('dispute.') &&
        !(await isSubscriptionReference(
          this.dataSource.manager,
          event.provider,
          event.providerReference,
        )),
      apply: (event) => this.apply(event),
    });
  }

  async apply(event: VerifiedPaymentEvent): Promise<DisputeReceipt> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.applyOnce(manager, event),
        );
      } catch (error) {
        const refusal = databaseRefusal(error);
        const lost =
          isRetryableConflict(error) ||
          (refusal !== null && LOST_TO_A_CONCURRENT_WRITE.has(refusal));
        if (!lost || attempt === APPLY_ATTEMPTS) throw refusingLostConflict(error);
      }
    }
  }

  private async applyOnce(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
  ): Promise<DisputeReceipt> {
    const events = manager.getRepository(ListingFeePaymentEventEntity);
    const seen = await events.findOne({
      where: { provider: event.provider, providerEventId: event.id },
    });
    if (seen) return { invoiceId: seen.invoiceId, outcome: seen.outcome, duplicate: true };

    const invoice = await FeeTables.invoices.findOne(manager, anyInvoice(), {
      provider: event.provider,
      providerReference: event.providerReference,
    });
    if (!invoice) {
      await this.queue.fromEvent(manager, {
        outcome: 'unmatched_dispute',
        kind: 'chargeback',
        event,
        invoiceId: null,
        platformAmountMinor: null,
        note: `The provider reported ${event.type} for a payment the platform issued no invoice for.`,
      });
      return { invoiceId: null, outcome: 'unmatched', duplicate: false };
    }

    const now = this.clock.now();
    const record = (
      outcome: ListingFeePaymentEventEntity['outcome'],
      note: string,
      reason: ListingFeePaymentEventEntity['reconciliationReason'] = null,
    ) =>
      events.insert({
        id: randomUUID(),
        provider: event.provider,
        providerEventId: event.id,
        type: event.type,
        providerReference: event.providerReference,
        amountMinor: String(event.amountMinor),
        currency: event.currency,
        occurredAt: event.occurredAt,
        receivedAt: now,
        invoiceId: invoice.id,
        outcome,
        reconciliationReason: reason,
        note,
      });

    const exact =
      event.amountMinor === Number(invoice.totalAmountMinor) && event.currency === invoice.currency;
    if (invoice.status === ListingFeeInvoiceStatus.Void || !exact) {
      const reason = exact ? 'dispute_on_unpaid_invoice' : 'amount_mismatch';
      const note = exact
        ? 'A dispute of a payment of a voided invoice, which paid nothing. No period to end, nothing to reverse.'
        : 'A dispute for an amount that is not the invoice’s total. The invoice and its period are unchanged.';
      await record('reconciliation', note, reason);
      await this.queue.fromEvent(manager, {
        outcome: reason,
        kind: 'chargeback',
        event,
        invoiceId: invoice.id,
        platformAmountMinor:
          event.currency === invoice.currency ? Number(invoice.totalAmountMinor) : null,
        note,
      });
      return { invoiceId: invoice.id, outcome: 'reconciliation', duplicate: false };
    }

    const [dispute] = await manager.query<Array<{ id: string; status: string }>>(
      `SELECT id, status FROM listing_fee_disputes WHERE provider = $1 AND provider_reference = $2`,
      [event.provider, event.providerReference],
    );
    if (dispute && FINAL.has(dispute.status)) {
      await record(
        'recorded',
        `The dispute was already ${dispute.status}; this report changes nothing.`,
      );
      if (event.type === 'dispute.lost' && dispute.status === ListingFeeDisputeStatus.Won) {
        await this.alerts.raise(manager, {
          kind: FinanceAlertKind.ListingFeeDisputeOpened,
          subjectType: 'listing_fee_dispute',
          subjectId: dispute.id,
          dedupeKey: `listing_fee_dispute_contradicted:${dispute.id}`,
          summary:
            'The provider reported a dispute lost after reporting it won. Nothing was reversed.',
        });
      }
      return { invoiceId: invoice.id, outcome: 'recorded', duplicate: false };
    }

    const status =
      event.type === 'dispute.lost'
        ? ListingFeeDisputeStatus.Lost
        : event.type === 'dispute.won'
          ? ListingFeeDisputeStatus.Won
          : ListingFeeDisputeStatus.Open;
    let disputeId = dispute?.id;
    if (!disputeId) {
      disputeId = randomUUID();
      await manager.query(
        `INSERT INTO listing_fee_disputes
           (id, invoice_id, provider, provider_reference, status, amount_minor, currency,
            opened_at, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          disputeId,
          invoice.id,
          event.provider,
          event.providerReference,
          status,
          event.amountMinor,
          event.currency,
          event.occurredAt,
          FINAL.has(status) ? now : null,
        ],
      );
      await this.alerts.raise(manager, {
        kind: FinanceAlertKind.ListingFeeDisputeOpened,
        subjectType: 'listing_fee_dispute',
        subjectId: disputeId,
        dedupeKey: `listing_fee_dispute_opened:${disputeId}`,
        summary: 'A payer disputed a listing fee payment. Submit its evidence.',
        details: { invoiceId: invoice.id, status },
      });
    } else if (status !== ListingFeeDisputeStatus.Open) {
      await manager.query(
        `UPDATE listing_fee_disputes SET status = $2, decided_at = $3 WHERE id = $1`,
        [disputeId, status, now],
      );
    } else {
      await record('recorded', 'The dispute was already open; this report changes nothing.');
      return { invoiceId: invoice.id, outcome: 'recorded', duplicate: false };
    }

    if (status !== ListingFeeDisputeStatus.Lost) {
      await record(
        'disputed',
        status === ListingFeeDisputeStatus.Won
          ? 'The dispute was decided for the platform. The payment stands.'
          : 'The payer disputed the payment. Nothing moves while it is open.',
      );
      return { invoiceId: invoice.id, outcome: 'disputed', duplicate: false };
    }

    await this.chargeBack(manager, invoice, disputeId, event, now);
    await record(
      'charged_back',
      'The dispute was lost: the payment was reversed and its period ended.',
    );
    return { invoiceId: invoice.id, outcome: 'charged_back', duplicate: false };
  }

  private async chargeBack(
    manager: EntityManager,
    invoice: ListingFeeInvoiceEntity,
    disputeId: string,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<void> {
    const today = localDateIn(now, invoice.timeZone);
    const endsOn = today > invoice.periodStart ? today : invoice.periodStart;
    await manager.query(
      `INSERT INTO listing_fee_chargebacks
         (id, dispute_id, invoice_id, listing_id, amount_minor, currency, ends_on,
          charged_back_at, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        randomUUID(),
        disputeId,
        invoice.id,
        invoice.listingId,
        event.amountMinor,
        event.currency,
        endsOn,
        event.occurredAt,
        now,
      ],
    );
    // Read as unpaid, the payment that arrives later posts the reversal; if
    // it commits while this runs, the database refuses this commit and it
    // runs again.
    const reversalPostingId =
      invoice.status === ListingFeeInvoiceStatus.Paid
        ? await reverseChargedBackPayment(manager, this.ledger, this.postings, invoice.id)
        : null;
    await this.audit.record(
      {
        action: AuditAction.ListingFeeChargedBack,
        actorType: 'system',
        organizationId: invoice.organizationId,
        targetType: 'listing_fee_invoice',
        targetId: invoice.id,
        metadata: {
          listingId: invoice.listingId,
          disputeId,
          providerEventId: event.id,
          endsOn,
          reversalPostingId,
        },
      },
      manager,
    );
    const payload: FeeEventPayload = {
      organizationId: invoice.organizationId,
      listingId: invoice.listingId,
      invoiceId: invoice.id,
      totalAmountMinor: Number(invoice.totalAmountMinor),
      currency: invoice.currency,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      endsOn,
    };
    await this.outbox.publish(
      {
        aggregateType: 'listing_fee_invoice',
        aggregateId: invoice.id,
        eventType: FeeEvent.ChargedBack,
        payload: { ...payload },
      },
      manager,
    );
  }
}

/** Disputes, each with its invoice's listing and organization, and the reversal if there is one. */
async function withInvoices(
  manager: EntityManager,
  postings: LedgerQueries,
  rows: readonly ListingFeeDisputeRow[],
): Promise<ListingFeeDisputeRecord[]> {
  if (rows.length === 0) return [];
  const invoices = await FeeTables.invoices.find(manager, anyInvoice(), {
    where: { id: In(rows.map((row) => row.invoice_id)) },
  });
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const records: ListingFeeDisputeRecord[] = [];
  for (const dispute of rows) {
    const invoice = byId.get(dispute.invoice_id)!;
    let reversalPostingId: string | null = null;
    if (dispute.chargeback_ends_on !== null) {
      const paid = await postings.bySource(
        invoiceSource(invoice.id),
        LedgerPostingKind.ListingFeePaid,
        manager,
      );
      reversalPostingId = paid?.reversedByPostingId ?? null;
    }
    records.push({
      dispute,
      listingId: invoice.listingId,
      organizationId: invoice.organizationId,
      reversalPostingId,
    });
  }
  return records;
}

async function disputeById(
  manager: EntityManager,
  disputeId: string,
): Promise<ListingFeeDisputeRow | null> {
  const [row] = await manager.query<ListingFeeDisputeRow[]>(
    `SELECT ${DISPUTE_COLUMNS}
       FROM listing_fee_disputes d
       LEFT JOIN listing_fee_chargebacks c ON c.dispute_id = d.id
      WHERE d.id = $1`,
    [disputeId],
  );
  return row ?? null;
}

/** `GET /admin/listing-fee-disputes`, newest first (PAY-053). Finance staff. */
@Injectable()
export class ListListingFeeDisputesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly postings: LedgerQueries,
  ) {}

  async execute(
    subject: UserSubject,
    query: ListingFeeDisputeListQuery,
  ): Promise<CursorPage<ListingFeeDisputeRecord>> {
    this.authorization.ensure(subject, Action.ListingFeeDisputeRead, { type: 'platform_setting' });
    const limit = query.limit ?? PAGINATION_DEFAULT_LIMIT;
    const before = query.cursor ? decodeCursor(query.cursor) : null;
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<ListingFeeDisputeRow[]>(
        `SELECT ${DISPUTE_COLUMNS}
           FROM listing_fee_disputes d
           LEFT JOIN listing_fee_chargebacks c ON c.dispute_id = d.id
          WHERE ($1::text IS NULL OR d.status = $1)
            AND ($2::timestamptz IS NULL OR (d.opened_at, d.id) < ($2::timestamptz, $3::uuid))
          ORDER BY d.opened_at DESC, d.id DESC
          LIMIT $4`,
        [query.status ?? null, before?.at ?? null, before?.id ?? null, limit + 1],
      );
      const records = await withInvoices(manager, this.postings, rows);
      return toCursorPage(
        records,
        limit,
        (record) => ({ at: record.dispute.opened_at, id: record.dispute.id }),
        (record) => record,
      );
    });
  }
}

/** `GET /admin/listing-fee-disputes/{disputeId}`. Finance staff. */
@Injectable()
export class GetListingFeeDisputeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly postings: LedgerQueries,
  ) {}

  async execute(subject: UserSubject, disputeId: string): Promise<ListingFeeDisputeRecord> {
    this.authorization.ensure(subject, Action.ListingFeeDisputeRead, { type: 'platform_setting' });
    return this.dataSource.transaction(async (manager) => {
      const row = await disputeById(manager, disputeId);
      if (!row) throw notFound('Listing fee dispute');
      return (await withInvoices(manager, this.postings, [row]))[0]!;
    });
  }
}

/**
 * `POST /admin/listing-fee-disputes/{disputeId}/evidence` (PAY-054). The
 * evidence is assembled from what the platform stored and nothing else: the
 * invoice's figures as issued, the schedule entry they came from, every
 * provider event about the payment, the ledger postings for it, and the
 * period it bought. Its digest is recorded with it, and the provider is
 * handed exactly that. Once submitted it is fixed.
 */
@Injectable()
export class SubmitListingFeeDisputeEvidenceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly postings: LedgerQueries,
  ) {}

  async execute(
    subject: UserSubject,
    disputeId: string,
    note: string,
  ): Promise<ListingFeeDisputeRecord> {
    this.authorization.ensure(subject, Action.ListingFeeDisputeRespond, {
      type: 'platform_setting',
    });
    const assembled = await this.dataSource.transaction(async (manager) => {
      const row = await disputeById(manager, disputeId);
      if (!row) throw notFound('Listing fee dispute');
      if (row.status !== ListingFeeDisputeStatus.Open) throw stateInvalid(row.status);
      return { row, evidence: await assembleEvidence(manager, this.postings, row.invoice_id) };
    });
    const digest = canonicalDigest(assembled.evidence);
    const { accepted } = await this.gateway.submitDisputeEvidence({
      paymentReference: assembled.row.provider_reference,
      digest,
      evidence: assembled.evidence,
    });
    if (!accepted) {
      throw new AppError(
        ErrorCode.LISTING_FEE_DISPUTE_STATE_INVALID,
        'The provider did not accept the evidence for this dispute.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const updated = await manager.query<unknown[]>(
        `UPDATE listing_fee_disputes
            SET status = 'evidence_submitted', evidence = $2, evidence_digest = $3,
                evidence_submitted_at = $4, evidence_submitted_by = $5
          WHERE id = $1 AND status = 'open'
          RETURNING id`,
        [disputeId, JSON.stringify(assembled.evidence), digest, this.clock.now(), subject.userId],
      );
      // node-postgres returns [rows, count] for an UPDATE through TypeORM.
      const rows = Array.isArray(updated[0]) ? (updated[0] as unknown[]) : updated;
      if (rows.length === 0) {
        const now = await disputeById(manager, disputeId);
        throw stateInvalid(now?.status ?? 'unknown');
      }
      await this.audit.record(
        {
          action: AuditAction.ListingFeeDisputeEvidenceSubmitted,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'listing_fee_dispute',
          targetId: disputeId,
          metadata: { invoiceId: assembled.row.invoice_id, digest, note: note.slice(0, 500) },
        },
        manager,
      );
      const row = (await disputeById(manager, disputeId))!;
      return (await withInvoices(manager, this.postings, [row]))[0]!;
    });
  }
}

function stateInvalid(status: string): AppError {
  return new AppError(
    ErrorCode.LISTING_FEE_DISPUTE_STATE_INVALID,
    `Evidence is submitted once, while the dispute is open. It is ${status}.`,
  );
}

/** PAY-054: the stored record of a payment, as one canonical document. */
export async function assembleEvidence(
  manager: EntityManager,
  postings: LedgerQueries,
  invoiceId: string,
): Promise<Omit<ListingFeeDisputeEvidenceView, 'digest'>> {
  const invoice = (await FeeTables.invoices.findOne(manager, anyInvoice(), { id: invoiceId }))!;
  const [fee] = await manager.query<
    Array<{ id: string; amount_minor: string; currency: string; effective_from: Date }>
  >(
    `SELECT id, amount_minor::text AS amount_minor, currency, effective_from
       FROM listing_fees WHERE id = $1`,
    [invoice.listingFeeId],
  );
  const events = await manager.getRepository(ListingFeePaymentEventEntity).find({
    where: { invoiceId },
    order: { occurredAt: 'ASC', providerEventId: 'ASC' },
  });
  // The fee payment's posting, and its reversal if there is one: the only
  // postings an invoice causes.
  const paid = await postings.bySource(
    invoiceSource(invoiceId),
    LedgerPostingKind.ListingFeePaid,
    manager,
  );
  const reversal = paid?.reversedByPostingId
    ? await postings.detail(paid.reversedByPostingId, manager)
    : null;
  const ledgerPostings = [paid, reversal]
    .filter((detail) => detail !== null)
    .map((detail) => ({
      id: detail.posting.id as Uuid,
      kind: detail.posting.kind,
      amount: money(
        detail.lines.reduce((sum, line) => sum + Math.max(line.amountMinor, 0), 0),
        detail.posting.currency,
      ),
      effectiveAt: asIsoDateTime(detail.posting.effectiveAt),
      reversesPostingId: (detail.posting.reversesPostingId as Uuid | null) ?? null,
    }));
  const [period] = await manager.query<Array<{ start: string; end: string }>>(
    `SELECT to_char(lower(period), 'YYYY-MM-DD') AS start, to_char(upper(period), 'YYYY-MM-DD') AS end
       FROM listing_fee_periods WHERE invoice_id = $1`,
    [invoiceId],
  );
  return {
    invoice: presentInvoice(invoice),
    scheduledFee: {
      id: fee!.id as Uuid,
      fee: money(fee!.amount_minor, fee!.currency),
      effectiveFrom: asIsoDateTime(fee!.effective_from),
    },
    providerEvents: events.map((event) => ({
      providerEventId: event.providerEventId,
      type: event.type,
      amount: money(event.amountMinor, event.currency),
      occurredAt: asIsoDateTime(event.occurredAt),
      outcome: event.outcome,
    })),
    ledgerPostings,
    period: period
      ? { start: asIsoDate(period.start), end: asIsoDate(period.end), timeZone: invoice.timeZone }
      : null,
  };
}

/**
 * `POST /listing-fee-invoices/{invoiceId}/sandbox-disputes`: what the
 * sandbox provider would report about a dispute of the invoice's payment.
 * Signed and handed to the same inbox a provider's delivery reaches; only
 * that event changes anything. There is no such route for a real provider.
 */
@Injectable()
export class ReportListingFeeDisputeInSandboxUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly sandbox: SandboxPaymentGateway,
    private readonly inbox: PaymentInbox,
    private readonly router: PaymentEventRouter,
    private readonly postings: LedgerQueries,
  ) {}

  async execute(
    subject: UserSubject,
    invoiceId: string,
    outcome: SandboxListingFeeDisputeRequest['outcome'],
  ): Promise<ListingFeeDisputeRecord> {
    ensureFeeCollectionEnabled(this.config);
    if (this.config.payments.provider !== SANDBOX_PROVIDER) throw notFound('Sandbox dispute');
    this.authorization.ensure(subject, Action.ListingFeeDisputeRespond, {
      type: 'platform_setting',
    });
    const invoice = await FeeTables.invoices.findOne(this.dataSource.manager, anyInvoice(), {
      id: invoiceId,
    });
    if (!invoice) throw notFound('Listing fee invoice');
    const delivery = await this.sandbox.reportDispute(
      invoice.providerReference,
      Number(invoice.totalAmountMinor),
      invoice.currency,
      outcome,
    );
    const accepted = await this.inbox.accept(delivery.raw, delivery.signature);
    if (!accepted.duplicate) await this.router.route(accepted.inboxId);
    return this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<ListingFeeDisputeRow[]>(
        `SELECT ${DISPUTE_COLUMNS}
           FROM listing_fee_disputes d
           LEFT JOIN listing_fee_chargebacks c ON c.dispute_id = d.id
          WHERE d.provider = $1 AND d.provider_reference = $2`,
        [invoice.provider, invoice.providerReference],
      );
      if (!row) {
        throw new AppError(
          ErrorCode.LISTING_FEE_DISPUTE_STATE_INVALID,
          'The invoice’s payment cannot be disputed: nothing it paid would move.',
        );
      }
      return (await withInvoices(manager, this.postings, [row]))[0]!;
    });
  }
}
