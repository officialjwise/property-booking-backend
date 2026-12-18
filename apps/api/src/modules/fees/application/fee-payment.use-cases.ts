import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  LedgerAccountType,
  LedgerPostingKind,
  ListingFeeInvoiceStatus,
  type SandboxListingFeePaymentRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
import { notFound } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { Ledger, LedgerQueries, credit, debit, platformAccount } from '@/modules/ledger/public';
import { OutboxService } from '@/modules/outbox/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import {
  PaymentEventRouter,
  PaymentInbox,
  SANDBOX_PROVIDER,
  SandboxPaymentGateway,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import { FeeTables } from '../infrastructure/fee-tables';
import {
  ListingFeePaymentEventEntity,
  type ListingFeeInvoiceEntity,
} from '../infrastructure/fee.entities';
import {
  anyInvoice,
  databaseRefusal,
  ensureFeeCollectionEnabled,
  invoiceSource,
  invoicesOf,
} from './fee-support';
import { reverseChargedBackPayment } from './fee-disputes.use-cases';
import { FeeEvent, type FeeEventPayload } from './fee-events';
import { FeeReconciliationQueue } from './fee-reconciliation.use-cases';

export type FeePaymentOutcome = ListingFeePaymentEventEntity['outcome'];

export interface FeePaymentReceipt {
  readonly invoiceId: string;
  readonly outcome: FeePaymentOutcome;
  /** True when this event had been applied already: it had no effect. */
  readonly duplicate: boolean;
}

/**
 * The database's refusals that mean a concurrent transaction applied this
 * event, or paid this invoice, first (INV-B12). The event is looked at
 * again, and meets what the winner committed.
 */
const LOST_TO_A_CONCURRENT_PAYMENT = new Set([
  'listing_fee_payment_events_once',
  'listing_fee_invoices_settled_once',
  'listing_fee_periods_one_per_invoice',
  'listing_fee_periods_no_overlap',
  // A chargeback of this invoice committed while this payment ran, unseen:
  // apply again, find it, and reverse the payment with the period it buys.
  'listing_fee_chargebacks_reversed',
]);
export const APPLY_ATTEMPTS = 5;

/**
 * A provider's event for a listing-fee invoice, verified and applied once
 * (FEE-006 to FEE-008, INV-B2 to INV-B4, INV-B12).
 *
 * Only a `payment.succeeded` for the invoice's exact total, while it is
 * unpaid and not void, pays it. In one transaction it then:
 *   - marks the invoice paid;
 *   - grants the invoice's one period to the listing;
 *   - posts `listing_fee_paid`, provider clearing to platform revenue, by
 *     the invoice's total (FEE-007, PAY-028).
 * Anything else changes no invoice: `processing` and `failed` are recorded,
 * and money that cannot pay the invoice goes to reconciliation (PAY-020),
 * and to the finance queue as an item of its own.
 *
 * A payment whose chargeback arrived first (FEE-019) still pays the invoice,
 * so the money and the ledger agree, and in the same transaction its posting
 * is reversed: the period it grants ends where the chargeback ended it.
 *
 * Exactly one period per paid invoice is the database's to guarantee, not
 * this class's. Nothing here locks the invoice before deciding. Two
 * deliveries applied at once both decide to pay; the database lets one
 * through and refuses the other, which is then applied again against what
 * the first committed.
 */
