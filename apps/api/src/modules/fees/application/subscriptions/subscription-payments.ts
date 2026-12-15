import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  LedgerAccountType,
  LedgerPostingKind,
  SubscriptionInvoiceStatus,
  SubscriptionState,
  type SandboxSubscriptionPaymentRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, MoreThan, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict } from '@/common/database/transaction';
import { notFound } from '@/common/errors/app-error';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { Ledger, credit, debit, platformAccount } from '@/modules/ledger/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import {
  PaymentEventRouter,
  PaymentInbox,
  SANDBOX_PROVIDER,
  SandboxPaymentGateway,
  type VerifiedPaymentEvent,
} from '@/modules/payments/public';
import { FeeTables } from '../../infrastructure/fee-tables';
import {
  SubscriptionPaymentEventEntity,
  type OrganizationSubscriptionEntity,
  type SubscriptionInvoiceEntity,
} from '../../infrastructure/subscription.entities';
import { databaseRefusal } from '../fee-support';
import { FeeReconciliationQueue } from '../fee-reconciliation.use-cases';
import { SubscriptionLifecycle } from './subscription-lifecycle';
import {
  SUBSCRIPTION_ATTEMPTS,
  SubscriptionEvent,
  anySubscription,
  ensureSubscriptionBillingEnabled,
  isSubscriptionReference,
  subscriptionInvoiceSource,
  subscriptionsOf,
} from './subscription-support';

export type SubscriptionPaymentOutcome = SubscriptionPaymentEventEntity['outcome'];

export interface SubscriptionPaymentReceipt {
  readonly invoiceId: string;
  readonly outcome: SubscriptionPaymentOutcome;
  /** True when this event had been applied already: it had no effect. */
  readonly duplicate: boolean;
}

/**
 * Refusals that mean a concurrent transaction applied this event, or
 * settled this invoice, first. Every writer takes the subscription's lock
 * before its invoice, so these are a backstop: the event is applied again
 * and meets what the winner committed.
 */
const LOST_TO_A_CONCURRENT_WRITE = new Set([
  'subscription_payment_events_once',
  'subscription_invoices_settled_once',
  'subscription_periods_one_per_invoice',
  'subscription_periods_no_overlap',
  'subscription_periods_contiguous',
  'organization_subscriptions_version_counted',
]);

/**
 * A provider's event for a subscription invoice, verified and applied once
 * (ADS-023, ADS-024).
 *
 * Only a `payment.succeeded` for the invoice's exact total, while it is
 * unpaid, pays it. In one transaction it then:
 *   - marks the invoice paid;
 *   - grants the invoice's month, at the version it was billed at;
 *   - posts `subscription_paid`, provider clearing to platform revenue, by
 *     the invoice's total;
 *   - makes the subscription live at that version, a pending one included.
 * The database refuses the commit unless all of them happened
 * (`subscription_invoices_paid_settled`).
 *
 * The subscription is first brought to where the clock has put it, so a
 * payment applied after the dunning sequence completed finds its invoice
 * void, whether or not the billing job has run: it pays nothing and goes to
 * the finance queue, like any payment that cannot pay an invoice.
 * `processing` and `failed` are recorded and change nothing. Disputes of a
 * subscription payment are recorded and queued for finance: the platform
 * reverses nothing for a subscription yet, and its months stand.
 */
