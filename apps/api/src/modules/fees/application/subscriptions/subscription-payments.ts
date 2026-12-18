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
import { DataSource, In, IsNull, MoreThan, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
import { notFound } from '@/common/errors/app-error';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { Ledger, LedgerQueries, credit, debit, platformAccount } from '@/modules/ledger/public';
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
  type SubscriptionImmediateUpgradeEntity,
  type SubscriptionInvoiceEntity,
} from '../../infrastructure/subscription.entities';
import { utcDateOf } from '../../domain/subscription-rules';
import { databaseRefusal } from '../fee-support';
import { FeeReconciliationQueue } from '../fee-reconciliation.use-cases';
import { FeeCollectionPauses } from '../fee-collection-pauses';
import { SubscriptionLifecycle } from './subscription-lifecycle';
import {
  SUBSCRIPTION_ATTEMPTS,
  SubscriptionEvent,
  anySubscription,
  ensureSubscriptionBillingEnabled,
  immediateUpgradeAvailable,
  isSubscriptionReference,
  lockUpgradeFlag,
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
  'subscription_chargebacks_once_per_invoice',
  'subscription_chargebacks_once_per_event',
  // A payment committed while this chargeback read the invoice unpaid: run
  // again, find it paid, and reverse it.
  'subscription_chargebacks_reversed',
  // The same, for the immediate upgrade that payment carried: run again,
  // find it carried, and record it again. Backstops: every writer of the
  // flag takes its lock first.
  'subscription_chargebacks_upgrade_reinstated',
  'subscription_immediate_upgrades_one_uncarried',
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
 * `processing` and `failed` are recorded and change nothing.
 *
 * **A lost dispute is a chargeback** (FEE-019's shape, which the product
 * owner extended to subscriptions on 2026-12-15). For the invoice's exact
 * total, on an invoice not void, in one transaction:
 *   - the event is recorded `charged_back`;
 *   - `subscription_chargebacks` records it, ending the month the payment
 *     bought on today's date, or before the month began. No period's row is
 *     touched;
 *   - the invoice's `subscription_paid` is reversed, if it was paid;
 *   - an immediate upgrade the invoice carried is recorded again, beside it
 *     (`recordUpgradeAgain`): the courtesy goes back with the money;
 *   - the organization is told, and the subscription is settled again: with
 *     no later month paid for, it lapses at once, because a cover a
 *     chargeback cut short has no dunning sequence.
 * A payment that arrives after its chargeback pays the invoice and is
 * reversed in the same transaction, and grants a month that covers nothing
 * from the chargeback's day. The database refuses at commit a paid invoice
 * with a chargeback and no reversal (`subscription_chargebacks_reversed`).
 *
 * Other disputes change nothing and are queued for finance as
 * `subscription_dispute`: one opened or won; one lost for money that paid
 * nothing; and one lost after the provider reported it won. A report after
 * the chargeback is recorded, and queued only if it says the dispute was won.
 */
@Injectable()
export class ApplySubscriptionPaymentUseCase implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly router: PaymentEventRouter,
    private readonly ledger: Ledger,
    private readonly postings: LedgerQueries,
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
        if (!lost || attempt === SUBSCRIPTION_ATTEMPTS) throw refusingLostConflict(error);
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
    const [history] = await manager.query<Array<{ charged_back: boolean; won: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM subscription_chargebacks WHERE invoice_id = $1) AS charged_back,
              EXISTS (SELECT 1 FROM subscription_payment_events
                       WHERE invoice_id = $1 AND type = 'dispute.won') AS won`,
      [invoice.id],
    );
    const decision = decide(invoice, event, {
      chargedBack: history!.charged_back,
      disputeWon: history!.won,
    });
    // Recorded first: a chargeback is the lost dispute's, and names it.
    const eventId = randomUUID();
    await events.insert({
      id: eventId,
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
    if (decision.outcome === 'paid') {
      const paid = await this.pay(
        manager,
        subscription,
        invoice,
        event,
        now,
        history!.charged_back,
      );
      if (history!.charged_back) {
        await this.lifecycle.settle(manager, paid, now);
      }
    }
    if (decision.outcome === 'charged_back') {
      await this.chargeBack(manager, subscription, invoice, eventId, event, now);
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
    return { invoiceId: invoice.id, outcome: decision.outcome, duplicate: false };
  }

  /**
   * FEE-019 for a subscription: records the chargeback beside the month the
   * payment bought, ending it today or before it began; reverses the
   * payment if the invoice was paid; tells the organization; and settles the
   * subscription, which lapses at once if no later month covers it. A month
   * an upgrade had already ended loses nothing more, and the notice says so:
   * an ending the earlier upgrade rule recorded (ADR-0010). An upgrade no
   * longer ends a month; one it raised to a dearer version ends here like
   * any other.
   */
  private async chargeBack(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    invoice: SubscriptionInvoiceEntity,
    eventId: string,
    event: VerifiedPaymentEvent,
    now: Date,
  ): Promise<void> {
    const today = utcDateOf(now);
    const endsOn = today > invoice.periodStart ? today : invoice.periodStart;
    // An upgrade under the earlier rule may have ended the month already, by
    // a record beside it. None is written now, but those written stand.
    const [upgraded] = await manager.query<Array<{ ends_on: string }>>(
      `SELECT to_char(e.ends_on, 'YYYY-MM-DD') AS ends_on
         FROM subscription_period_endings e
         JOIN subscription_periods p ON p.id = e.period_id
        WHERE p.invoice_id = $1`,
      [invoice.id],
    );
    const chargebackId = randomUUID();
    await manager.query(
      `INSERT INTO subscription_chargebacks
         (id, event_id, invoice_id, subscription_id, amount_minor, currency, ends_on,
          charged_back_at, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        chargebackId,
        eventId,
        invoice.id,
        invoice.subscriptionId,
        event.amountMinor,
        event.currency,
        endsOn,
        event.occurredAt,
        now,
      ],
    );
    // Read as unpaid, the payment that arrives later posts the reversal; one
    // that committed while this ran is the database's to find at commit.
    const reversalPostingId =
      invoice.status === SubscriptionInvoiceStatus.Paid
        ? await this.reverse(manager, invoice.id)
        : null;
    const upgradeRecordedAgain = await this.recordUpgradeAgain(manager, invoice, chargebackId, now);
    await this.audit.record(
      {
        action: AuditAction.SubscriptionInvoiceChargedBack,
        actorType: 'system',
        organizationId: invoice.organizationId,
        targetType: 'subscription_invoice',
        targetId: invoice.id,
        metadata: {
          subscriptionId: invoice.subscriptionId,
          providerEventId: event.id,
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
          endsOn,
          reversalPostingId,
          ...(upgradeRecordedAgain === null
            ? {}
            : { immediateUpgradeRecordedAgain: upgradeRecordedAgain }),
        },
      },
      manager,
    );
    await this.lifecycle.publish(manager, SubscriptionEvent.ChargedBack, {
      organizationId: invoice.organizationId,
      subscriptionId: invoice.subscriptionId,
      invoiceId: invoice.id,
      totalAmountMinor: Number(invoice.totalAmountMinor),
      currency: invoice.currency,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      endsOn,
      upgradedOn: upgraded?.ends_on,
    });
    await this.lifecycle.settle(manager, subscription, now);
  }

  /**
   * The product owner, 2026-12-18: the money came back, so the courtesy it
   * bought goes back too. If this invoice carried the organization's
   * immediate upgrade, the upgrade is recorded again beside the chargeback,
   * keeping its version, instant and person, and never editing the row the
   * invoice carried (FEE-019's shape). The carry rule then reads it as it read
   * the first: an invoice already paid that the rule accepts, and that
   * carries no other upgrade, carries it at once, the earliest first;
   * otherwise it is the flag again, and the organization's next upgrade
   * waits for its invoice. The flag is one per organization: set already, it
   * stays as it is, and nothing more is recorded.
   * `subscription_chargebacks_upgrade_reinstated` holds this at commit.
   */
  private async recordUpgradeAgain(
    manager: EntityManager,
    invoice: SubscriptionInvoiceEntity,
    chargebackId: string,
    now: Date,
  ): Promise<string | null> {
    const scope = subscriptionsOf(invoice.organizationId);
    const undone = await FeeTables.immediateUpgrades.findOne(manager, scope, {
      carriedByInvoiceId: invoice.id,
    });
    if (!undone) return null;
    await lockUpgradeFlag(manager, invoice.organizationId);
    const carrier = await this.earliestCarrier(manager, undone);
    if (carrier === null && !(await immediateUpgradeAvailable(manager, invoice.organizationId))) {
      return null;
    }
    const id = randomUUID();
    await FeeTables.immediateUpgrades.insert(manager, scope, {
      id,
      organizationId: undone.organizationId,
      subscriptionId: undone.subscriptionId,
      upgradedTo: undone.upgradedTo,
      takenAt: undone.takenAt,
      takenBy: undone.takenBy,
      carriedByInvoiceId: carrier,
      carriedAt: carrier === null ? null : now,
      reinstatesId: undone.id,
      reinstatedByChargebackId: chargebackId,
      reinstatedAt: now,
    });
    return id;
  }

  /**
   * The earliest invoice of the organization already paid that the carry
   * rule accepts for this upgrade, and that carries no other: one month at
   * the upgraded price pays for one courtesy
   * (`subscription_immediate_upgrades_one_per_invoice`).
   */
  private async earliestCarrier(
    manager: EntityManager,
    upgrade: SubscriptionImmediateUpgradeEntity,
  ): Promise<string | null> {
    const scope = subscriptionsOf(upgrade.organizationId);
    const paid = await FeeTables.subscriptionInvoices.find(manager, scope, {
      where: { status: SubscriptionInvoiceStatus.Paid },
      order: { paidAt: 'ASC', id: 'ASC' },
    });
    for (const candidate of paid) {
      const [verdict] = await manager.query<Array<{ carries: boolean }>>(
        `SELECT pmtp_subscription_upgrade_carried_by($1, $2, $3, $4) AS carries`,
        [upgrade.organizationId, upgrade.upgradedTo, upgrade.takenAt, candidate.id],
      );
      if (
        verdict?.carries &&
        (await FeeTables.immediateUpgrades.count(manager, scope, {
          carriedByInvoiceId: candidate.id,
        })) === 0
      ) {
        return candidate.id;
      }
    }
    return null;
  }

  /**
   * Reverses the `subscription_paid` posting of a charged-back invoice,
   * once: the ledger keys a reversal by the posting it reverses. Both the
   * chargeback and a payment that arrives after it come here.
   */
  private async reverse(manager: EntityManager, invoiceId: string): Promise<string> {
    const paid = await this.postings.bySource(
      subscriptionInvoiceSource(invoiceId),
      LedgerPostingKind.SubscriptionPaid,
      manager,
    );
    if (!paid) {
      throw new Error(
        `Charged-back subscription invoice ${invoiceId} is paid and has no subscription_paid posting.`,
      );
    }
    if (paid.reversedByPostingId) return paid.reversedByPostingId;
    const reversal = await this.ledger.reverse(
      manager,
      paid.posting.id,
      'The payer’s bank charged the subscription payment back (FEE-019, extended to subscriptions on 2026-12-15).',
      null,
    );
    return reversal.postingId;
  }

  private async pay(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    invoice: SubscriptionInvoiceEntity,
    event: VerifiedPaymentEvent,
    now: Date,
    chargedBack: boolean,
  ): Promise<OrganizationSubscriptionEntity> {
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
    // The provider charged this payment back before it reached the platform:
    // the payment is reversed now, and its month covers nothing from the
    // chargeback's day (FEE-019).
    if (chargedBack) {
      await this.reverse(manager, invoice.id);
    }
    // The month is at the version it was billed at; a change scheduled for
    // it is now in force. A downgrade waiting for a later month stays
    // scheduled: this is the invoice that carries the upgrade (ADR-0010). A
    // pending subscription goes live.
    const waits =
      subscription.scheduledFrom !== null &&
      invoice.periodStart < subscription.scheduledFrom &&
      subscription.scheduledPlanVersionId !== invoice.planVersionId;
    const written = await this.lifecycle.write(manager, subscription, {
      state: SubscriptionState.Live,
      planVersionId: invoice.planVersionId,
      ...(waits ? {} : { scheduledPlanVersionId: null, scheduledFrom: null }),
    });
    const carried = await this.carryImmediateUpgrade(manager, invoice, now);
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
          ...(carried === null ? {} : { immediateUpgradeCarried: carried }),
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
    return written;
  }

  /**
   * Carries the organization's immediate upgrade when this invoice, just
   * paid, is one at its price (`pmtp_subscription_upgrade_carried_by`), so
   * its next upgrade is in force at once again (ADR-0010, 2026-12-16). The
   * upgrade may have been taken on an earlier subscription: cancelling and
   * subscribing again leaves it to be carried. A payment the provider had
   * charged back already carries nothing. The guard on
   * `subscription_immediate_upgrades` checks the invoice again. Read under the
   * flag's lock: a chargeback recording an upgrade again, on another of the
   * organization's subscriptions, then either sees this payment or is seen
   * by it.
   */
  private async carryImmediateUpgrade(
    manager: EntityManager,
    invoice: SubscriptionInvoiceEntity,
    now: Date,
  ): Promise<string | null> {
    const scope = subscriptionsOf(invoice.organizationId);
    await lockUpgradeFlag(manager, invoice.organizationId);
    const uncarried = await FeeTables.immediateUpgrades.findOne(manager, scope, {
      carriedAt: IsNull(),
    });
    if (!uncarried) return null;
    const [verdict] = await manager.query<Array<{ carries: boolean }>>(
      `SELECT pmtp_subscription_upgrade_carried_by($1, $2, $3, $4) AS carries`,
      [invoice.organizationId, uncarried.upgradedTo, uncarried.takenAt, invoice.id],
    );
    if (!verdict?.carries) return null;
    await FeeTables.immediateUpgrades.update(
      manager,
      scope,
      { id: uncarried.id, carriedAt: IsNull() },
      { carriedByInvoiceId: invoice.id, carriedAt: now },
    );
    return uncarried.id;
  }
}

