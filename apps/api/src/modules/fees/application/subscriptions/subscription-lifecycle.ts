import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  SUBSCRIPTION_DUNNING_DAYS,
  SubscriptionEndReason,
  SubscriptionInvoiceStatus,
  SubscriptionInvoiceVoidReason,
  SubscriptionState,
  type DunningStep,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import { PAYMENT_GATEWAY, type PaymentGateway } from '@/modules/payments/public';
import { invoiceFigures } from '../../domain/fee-rules';
import {
  monthFrom,
  nextMonthInvoicedBy,
  utcDateOf,
  versionForMonth,
  type UtcDate,
} from '../../domain/subscription-rules';
import { FeeTables } from '../../infrastructure/fee-tables';
import type {
  OrganizationSubscriptionEntity,
  SubscriptionInvoiceEntity,
  SubscriptionPlanVersionEntity,
} from '../../infrastructure/subscription.entities';
import { coverOf, coveredUntil, dunningClockReaches, dunningStepsOf } from './subscription-cover';
import { SubscriptionCatalogue } from './subscription-plans.use-cases';
import {
  SubscriptionEvent,
  subscriptionsOf,
  type SubscriptionEventPayload,
} from './subscription-support';

/** The open subscription of an organization, locked for a change, or null. */
export function lockOpenSubscription(
  manager: EntityManager,
  organizationId: string,
): Promise<OrganizationSubscriptionEntity | null> {
  return FeeTables.subscriptions.findOne(
    manager,
    subscriptionsOf(organizationId),
    [{ state: SubscriptionState.Pending }, { state: SubscriptionState.Live }],
    { lock: 'pessimistic_write' },
  );
}

/**
 * Every invoice for one month of a subscription: the open one and any it
 * replaced, at an upgrade or a scheduled change. Their dunning steps are the
 * month's (ADS-024).
 */
export async function invoiceIdsForMonth(
  manager: EntityManager,
  subscription: OrganizationSubscriptionEntity,
  periodStart: string,
): Promise<string[]> {
  const invoices = await FeeTables.subscriptionInvoices.find(
    manager,
    subscriptionsOf(subscription.organizationId),
    { where: { subscriptionId: subscription.id, periodStart } },
  );
  return invoices.map((invoice) => invoice.id);
}

/** Who acted: a person, or the billing job, which nobody asked. */
export type SubscriptionActor = string | null;

/**
 * Moves a subscription through its life (ADS-023 to ADS-025). Every caller
 * holds the subscription's row lock first, then touches its invoices: one
 * lock order, so a payment, a change and the billing job never deadlock.
 *
 * `settle` brings a subscription to where the clock has put it, so what a
 * request does never depends on whether the job has run: a cancelled
 * subscription past its cover ends; a live one whose dunning sequence has
 * completed lapses; a pending one unpaid that long ends `never_paid`.
 * Entitlements never wait on this: the database reads them from the clock.
 */
