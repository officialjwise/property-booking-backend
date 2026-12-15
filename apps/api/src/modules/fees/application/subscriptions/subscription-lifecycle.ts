import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  DUNNING_SCHEDULE,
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
  addDays,
  dunningStepsDue,
  lapsesOn,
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
} from '../../infrastructure/subscription.entities';
import { SubscriptionCatalogue } from './subscription-plans.use-cases';
import {
  SubscriptionEvent,
  subscriptionsOf,
  type SubscriptionEventPayload,
} from './subscription-support';

/** The first day no paid month or trial covers; null before anything was granted. */
export async function coveredUntil(
  manager: EntityManager,
  subscriptionId: string,
): Promise<UtcDate | null> {
  const [row] = await manager.query<Array<{ until: string | null }>>(
    `SELECT to_char(max(upper(period)), 'YYYY-MM-DD') AS until
       FROM subscription_periods WHERE subscription_id = $1`,
    [subscriptionId],
  );
  return row?.until ?? null;
}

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

  /**
   * ADS-023: invoices the month that starts where the subscription's cover
   * ends, or, before anything was granted, on the day it began. Its price
   * is the version it will be billed at: the scheduled change, if any, else
   * the current version, unless that is a promotion that has ended by the
   * month's first day (ADS-026). The database refuses a second invoice for
   * the month, a second unpaid one, and one for any other month.
   */
  async issueNext(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    actor: SubscriptionActor,
    now: Date,
  ): Promise<SubscriptionInvoiceEntity> {
    const start =
      (await coveredUntil(manager, subscription.id)) ?? utcDateOf(subscription.startedAt);
    const chosen = await this.catalogue.version(
      manager,
      subscription.scheduledPlanVersionId ?? subscription.planVersionId,
    );
    if (!chosen) {
      throw new Error('A subscription names a plan version that does not exist.');
    }
    const siblings = (await this.catalogue.versionsOf(manager, chosen.plan.id)).filter(
      (version) => version.currency === chosen.version.currency,
    );
    const billed = versionForMonth(chosen.version, siblings, start);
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
   */
  async settle(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    now: Date,
  ): Promise<OrganizationSubscriptionEntity> {
    const today = utcDateOf(now);
    if (subscription.state === SubscriptionState.Pending) {
      if (today < lapsesOn(utcDateOf(subscription.startedAt))) return subscription;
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
    const covered = await coveredUntil(manager, subscription.id);
    if (covered === null) return subscription;
    if (subscription.cancelAtPeriodEnd) {
      // ADS-025: at the end of the cover, with no dunning.
      if (today < covered) return subscription;
      return this.close(
        manager,
        subscription,
        SubscriptionState.Ended,
        SubscriptionEndReason.Cancelled,
        now,
      );
    }
    // ADS-024: only once the sequence completes.
    if (today < lapsesOn(covered)) return subscription;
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
   */
  async advance(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    now: Date,
  ): Promise<boolean> {
    const settled = await this.settle(manager, subscription, now);
    if (settled.version !== subscription.version) return true;
    if (settled.state !== SubscriptionState.Pending && settled.state !== SubscriptionState.Live) {
      return false;
    }
    if (settled.cancelAtPeriodEnd) return false;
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
      wrote = (await this.dun(manager, settled, open, today, now)) || wrote;
    }
    return wrote;
  }

  /**
   * ADS-024: each step due for an unpaid month, written once per invoice,
   * with the day it fell due: a late run writes the step's day, not its own.
   */
  private async dun(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    invoice: SubscriptionInvoiceEntity,
    today: UtcDate,
    now: Date,
  ): Promise<boolean> {
    let wrote = false;
    for (const step of dunningStepsDue(invoice.periodStart, today)) {
      const written = await manager.query<Array<{ id: string }>>(
        `INSERT INTO subscription_dunning_notices (id, invoice_id, step, due_on, written_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (invoice_id, step) DO NOTHING
         RETURNING id`,
        [randomUUID(), invoice.id, step, addDays(invoice.periodStart, DUNNING_SCHEDULE[step]), now],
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
        lapsesOn: lapsesOn(invoice.periodStart),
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
