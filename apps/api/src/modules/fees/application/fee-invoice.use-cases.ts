import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  LedgerAccountType,
  LedgerPostingKind,
  ListingFeeInvoiceStatus,
  ListingStatus,
  PublishCondition,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { LedgerQueries } from '@/modules/ledger/public';
import { OutboxService } from '@/modules/outbox/public';
import {
  ListingDirectory,
  ListingPublicationConditions,
  type ListingFacts,
} from '@/modules/listings/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { PAYMENT_GATEWAY, type PaymentGateway } from '@/modules/payments/public';
import { PropertyDirectory } from '@/modules/properties/public';
import {
  invoiceFigures,
  localDateIn,
  nextPeriod,
  paidTooFarAhead,
  paidUntil,
  type FeePeriod,
} from '../domain/fee-rules';
import { FeeTables } from '../infrastructure/fee-tables';
import type { ListingFeeInvoiceEntity } from '../infrastructure/fee.entities';
import { FeeSchedule } from './fee-schedule.use-cases';
import {
  anyInvoice,
  databaseRefusal,
  ensureFeeCollectionEnabled,
  invoiceSource,
  invoicesOf,
} from './fee-support';
import { FeeEvent, type FeeEventPayload } from './fee-events';

/** How often an issue runs again after the database refused a write a concurrent one made stale. */
export const ISSUE_ATTEMPTS = 5;

/**
 * Refusals that mean "something committed while this ran: look again".
 * A fee change took effect, another request issued the listing's invoice,
 * or the same key landed first. The next attempt meets the winner's row.
 */
const STALE_WRITE = new Set([
  'listing_fee_invoices_fee_in_force',
  'listing_fee_invoices_issue_once',
  'listing_fee_invoices_one_open',
  'listing_fee_invoices_one_per_period',
  // The open invoice was paid while this request decided to void it: start
  // again from the period that payment granted.
  'listing_fee_invoices_settled_once',
]);

const NOT_INVOICEABLE: ReadonlySet<ListingStatus> = new Set([
  ListingStatus.LetOrSold,
  ListingStatus.Archived,
]);

/**
 * Who issues an invoice: a member of the listing organization, authorized
 * on it, or the system, billing a listing in its response window, which
 * no person asked for and so no person is recorded as issuing.
 */
type Issuer =
  { readonly kind: 'user'; readonly subject: UserSubject } | { readonly kind: 'system' };

export interface IssuedInvoice {
  readonly invoice: ListingFeeInvoiceEntity;
  /** True when the `Idempotency-Key` had issued it already: nothing new was written. */
  readonly replayed: boolean;
}

/** What one of a listing's periods still covers, with its dates as granted. */
export interface CoveredRange extends FeePeriod {
  readonly invoiceId: string;
  readonly granted: FeePeriod;
}

/**
 * What each of a listing's periods still covers, in its property's
 * calendar, earliest first: a chargeback ends a period where it was charged
 * back (FEE-019), and a period it ended before it began covers nothing and
 * is left out. The invoice, the standing read and the billing screen all
 * read cover from here.
 */
export async function coveredRanges(
  manager: EntityManager,
  listingId: string,
): Promise<CoveredRange[]> {
  const rows = await manager.query<
    Array<{
      invoice_id: string;
      start: string;
      end: string;
      granted_start: string;
      granted_end: string;
    }>
  >(
    `SELECT p.invoice_id,
            to_char(lower(live), 'YYYY-MM-DD') AS start, to_char(upper(live), 'YYYY-MM-DD') AS end,
            to_char(lower(p.period), 'YYYY-MM-DD') AS granted_start,
            to_char(upper(p.period), 'YYYY-MM-DD') AS granted_end
       FROM listing_fee_periods p
       LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = p.invoice_id
       CROSS JOIN LATERAL pmtp_listing_fee_period_live(p.period, c.ends_on) AS live
      WHERE p.listing_id = $1 AND NOT isempty(live)
      ORDER BY lower(live)`,
    [listingId],
  );
  return rows.map((row) => ({
    invoiceId: row.invoice_id,
    start: row.start,
    end: row.end,
    granted: { start: row.granted_start, end: row.granted_end },
  }));
}