@Injectable()
export class ApplyListingFeePaymentUseCase implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly router: PaymentEventRouter,
    private readonly ledger: Ledger,
    private readonly postings: LedgerQueries,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly queue: FeeReconciliationQueue,
  ) {}

  onModuleInit(): void {
    this.router.claim({
      claims: (event) => this.claims(event),
      apply: (event) => this.apply(event),
    });
  }

  /** Whether the event is for a fee invoice: its reference is one an invoice was issued with. */
  async claims(event: VerifiedPaymentEvent): Promise<boolean> {
    if (!event.type.startsWith('payment.')) return false;
    const invoice = await this.invoiceFor(this.dataSource.manager, event);
    return invoice !== null;
  }

  async apply(event: VerifiedPaymentEvent): Promise<FeePaymentReceipt> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.applyOnce(manager, event),
        );
      } catch (error) {
        const refusal = databaseRefusal(error);
        const lost =
          isRetryableConflict(error) ||
          (refusal !== null && LOST_TO_A_CONCURRENT_PAYMENT.has(refusal));
        if (!lost || attempt === APPLY_ATTEMPTS) throw refusingLostConflict(error);
      }
    }
  }

  private invoiceFor(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
  ): Promise<ListingFeeInvoiceEntity | null> {
    return FeeTables.invoices.findOne(manager, anyInvoice(), {
      provider: event.provider,
      providerReference: event.providerReference,
    });
  }

  private async applyOnce(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
  ): Promise<FeePaymentReceipt> {
    const events = manager.getRepository(ListingFeePaymentEventEntity);
    const seen = await events.findOne({
      where: { provider: event.provider, providerEventId: event.id },
    });
    if (seen) {
      return { invoiceId: seen.invoiceId, outcome: seen.outcome, duplicate: true };
    }
    const invoice = await this.invoiceFor(manager, event);
    if (!invoice) {
      throw new Error('A claimed fee payment event has no invoice.');
    }
    const now = this.clock.now();
    const decision = decide(invoice, event);
    if (decision.outcome === 'paid') {
      await this.pay(manager, invoice, event, now);
    }
    if (decision.reason !== null) {
      await this.queue.fromEvent(manager, {
        outcome: decision.reason,
        kind: 'payment',
        event,
        invoiceId: invoice.id,
        platformAmountMinor:
          event.currency === invoice.currency ? Number(invoice.totalAmountMinor) : null,
        note: decision.note,
      });
    }
    await events.insert({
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
      outcome: decision.outcome,
      reconciliationReason: decision.reason,
      note: decision.note,
    });
    return { invoiceId: invoice.id, outcome: decision.outcome, duplicate: false };
  }

  private async pay(
    manager: EntityManager,
    invoice: ListingFeeInvoiceEntity,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<void> {
    // No status in the criteria: an invoice paid or voided already is the
    // database's to refuse (`listing_fee_invoices_settled_once`).
    await FeeTables.invoices.update(
      manager,
      invoicesOf(invoice.organizationId),
      { id: invoice.id },
      {
        status: ListingFeeInvoiceStatus.Paid,
        paidAt: now,
        paidByEvent: `${event.provider}:${event.id}`,
      },
    );
    await manager.query(
      `INSERT INTO listing_fee_periods (id, invoice_id, listing_id, period, granted_at)
       VALUES ($1, $2, $3, daterange($4::date, $5::date, '[)'), $6)`,
      [randomUUID(), invoice.id, invoice.listingId, invoice.periodStart, invoice.periodEnd, now],
    );
    const total = Number(invoice.totalAmountMinor);
    await this.ledger.post(manager, {
      kind: LedgerPostingKind.ListingFeePaid,
      currency: invoice.currency,
      idempotencyKey: `listing_fee_paid:${invoice.id}`,
      source: invoiceSource(invoice.id),
      externalReference: invoice.providerReference,
      reason: 'The payment provider verified a listing fee payment.',
      effectiveAt: event.occurredAt,
      details: {
        provider: event.provider,
        providerEventId: event.id,
        listingId: invoice.listingId,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        feeAmountMinor: Number(invoice.feeAmountMinor),
        taxAmountMinor: Number(invoice.taxAmountMinor),
      },
      lines: [
        debit(platformAccount(LedgerAccountType.ProviderClearing), total),
        credit(platformAccount(LedgerAccountType.PlatformRevenue), total),
      ],
    });
    const [chargedBack] = await manager.query<unknown[]>(
      `SELECT 1 FROM listing_fee_chargebacks WHERE invoice_id = $1`,
      [invoice.id],
    );
    if (chargedBack !== undefined) {
      await reverseChargedBackPayment(manager, this.ledger, this.postings, invoice.id);
    }
    const payload: FeeEventPayload = {
      organizationId: invoice.organizationId,
      listingId: invoice.listingId,
      invoiceId: invoice.id,
      totalAmountMinor: total,
      currency: invoice.currency,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
    };
    await this.outbox.publish(
      {
        aggregateType: 'listing_fee_invoice',
        aggregateId: invoice.id,
        eventType: FeeEvent.InvoicePaid,
        payload: { ...payload },
      },
      manager,
    );
    await this.audit.record(
      {
        action: AuditAction.ListingFeeInvoicePaid,
        actorType: 'system',
        organizationId: invoice.organizationId,
        targetType: 'listing_fee_invoice',
        targetId: invoice.id,
        metadata: {
          listingId: invoice.listingId,
          provider: event.provider,
          providerEventId: event.id,
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
        },
      },
      manager,
    );
  }
}