interface Decision {
  readonly outcome: SubscriptionPaymentOutcome;
  readonly reason: SubscriptionPaymentEventEntity['reconciliationReason'];
  readonly note: string;
}

/** What an event does to an invoice as it stands under the subscription's lock. */
function decide(
  invoice: SubscriptionInvoiceEntity,
  event: VerifiedPaymentEvent,
  history: { readonly chargedBack: boolean; readonly disputeWon: boolean },
): Decision {
  if (event.type.startsWith('dispute.')) {
    return decideDispute(invoice, event, history);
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
  return history.chargedBack
    ? {
        outcome: 'paid',
        reason: null,
        note: 'The verified payment paid the invoice, which the provider had already charged back: it was reversed at once, and its month covers nothing from the chargeback.',
      }
    : { outcome: 'paid', reason: null, note: 'The verified payment paid the invoice.' };
}

/** A dispute: a chargeback when lost for the invoice's money, else recorded for finance. */
function decideDispute(
  invoice: SubscriptionInvoiceEntity,
  event: VerifiedPaymentEvent,
  history: { readonly chargedBack: boolean; readonly disputeWon: boolean },
): Decision {
  if (history.chargedBack) {
    return event.type === 'dispute.won'
      ? {
          outcome: 'reconciliation',
          reason: 'subscription_dispute',
          note: 'The provider reported the dispute won after the payment was charged back. Nothing was restored; finance decides.',
        }
      : {
          outcome: 'recorded',
          reason: null,
          note: `The payment was charged back already; this ${event.type} report changes nothing.`,
        };
  }
  if (event.type !== 'dispute.lost') {
    return {
      outcome: 'reconciliation',
      reason: 'subscription_dispute',
      note: `The provider reported ${event.type} for a subscription payment. Recorded for finance. Nothing moves unless the dispute is lost, which ends the month the payment bought.`,
    };
  }
  if (history.disputeWon) {
    return {
      outcome: 'reconciliation',
      reason: 'subscription_dispute',
      note: 'The provider reported the dispute lost after reporting it won. Nothing was reversed; finance decides.',
    };
  }
  if (invoice.status === SubscriptionInvoiceStatus.Void) {
    return {
      outcome: 'reconciliation',
      reason: 'subscription_dispute',
      note: 'A lost dispute of a payment of a voided invoice, which paid nothing. No month to end, nothing to reverse.',
    };
  }
  if (
    event.amountMinor !== Number(invoice.totalAmountMinor) ||
    event.currency !== invoice.currency
  ) {
    return {
      outcome: 'reconciliation',
      reason: 'subscription_dispute',
      note: 'A lost dispute for an amount that is not the invoice’s total. The invoice and its month are unchanged.',
    };
  }
  return {
    outcome: 'charged_back',
    reason: null,
    note: 'The dispute was lost: the payment was reversed and the month it paid for ended.',
  };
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
 * Each run first records whether fee collection is on
 * (`fee_collection_pauses`). While it is off, the run only settles: nothing
 * is invoiced and no dunning step is written, and the dunning clock stands
 * still until collection resumes (ADS-024, FEE-017).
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
    private readonly pauses: FeeCollectionPauses,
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
      // ADS-024, FEE-017: whether the platform can collect, recorded first,
      // so the dunning clock this run reads stops or resumes from now.
      const collecting = this.config.features.payments;
      await this.pauses.observe(this.dataSource.manager, collecting, this.clock.now());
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
          if (await this.advance(row.organizationId, row.id, collecting)) {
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

  private async advance(
    organizationId: string,
    subscriptionId: string,
    collecting: boolean,
  ): Promise<boolean> {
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
          return this.lifecycle.advance(manager, subscription, this.clock.now(), collecting);
        });
      } catch (error) {
        if (!isRetryableConflict(error) || attempt === SUBSCRIPTION_ATTEMPTS)
          throw refusingLostConflict(error);
      }
    }
  }
}