@Injectable()
export class SubscriptionLifecycle {
  constructor(
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly catalogue: SubscriptionCatalogue,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  openInvoiceOf(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
  ): Promise<SubscriptionInvoiceEntity | null> {
    return FeeTables.subscriptionInvoices.findOne(
      manager,
      subscriptionsOf(subscription.organizationId),
      { subscriptionId: subscription.id, status: SubscriptionInvoiceStatus.Issued },
    );
  }

  /** The month the next invoice is for: where the cover ends, or, before anything was granted, the day it began. */
  async nextMonthOf(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
  ): Promise<UtcDate> {
    return (await coveredUntil(manager, subscription.id)) ?? utcDateOf(subscription.startedAt);
  }

  /**
   * The version the month starting on `start` is invoiced at: the scheduled
   * change from the month it applies to, which is the next month unless a
   * downgrade waits for an upgrade to be carried (ADR-0010), else the
   * subscription's own version; unless that is a promotion that has ended by
   * the month's first day (ADS-026).
   */
  async versionFor(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    start: UtcDate,
  ): Promise<SubscriptionPlanVersionEntity> {
    const scheduled =
      subscription.scheduledPlanVersionId !== null &&
      (subscription.scheduledFrom === null || start >= subscription.scheduledFrom)
        ? subscription.scheduledPlanVersionId
        : null;
    const chosen = await this.catalogue.version(manager, scheduled ?? subscription.planVersionId);
    if (!chosen) {
      throw new Error('A subscription names a plan version that does not exist.');
    }
    const siblings = (await this.catalogue.versionsOf(manager, chosen.plan.id)).filter(
      (version) => version.currency === chosen.version.currency,
    );
    return versionForMonth(chosen.version, siblings, start);
  }

  /**
   * ADS-023: invoices the next month, at the version it is billed at. The
   * database refuses a second invoice for the month, a second unpaid one, one
   * for any other month, and one cheaper than an upgrade no invoice has
   * charged yet (`subscription_invoices_upgrade_carried`).
   */
  async issueNext(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    actor: SubscriptionActor,
    now: Date,
  ): Promise<SubscriptionInvoiceEntity> {
    const start = await this.nextMonthOf(manager, subscription);
    const billed = await this.versionFor(manager, subscription, start);
    const period = monthFrom(start);
    const figures = invoiceFigures(Number(billed.priceMinor), billed.taxTreatment);
    const id = randomUUID();
    const { providerReference } = this.gateway.createSubscriptionIntent({
      invoiceId: id,
      amountMinor: figures.totalMinor,
      currency: billed.currency,
    });
    const invoice: SubscriptionInvoiceEntity = {
      id,
      subscriptionId: subscription.id,
      organizationId: subscription.organizationId,
      planVersionId: billed.id,
      currency: billed.currency,
      feeAmountMinor: String(figures.feeMinor),
      taxTreatment: billed.taxTreatment,
      taxAmountMinor: String(figures.taxMinor),
      totalAmountMinor: String(figures.totalMinor),
      periodStart: period.start,
      periodEnd: period.end,
      status: SubscriptionInvoiceStatus.Issued,
      provider: this.gateway.provider,
      providerReference,
      issuedAt: now,
      paidAt: null,
      paidByEvent: null,
      voidedAt: null,
      voidReason: null,
    };
    await FeeTables.subscriptionInvoices.insert(
      manager,
      subscriptionsOf(subscription.organizationId),
      invoice,
    );
    await this.audit.record(
      {
        action: AuditAction.SubscriptionInvoiceIssued,
        actorType: actor === null ? 'system' : 'user',
        actorId: actor,
        organizationId: subscription.organizationId,
        targetType: 'subscription_invoice',
        targetId: id,
        metadata: {
          subscriptionId: subscription.id,
          planVersionId: billed.id,
          currency: billed.currency,
          totalAmountMinor: figures.totalMinor,
          periodStart: period.start,
          periodEnd: period.end,
        },
      },
      manager,
    );
    await this.publish(manager, SubscriptionEvent.InvoiceIssued, {
      organizationId: subscription.organizationId,
      subscriptionId: subscription.id,
      invoiceId: id,
      totalAmountMinor: figures.totalMinor,
      currency: billed.currency,
      periodStart: period.start,
      periodEnd: period.end,
      firstInvoice: subscription.state === SubscriptionState.Pending,
    });
    return invoice;
  }

  /**
   * Voids the subscription's unpaid invoice, if it has one. No status in the
   * criteria: one a payment settled first is the database's to refuse
   * (`subscription_invoices_settled_once`), never a row this skips.
   */
  async voidOpen(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    reason: SubscriptionInvoiceVoidReason,
    actor: SubscriptionActor,
    now: Date,
  ): Promise<SubscriptionInvoiceEntity | null> {
    const open = await this.openInvoiceOf(manager, subscription);
    if (!open) return null;
    await FeeTables.subscriptionInvoices.update(
      manager,
      subscriptionsOf(subscription.organizationId),
      { id: open.id },
      { status: SubscriptionInvoiceStatus.Void, voidedAt: now, voidReason: reason },
    );
    await this.audit.record(
      {
        action: AuditAction.SubscriptionInvoiceVoided,
        actorType: actor === null ? 'system' : 'user',
        actorId: actor,
        organizationId: subscription.organizationId,
        targetType: 'subscription_invoice',
        targetId: open.id,
        metadata: { subscriptionId: subscription.id, periodStart: open.periodStart, reason },
      },
      manager,
    );
    return open;
  }

  /** Writes a change to a locked subscription, counting its version on. */
  async write(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    patch: Partial<OrganizationSubscriptionEntity>,
  ): Promise<OrganizationSubscriptionEntity> {
    const next = { ...subscription, ...patch, version: subscription.version + 1 };
    const changed = await FeeTables.subscriptions.update(
      manager,
      subscriptionsOf(subscription.organizationId),
      { id: subscription.id, version: subscription.version },
      { ...patch, version: next.version },
    );
    if (changed !== 1) {
      throw new Error('A locked subscription changed under its lock.');
    }
    return next;
  }

  /**
   * Brings a locked subscription to where the clock has put it. Returns it
   * as it now stands.
   *
   * The dunning sequence's days are counted on a clock that stops while fee
   * collection is off (ADS-024, FEE-017), so a pause postpones a lapse and
   * a never-paid end, and never undoes one already due.
   */
  async settle(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    now: Date,
  ): Promise<OrganizationSubscriptionEntity> {
    if (subscription.state === SubscriptionState.Pending) {
      const ends = await dunningClockReaches(
        manager,
        utcDateOf(subscription.startedAt),
        SUBSCRIPTION_DUNNING_DAYS,
        now,
      );
      if (now < ends) return subscription;
      // ADS-024's days, applied to a first invoice: unpaid when the sequence
      // would complete, the subscription ends having granted nothing.
      await this.voidOpen(
        manager,
        subscription,
        SubscriptionInvoiceVoidReason.NeverPaid,
        null,
        now,
      );
      return this.close(
        manager,
        subscription,
        SubscriptionState.Ended,
        SubscriptionEndReason.NeverPaid,
        now,
      );
    }
    if (subscription.state !== SubscriptionState.Live) return subscription;
    const cover = await coverOf(manager, subscription.id, now);
    if (subscription.cancelAtPeriodEnd) {
      // ADS-025: at the end of the cover, with no dunning.
      if (utcDateOf(now) < cover.coveredUntil) return subscription;
      return this.close(
        manager,
        subscription,
        SubscriptionState.Ended,
        SubscriptionEndReason.Cancelled,
        now,
      );
    }
    // ADS-024: only once the sequence completes; at once after a cover a
    // chargeback cut short (FEE-019), which has no sequence. A gap a
    // chargeback left before a later period is not the cover's end.
    if (now < cover.endsAt) return subscription;
    await this.voidOpen(manager, subscription, SubscriptionInvoiceVoidReason.Lapsed, null, now);
    return this.close(
      manager,
      subscription,
      SubscriptionState.Lapsed,
      SubscriptionEndReason.Lapsed,
      now,
    );
  }

  /** Ends, or lapses, a locked subscription, and tells its organization. */
  async close(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    state: typeof SubscriptionState.Ended | typeof SubscriptionState.Lapsed,
    reason: SubscriptionEndReason,
    now: Date,
    actor: SubscriptionActor = null,
  ): Promise<OrganizationSubscriptionEntity> {
    const closed = await this.write(manager, subscription, {
      state,
      endedAt: now,
      endReason: reason,
    });
    await this.audit.record(
      {
        action: AuditAction.SubscriptionClosed,
        actorType: actor === null ? 'system' : 'user',
        actorId: actor,
        organizationId: subscription.organizationId,
        targetType: 'subscription',
        targetId: subscription.id,
        metadata: { fromState: subscription.state, toState: state, reason },
      },
      manager,
    );
    await this.publish(
      manager,
      state === SubscriptionState.Lapsed ? SubscriptionEvent.Lapsed : SubscriptionEvent.Ended,
      {
        organizationId: subscription.organizationId,
        subscriptionId: subscription.id,
        endReason: reason,
      },
    );
    return closed;
  }

  /**
   * The billing job's step for one locked subscription: settle it; then, for
   * one that renews, invoice its next month once it is close enough, and
   * write each step of the dunning sequence that has come due for an unpaid
   * month, once. Returns whether anything was written.
   *
   * While fee collection is off it only settles: nothing can be paid, so
   * nothing is invoiced and nobody is told to pay (ADS-024, FEE-017).
   */
  async advance(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    now: Date,
    collecting: boolean,
  ): Promise<boolean> {
    const settled = await this.settle(manager, subscription, now);
    if (settled.version !== subscription.version) return true;
    if (settled.state !== SubscriptionState.Pending && settled.state !== SubscriptionState.Live) {
      return false;
    }
    if (settled.cancelAtPeriodEnd || !collecting) return false;
    const today = utcDateOf(now);
    let wrote = false;
    let open = await this.openInvoiceOf(manager, settled);
    if (!open && settled.state === SubscriptionState.Live) {
      const covered = await coveredUntil(manager, settled.id);
      if (covered !== null && nextMonthInvoicedBy(covered, today)) {
        open = await this.issueNext(manager, settled, null, now);
        wrote = true;
      }
    }
    if (open && open.periodStart <= today) {
      wrote = (await this.dun(manager, settled, open, now)) || wrote;
    }
    return wrote;
  }

  /**
   * ADS-024: each step due for an unpaid month, written once per invoice,
   * with the day it fell due: a late run writes the step's day, not its own.
   * A step falls due on the dunning clock, which stood still while fee
   * collection was off.
   */
  private async dun(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    invoice: SubscriptionInvoiceEntity,
    now: Date,
  ): Promise<boolean> {
    let wrote = false;
    const lapsesOn = utcDateOf(
      await dunningClockReaches(manager, invoice.periodStart, SUBSCRIPTION_DUNNING_DAYS, now),
    );
    // Once per month: an invoice that replaced another for the same month,
    // at an upgrade or a scheduled change, takes over its sequence where it
    // stood, and is not told again what the replaced one was. The caller
    // holds the subscription's lock, so no invoice for the month is added
    // meanwhile.
    const month = await invoiceIdsForMonth(manager, subscription, invoice.periodStart);
    for (const { step, dueAt } of await dunningStepsOf(manager, invoice.periodStart, now)) {
      if (dueAt > now) continue;
      const written = await manager.query<Array<{ id: string }>>(
        `INSERT INTO subscription_dunning_notices (id, invoice_id, step, due_on, written_at)
         SELECT $1, $2, $3::text, $4, $5
          WHERE NOT EXISTS (
                SELECT 1 FROM subscription_dunning_notices
                 WHERE invoice_id = ANY($6::uuid[]) AND step = $3::text)
         ON CONFLICT (invoice_id, step) DO NOTHING
         RETURNING id`,
        [randomUUID(), invoice.id, step, utcDateOf(dueAt), now, month],
      );
      if (written.length === 0) continue;
      wrote = true;
      await this.publish(manager, SubscriptionEvent.PaymentOverdue, {
        organizationId: subscription.organizationId,
        subscriptionId: subscription.id,
        invoiceId: invoice.id,
        totalAmountMinor: Number(invoice.totalAmountMinor),
        currency: invoice.currency,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        step: step satisfies DunningStep,
        lapsesOn,
        firstInvoice: subscription.state === SubscriptionState.Pending,
      });
    }
    return wrote;
  }

  async publish(
    manager: EntityManager,
    eventType: SubscriptionEvent,
    payload: SubscriptionEventPayload,
  ): Promise<void> {
    await this.outbox.publish(
      {
        aggregateType: 'subscription',
        aggregateId: payload.subscriptionId,
        eventType,
        payload: { ...payload },
      },
      manager,
    );
  }
}