/**
 * `POST /listings/{listingId}/fee-invoices` (FEE-004, FEE-005, FEE-014).
 *
 * Invoices the listing's next period, in advance, in its property's
 * calendar: the earliest dates from today that no paid period covers, for a
 * month or up to a period already paid if that comes sooner (FEE-021). A
 * shorter period costs the full monthly fee: nothing is pro-rated (ADR-0010,
 * settled 2026-12-14). Refused while the listing is paid more than a month
 * ahead. The fee and its currency come from the schedule in
 * force at this instant and are stored on the invoice; nothing in the
 * request can name them (INV-B11). The currency is the fee's, the
 * platform's billing currency, whatever the listing is priced in
 * (FEE-018). The fee and the tax are separate figures, the tax a stated
 * zero.
 *
 * One unpaid invoice per listing. While it is for the dates that would be
 * invoiced now, another request is refused `LISTING_FEE_INVOICE_OPEN`.
 * Otherwise it is voided and a fresh one issued, at the fee in force now:
 * once its period has begun unpaid, or when a chargeback has uncovered
 * earlier dates than it is for. The same `Idempotency-Key` returns the
 * same invoice.
 */
@Injectable()
export class IssueListingFeeInvoiceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly properties: PropertyDirectory,
    private readonly schedule: FeeSchedule,
    private readonly publication: ListingPublicationConditions,
    private readonly outbox: OutboxService,
  ) {}

  execute(subject: UserSubject, listingId: string, issueKey: string): Promise<IssuedInvoice> {
    return this.run({ kind: 'user', subject }, listingId, issueKey);
  }

  /**
   * The system's invoice for a listing in its response window (ADR-0010,
   * settled 2026-12-13): issued by the billing job, under a key derived from
   * the listing and the fee's start, so a rerun replays it.
   */
  issueForSystem(listingId: string, issueKey: string): Promise<IssuedInvoice> {
    return this.run({ kind: 'system' }, listingId, issueKey);
  }

  private async run(issuer: Issuer, listingId: string, issueKey: string): Promise<IssuedInvoice> {
    ensureFeeCollectionEnabled(this.config);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.issue(manager, issuer, listingId, issueKey),
        );
      } catch (error) {
        const refusal = databaseRefusal(error);
        const stale = isRetryableConflict(error) || (refusal !== null && STALE_WRITE.has(refusal));
        if (!stale || attempt === ISSUE_ATTEMPTS) throw refusingLostConflict(error);
      }
    }
  }

  private async issue(
    manager: EntityManager,
    issuer: Issuer,
    listingId: string,
    issueKey: string,
  ): Promise<IssuedInvoice> {
    const listing = await this.listings.facts(manager, listingId);
    if (!listing) throw notFound('Listing');
    let actorId: string | null = null;
    if (issuer.kind === 'user') {
      const actor = await withCurrentMemberships(manager, issuer.subject);
      this.authorization.ensure(actor, Action.ListingFeeInvoiceIssue, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      actorId = actor.userId;
    }
    const scope = invoicesOf(listing.organizationId);
    const earlier = await FeeTables.invoices.findOne(manager, scope, { listingId, issueKey });
    if (earlier) return { invoice: earlier, replayed: true };

    if (NOT_INVOICEABLE.has(listing.status)) {
      throw new AppError(
        ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        `A listing that is ${listing.status} is not invoiced.`,
      );
    }
    const now = this.clock.now();
    await this.ensureNotHeldBack(manager, listing, now);
    const timeZone = await this.timeZoneOf(manager, listing);
    const today = localDateIn(now, timeZone);
    // FEE-021: the earliest dates no paid period still covers, never the
    // dates after the last period, so a gap a chargeback leaves is billable.
    const covered = await coveredRanges(manager, listing.id);
    if (paidTooFarAhead(today, covered)) {
      throw new AppError(
        ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        `The listing is paid until ${paidUntil(today, covered)}. Its next period is invoiced once less than a month remains.`,
      );
    }
    const period = nextPeriod(today, covered);

    const open = await FeeTables.invoices.findOne(manager, scope, {
      listingId,
      status: ListingFeeInvoiceStatus.Issued,
    });
    // Each statement sees what had committed when it began, so the lookup by
    // key above can miss an invoice that this one finds: the same request,
    // committed in between by a concurrent repeat. That is a replay.
    if (open && open.issueKey === issueKey) return { invoice: open, replayed: true };
    if (open && open.periodStart === period.start) {
      throw new AppError(
        ErrorCode.LISTING_FEE_INVOICE_OPEN,
        'The listing already has an unpaid invoice for the dates it would be invoiced for now.',
        { context: { invoiceId: open.id } },
      );
    }
    if (open) {
      // Its period began unpaid: replaced, never revived. A payment that
      // still arrives for it is recorded and reconciled, and grants nothing.
      // No status predicate: a payment that commits first must refuse this
      // (listing_fee_invoices_settled_once), not leave it to touch no row.
      await FeeTables.invoices.update(
        manager,
        scope,
        { id: open.id },
        { status: ListingFeeInvoiceStatus.Void, voidedAt: now },
      );
      await this.audit.record(
        {
          action: AuditAction.ListingFeeInvoiceVoided,
          actorType: actorId === null ? 'system' : 'user',
          actorId,
          organizationId: listing.organizationId,
          targetType: 'listing_fee_invoice',
          targetId: open.id,
          metadata: { listingId, periodStart: open.periodStart, replacedOn: today },
        },
        manager,
      );
    }

    const fee = await this.schedule.inForce(manager, listing.intent, now);
    if (!fee) {
      throw new AppError(
        ErrorCode.LISTING_FEE_NOT_SCHEDULED,
        `No fee is in force for a ${listing.intent} listing.`,
      );
    }
    const currency = fee.currency;
    const figures = invoiceFigures(Number(fee.amountMinor), fee.taxTreatment);
    const id = randomUUID();
    const { providerReference } = this.gateway.createListingFeeIntent({
      invoiceId: id,
      amountMinor: figures.totalMinor,
      currency,
    });
    const invoice: ListingFeeInvoiceEntity = {
      id,
      organizationId: listing.organizationId,
      listingId,
      intent: listing.intent,
      listingFeeId: fee.id,
      currency,
      feeAmountMinor: String(figures.feeMinor),
      taxTreatment: fee.taxTreatment,
      taxAmountMinor: String(figures.taxMinor),
      totalAmountMinor: String(figures.totalMinor),
      periodStart: period.start,
      periodEnd: period.end,
      timeZone,
      status: ListingFeeInvoiceStatus.Issued,
      provider: this.gateway.provider,
      providerReference,
      issueKey,
      issuedBy: actorId,
      issuedAt: now,
      paidAt: null,
      paidByEvent: null,
      voidedAt: null,
    };
    await FeeTables.invoices.insert(manager, scope, invoice);
    await this.audit.record(
      {
        action: AuditAction.ListingFeeInvoiceIssued,
        actorType: actorId === null ? 'system' : 'user',
        actorId,
        organizationId: listing.organizationId,
        targetType: 'listing_fee_invoice',
        targetId: id,
        metadata: {
          listingId,
          listingFeeId: fee.id,
          currency,
          feeAmountMinor: figures.feeMinor,
          taxAmountMinor: figures.taxMinor,
          totalAmountMinor: figures.totalMinor,
          periodStart: period.start,
          periodEnd: period.end,
        },
      },
      manager,
    );
    const payload: FeeEventPayload = {
      organizationId: listing.organizationId,
      listingId,
      invoiceId: id,
      totalAmountMinor: figures.totalMinor,
      currency,
      periodStart: period.start,
      periodEnd: period.end,
    };
    await this.outbox.publish(
      {
        aggregateType: 'listing_fee_invoice',
        aggregateId: id,
        eventType: FeeEvent.InvoiceIssued,
        payload: { ...payload },
      },
      manager,
    );
    return { invoice, replayed: false };
  }

  /**
   * FEE-015: a listing withdrawn by moderation or a lost condition of
   * publication is not invoiced for another period while that cause holds.
   * Paying would buy a period it cannot be published in. Once every
   * condition of the gate but the fee holds again, it is invoiced like any
   * other, so it can return. A listing withdrawn for a lapsed fee meets
   * that at once, unless something else has failed since.
   */
  private async ensureNotHeldBack(
    manager: EntityManager,
    listing: ListingFacts,
    now: Date,
  ): Promise<void> {
    if (listing.status !== ListingStatus.Withdrawn) return;
    const unmet = (await this.publication.unmet(manager, listing.id, now)) ?? [];
    const holding = unmet.filter((condition) => condition !== PublishCondition.FeePaid);
    if (holding.length > 0) {
      throw new AppError(
        ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        `The listing was withdrawn and is not invoiced while it could not be published. Unmet: ${holding.join(', ')}.`,
        { unmetConditions: holding },
      );
    }
  }

  private async timeZoneOf(manager: EntityManager, listing: ListingFacts): Promise<string> {
    const property = await this.properties.describe(manager, listing.propertyId);
    if (!property?.timeZone) {
      throw new AppError(
        ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        'The listing’s property has no time zone, so its periods cannot be dated. Describe the property first.',
      );
    }
    return property.timeZone;
  }
}