@Injectable()
export class ApplySubscriptionPaymentUseCase implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly router: PaymentEventRouter,
    private readonly ledger: Ledger,
    private readonly audit: AuditService,
    private readonly lifecycle: SubscriptionLifecycle,
    private readonly queue: FeeReconciliationQueue,
  ) {}

  onModuleInit(): void {
    this.router.claim({
      claims: (event) => this.claims(event),
      apply: (event) => this.apply(event),
    });
  }

  /** Whether the event is for a subscription invoice: its reference is one an invoice was issued with. */
  claims(event: VerifiedPaymentEvent): Promise<boolean> {
    if (!event.type.startsWith('payment.') && !event.type.startsWith('dispute.')) {
      return Promise.resolve(false);
    }
    return isSubscriptionReference(
      this.dataSource.manager,
      event.provider,
      event.providerReference,
    );
  }

  async apply(event: VerifiedPaymentEvent): Promise<SubscriptionPaymentReceipt> {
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
        if (!lost || attempt === SUBSCRIPTION_ATTEMPTS) throw error;
      }
    }
  }

  private async applyOnce(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
  ): Promise<SubscriptionPaymentReceipt> {
    const found = await FeeTables.subscriptionInvoices.findOne(manager, anySubscription(), {
      provider: event.provider,
      providerReference: event.providerReference,
    });
    if (!found) {
      throw new Error('A claimed subscription payment event has no invoice.');
    }
    const scope = subscriptionsOf(found.organizationId);
    // The subscription's lock first, then its invoice: the order every writer keeps.
    const locked = await FeeTables.subscriptions.findOne(
      manager,
      scope,
      { id: found.subscriptionId },
      { lock: 'pessimistic_write' },
    );
    if (!locked) {
      throw new Error('A subscription invoice has no subscription.');
    }
    const events = manager.getRepository(SubscriptionPaymentEventEntity);
    const seen = await events.findOne({
      where: { provider: event.provider, providerEventId: event.id },
    });
    if (seen) {
      return { invoiceId: seen.invoiceId, outcome: seen.outcome, duplicate: true };
    }
    const now = this.clock.now();
    const subscription = await this.lifecycle.settle(manager, locked, now);
    const invoice = (await FeeTables.subscriptionInvoices.findOne(manager, scope, {
      id: found.id,
    }))!;
    const decision = decide(invoice, event);
    if (decision.outcome === 'paid') {
      await this.pay(manager, subscription, invoice, event, now);
    }
    if (decision.reason !== null) {
      await this.queue.fromEvent(manager, {
        outcome: decision.reason,
        kind: event.type.startsWith('dispute.') ? 'chargeback' : 'payment',
        event,
        invoiceId: null,
        subscriptionInvoiceId: invoice.id,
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
    subscription: OrganizationSubscriptionEntity,
    invoice: SubscriptionInvoiceEntity,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<void> {
    // No status in the criteria: an invoice settled already is the
    // database's to refuse (`subscription_invoices_settled_once`).
    await FeeTables.subscriptionInvoices.update(
      manager,
      subscriptionsOf(invoice.organizationId),
      { id: invoice.id },
      {
        status: SubscriptionInvoiceStatus.Paid,
        paidAt: now,
        paidByEvent: `${event.provider}:${event.id}`,
      },
    );
    await manager.query(
      `INSERT INTO subscription_periods
         (id, subscription_id, invoice_id, plan_version_id, kind, period, granted_at)
       VALUES ($1, $2, $3, $4, 'paid', daterange($5::date, $6::date, '[)'), $7)`,
      [
        randomUUID(),
        subscription.id,
        invoice.id,
        invoice.planVersionId,
        invoice.periodStart,
        invoice.periodEnd,
        now,
      ],
    );
    const total = Number(invoice.totalAmountMinor);
    await this.ledger.post(manager, {
      kind: LedgerPostingKind.SubscriptionPaid,
      currency: invoice.currency,
      idempotencyKey: `subscription_paid:${invoice.id}`,
      source: subscriptionInvoiceSource(invoice.id),
      externalReference: invoice.providerReference,
      reason: 'The payment provider verified a subscription payment.',
      effectiveAt: event.occurredAt,
      details: {
        provider: event.provider,
        providerEventId: event.id,
        subscriptionId: subscription.id,
        planVersionId: invoice.planVersionId,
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
    // The month is at the version it was billed at; a change scheduled for
    // it is now in force. A pending subscription goes live.
    await this.lifecycle.write(manager, subscription, {
      state: SubscriptionState.Live,
      planVersionId: invoice.planVersionId,
      scheduledPlanVersionId: null,
    });
    await this.audit.record(
      {
        action: AuditAction.SubscriptionInvoicePaid,
        actorType: 'system',
        organizationId: invoice.organizationId,
        targetType: 'subscription_invoice',
        targetId: invoice.id,
        metadata: {
          subscriptionId: subscription.id,
          provider: event.provider,
          providerEventId: event.id,
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
        },
      },
      manager,
    );
    await this.lifecycle.publish(manager, SubscriptionEvent.InvoicePaid, {
      organizationId: invoice.organizationId,
      subscriptionId: subscription.id,
      invoiceId: invoice.id,
      totalAmountMinor: total,
      currency: invoice.currency,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
    });
  }
}

interface Decision {
  readonly outcome: SubscriptionPaymentOutcome;
  readonly reason: SubscriptionPaymentEventEntity['reconciliationReason'];
  readonly note: string;
}

/** What an event does to an invoice as it stands under the subscription's lock. */
function decide(invoice: SubscriptionInvoiceEntity, event: VerifiedPaymentEvent): Decision {
  if (event.type.startsWith('dispute.')) {
    return {
      outcome: 'reconciliation',
      reason: 'subscription_dispute',
      note: `The provider reported ${event.type} for a subscription payment. Recorded for finance; nothing was reversed, and the subscription's months stand.`,
    };
  }
  if (event.type !== 'payment.succeeded') {
    return {
      outcome: 'recorded',
      reason: null,
      note: `The provider reported ${event.type}. The invoice is unchanged.`,
    };
  }
  if (invoice.status === SubscriptionInvoiceStatus.Paid) {
    return {
      outcome: 'reconciliation',
      reason: 'invoice_already_paid',
      note: 'A second payment arrived for an invoice already paid. No further month was granted.',
    };
  }
  if (invoice.status === SubscriptionInvoiceStatus.Void) {
    return {
      outcome: 'reconciliation',
      reason: 'invoice_void',
      note: `A payment arrived for an invoice voided as ${invoice.voidReason ?? 'void'}. No month was granted.`,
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
 * `POST /subscription-invoices/{invoiceId}/sandbox-payments`: what the
 * sandbox's hosted checkout does when the organization pays. It signs an
 * event and hands it to the same inbox a provider's delivery reaches; only
 * that event pays the invoice. There is no such route for a real provider.
 */
@Injectable()
export class PaySubscriptionInSandboxUseCase {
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
    outcome: SandboxSubscriptionPaymentRequest['outcome'],
  ): Promise<SubscriptionInvoiceEntity> {
    ensureSubscriptionBillingEnabled(this.config);
    if (this.config.payments.provider !== SANDBOX_PROVIDER) throw notFound('Sandbox payment');
    const invoice = await this.dataSource.transaction(async (manager) => {
      const found = await FeeTables.subscriptionInvoices.findOne(manager, anySubscription(), {
        id: invoiceId,
      });
      if (!found) throw notFound('Subscription invoice');
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.SubscriptionInvoicePay, {
        type: 'organization',
        id: found.organizationId,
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
    return (await FeeTables.subscriptionInvoices.findOne(
      this.dataSource.manager,
      anySubscription(),
      { id: invoiceId },
    ))!;
  }
}

const TICK_MS = 60_000;

/**
 * The subscription billing job (ADS-023 to ADS-026). It walks every open
 * subscription by a cursor on its id and, under each one's lock:
 *   - ends one cancelled whose cover is over, lapses one whose dunning
 *     sequence has completed unpaid, and ends one pending that long
 *     `never_paid`, voiding the unpaid invoice;
 *   - invoices a renewing subscription's next month seven days before it
 *     begins, a trial's first paid month included;
 *   - writes each step of the dunning sequence that has come due, once.
 * Two runs at once, on one node or two, take each subscription's lock in
 * turn, and the database holds one invoice per month however they meet.
 *
 * Nothing here grants or removes an entitlement: the database reads those
 * from the clock. A late run changes only when records and notices are
 * written.
 */
@Injectable()
export class SubscriptionBillingJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly lifecycle: SubscriptionLifecycle,
  ) {}

  @Interval('subscription-billing', TICK_MS)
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
    return this.runs.record('subscription-billing', async () => {
      const pageSize = this.config.catalogue.jobBatch;
      let after: string | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const page: OrganizationSubscriptionEntity[] = await FeeTables.subscriptions.find(
          this.dataSource.manager,
          anySubscription(),
          {
            where: {
              state: In([SubscriptionState.Pending, SubscriptionState.Live]),
              ...(after === null ? {} : { id: MoreThan(after) }),
            },
            order: { id: 'ASC' },
            take: pageSize,
          },
        );
        examined += page.length;
        for (const row of page) {
          if (await this.advance(row.organizationId, row.id)) {
            affected += 1;
          }
        }
        const last = page[page.length - 1];
        if (page.length < pageSize || !last) {
          break;
        }
        after = last.id;
      }
      return { examined, affected };
    });
  }

  private async advance(organizationId: string, subscriptionId: string): Promise<boolean> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', async (manager) => {
          const subscription = await FeeTables.subscriptions.findOne(
            manager,
            subscriptionsOf(organizationId),
            { id: subscriptionId },
            { lock: 'pessimistic_write' },
          );
          if (!subscription) return false;
          return this.lifecycle.advance(manager, subscription, this.clock.now());
        });
      } catch (error) {
        if (!isRetryableConflict(error) || attempt === SUBSCRIPTION_ATTEMPTS) throw error;
      }
    }
  }
}