interface Decision {
  readonly outcome: FeePaymentOutcome;
  readonly reason: ListingFeePaymentEventEntity['reconciliationReason'];
  readonly note: string;
}

/** What an event does to an invoice as it was read. The database has the last word on `paid`. */
function decide(invoice: ListingFeeInvoiceEntity, event: VerifiedPaymentEvent): Decision {
  if (event.type !== 'payment.succeeded') {
    return {
      outcome: 'recorded',
      reason: null,
      note: `The provider reported ${event.type}. The invoice is unchanged.`,
    };
  }
  if (invoice.status === ListingFeeInvoiceStatus.Paid) {
    return {
      outcome: 'reconciliation',
      reason: 'invoice_already_paid',
      note: 'A second payment arrived for an invoice already paid. No further period was granted.',
    };
  }
  if (invoice.status === ListingFeeInvoiceStatus.Void) {
    return {
      outcome: 'reconciliation',
      reason: 'invoice_void',
      note: 'A payment arrived for an invoice replaced after its period began unpaid. No period was granted.',
    };
  }
  if (
    event.amountMinor !== Number(invoice.totalAmountMinor) ||
    event.currency !== invoice.currency
  ) {
    return {
      outcome: 'reconciliation',
      reason: 'amount_mismatch',
      note: 'The verified amount is not the invoice’s total. The invoice was not paid.',
    };
  }
  return { outcome: 'paid', reason: null, note: 'The verified payment paid the invoice.' };
}

/**
 * `POST /listing-fee-invoices/{invoiceId}/sandbox-payments`: what the
 * sandbox's hosted checkout does when the organization pays. It signs an
 * event and hands it to the same inbox a provider's delivery reaches; only
 * that event pays the invoice. There is no such route for a real provider.
 */
@Injectable()
export class PayListingFeeInSandboxUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly sandbox: SandboxPaymentGateway,
    private readonly inbox: PaymentInbox,
    private readonly router: PaymentEventRouter,
  ) {}

  async execute(
    subject: UserSubject,
    invoiceId: string,
    outcome: SandboxListingFeePaymentRequest['outcome'],
  ): Promise<ListingFeeInvoiceEntity> {
    ensureFeeCollectionEnabled(this.config);
    if (this.config.payments.provider !== SANDBOX_PROVIDER) throw notFound('Sandbox payment');
    const invoice = await this.dataSource.transaction(async (manager) => {
      const found = await FeeTables.invoices.findOne(manager, anyInvoice(), { id: invoiceId });
      if (!found) throw notFound('Listing fee invoice');
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ListingFeeInvoiceIssue, {
        type: 'listing',
        organizationId: found.organizationId,
      });
      return found;
    });
    const delivery = await this.sandbox.report(
      invoice.providerReference,
      Number(invoice.totalAmountMinor),
      invoice.currency,
      outcome,
    );
    const accepted = await this.inbox.accept(delivery.raw, delivery.signature);
    if (!accepted.duplicate) {
      // The checkout shows its result: apply now rather than wait for the relay.
      await this.router.route(accepted.inboxId);
    }
    return FeeTables.invoices
      .findOne(this.dataSource.manager, anyInvoice(), { id: invoiceId })
      .then((found) => found!);
  }
}