/** Reads a listing's invoices, for its organization and invoice staff. */
@Injectable()
export class ListingFeeInvoiceReader {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
  ) {}

  /** The invoice, if the subject may read it; otherwise reported as absent. */
  async readable(
    manager: EntityManager,
    subject: UserSubject,
    invoiceId: string,
  ): Promise<ListingFeeInvoiceEntity> {
    const invoice = await FeeTables.invoices.findOne(
      manager,
      // Found first, then judged: whether the subject may read it is decided
      // by the listing's organization, and nothing is returned unless allowed.
      anyInvoice(),
      { id: invoiceId },
    );
    if (!invoice) throw notFound('Listing fee invoice');
    const actor = await withCurrentMemberships(manager, subject);
    this.authorization.ensure(actor, Action.ListingFeeInvoiceRead, {
      type: 'listing',
      organizationId: invoice.organizationId,
    });
    return invoice;
  }

  async listingOf(
    manager: EntityManager,
    subject: UserSubject,
    listingId: string,
  ): Promise<ListingFacts> {
    const listing = await this.listings.facts(manager, listingId);
    if (!listing) throw notFound('Listing');
    const actor = await withCurrentMemberships(manager, subject);
    this.authorization.ensure(actor, Action.ListingFeeInvoiceRead, {
      type: 'listing',
      organizationId: listing.organizationId,
    });
    return listing;
  }
}

/** `GET /listing-fee-invoices/{invoiceId}`. */
@Injectable()
export class GetListingFeeInvoiceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reader: ListingFeeInvoiceReader,
  ) {}

  execute(subject: UserSubject, invoiceId: string): Promise<ListingFeeInvoiceEntity> {
    return this.dataSource.transaction((manager) =>
      this.reader.readable(manager, subject, invoiceId),
    );
  }
}

/** `GET /listings/{listingId}/fee-invoices`: newest first. */
@Injectable()
export class ListListingFeeInvoicesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reader: ListingFeeInvoiceReader,
  ) {}

  execute(
    subject: UserSubject,
    listingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<ListingFeeInvoiceEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.reader.listingOf(manager, subject, listingId);
      const builder = FeeTables.invoices
        .createQueryBuilder(manager, invoicesOf(listing.organizationId), 'invoice')
        .andWhere('invoice.listingId = :listingId', { listingId });
      const rows = await keysetPage(builder, 'invoice', 'issuedAt', query).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.issuedAt, id: row.id }),
        (row) => row,
      );
    });
  }
}

export interface FeeReceipt {
  readonly invoice: ListingFeeInvoiceEntity;
  readonly postingId: string;
  /** When the provider said the money moved: the posting's effective instant. */
  readonly paidAt: Date;
  /** What the ledger recorded as earned for this invoice. */
  readonly revenueMinor: number;
}

/**
 * `GET /listing-fee-invoices/{invoiceId}/receipt` (FEE-009, INV-B13). Built
 * on every read from the invoice's stored figures and the `listing_fee_paid`
 * posting its payment made, and from nothing else: no schedule, no price,
 * no client figure. If the two ever disagree, there is no receipt.
 */
@Injectable()
export class GetListingFeeReceiptUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reader: ListingFeeInvoiceReader,
    private readonly ledger: LedgerQueries,
  ) {}

  execute(subject: UserSubject, invoiceId: string): Promise<FeeReceipt> {
    return this.dataSource.transaction(async (manager) => {
      const invoice = await this.reader.readable(manager, subject, invoiceId);
      if (invoice.status !== ListingFeeInvoiceStatus.Paid) {
        throw new AppError(
          ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
          'There is a receipt only for a paid invoice.',
        );
      }
      const posting = await this.ledger.bySource(
        invoiceSource(invoice.id),
        LedgerPostingKind.ListingFeePaid,
        manager,
      );
      const revenue = posting?.lines.find(
        (line) => line.accountType === LedgerAccountType.PlatformRevenue,
      );
      if (
        !posting ||
        !revenue ||
        posting.posting.currency !== invoice.currency ||
        -revenue.amountMinor !== Number(invoice.totalAmountMinor)
      ) {
        throw new Error(`The ledger does not bear out paid invoice ${invoice.id}.`);
      }
      return {
        invoice,
        postingId: posting.posting.id,
        paidAt: posting.posting.effectiveAt,
        revenueMinor: -revenue.amountMinor,
      };
    });
  }
}
