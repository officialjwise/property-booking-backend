import { ErrorCode, type DunningStep } from '@officialjwise/property-booking-contracts';
import { IsNull, type EntityManager } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import type { AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { FeeTables } from '../../infrastructure/fee-tables';

/**
 * `FEATURE_PAYMENTS` says whether the platform may collect at all. Off, no
 * subscription is sold and no plan changed to: a month nobody can pay for
 * would lapse unpaid (the reasoning of FEE-017). Cancelling is never
 * refused.
 */
export function ensureSubscriptionBillingEnabled(config: AppConfig): void {
  if (!config.features.payments) {
    throw new AppError(
      ErrorCode.SUBSCRIPTION_BILLING_OFF,
      'Subscriptions are billed through the payment provider, which is switched off.',
    );
  }
}

/** An organization's subscriptions and invoices, reached for work already authorized on it. */
export function subscriptionsOf(organizationId: string): OrganizationScope {
  return OrganizationScope.forSystem('subscription-billing', [organizationId]);
}

/**
 * Every organization's subscriptions and invoices: for the billing job, and
 * to find an invoice by its id or its provider reference before deciding who
 * may see it.
 */
export function anySubscription(): OrganizationScope {
  return OrganizationScope.forSystem('subscription-billing');
}

/**
 * ADR-0010, as the product owner settled it on 2026-12-16: whether the
 * organization may take an upgrade at once. Not while it has an immediate
 * upgrade that no invoice at the upgraded price has carried yet, on this
 * subscription or an earlier one: then its next upgrade waits for its
 * invoice. One flag, checked once, when an upgrade is asked for; cancelling
 * and subscribing again does not reset it. The database holds one such
 * upgrade per organization (`subscription_immediate_upgrades_one_uncarried`).
 */
/**
 * The organization's immediate-upgrade flag, held to the end of the
 * transaction. Whoever reads the flag to carry it, record it again or spend
 * it takes this first, after the subscription's lock, so a payment, a
 * chargeback and an upgrade on two subscriptions of one organization never
 * each read the flag blind to the other (the product owner, 2026-12-18).
 */
export async function lockUpgradeFlag(
  manager: EntityManager,
  organizationId: string,
): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `subscription-upgrade-flag:${organizationId}`,
  ]);
}

export async function immediateUpgradeAvailable(
  manager: EntityManager,
  organizationId: string,
): Promise<boolean> {
  const uncarried = await FeeTables.immediateUpgrades.count(
    manager,
    subscriptionsOf(organizationId),
    { carriedAt: IsNull() },
  );
  return uncarried === 0;
}

/**
 * The ledger source a subscription payment posts under: one
 * `subscription_paid` per invoice, reversed at most once, by a chargeback.
 */
export function subscriptionInvoiceSource(invoiceId: string): { type: string; id: string } {
  return { type: 'subscription_invoice', id: invoiceId };
}

/** Whether a provider reference is one a subscription invoice was issued with. */
export async function isSubscriptionReference(
  manager: EntityManager,
  provider: string,
  providerReference: string,
): Promise<boolean> {
  const invoice = await FeeTables.subscriptionInvoices.findOne(manager, anySubscription(), {
    provider,
    providerReference,
  });
  return invoice !== null;
}

/**
 * The events subscriptions publish through the outbox, in the transaction
 * that caused them. Each becomes a notice to the organization. Payloads
 * carry identifiers, dates and amounts only.
 */
export const SubscriptionEvent = {
  InvoiceIssued: 'subscription.invoice_issued',
  InvoicePaid: 'subscription.invoice_paid',
  PaymentOverdue: 'subscription.payment_overdue',
  Lapsed: 'subscription.lapsed',
  Ended: 'subscription.ended',
  ChargedBack: 'subscription.charged_back',
} as const;
export type SubscriptionEvent = (typeof SubscriptionEvent)[keyof typeof SubscriptionEvent];

export interface SubscriptionEventPayload {
  readonly organizationId: string;
  readonly subscriptionId: string;
  readonly invoiceId?: string;
  readonly totalAmountMinor?: number;
  readonly currency?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  /** For a dunning notice: its step, and the day the entitlements end unless paid. */
  readonly step?: DunningStep;
  readonly lapsesOn?: string;
  /** For an end: why. */
  readonly endReason?: string;
  /** For a chargeback: the day it ends the month it paid for, if nothing ended that month first. */
  readonly endsOn?: string;
  /**
   * For a chargeback: the day an upgrade had already ended that month, if one
   * had under the earlier upgrade rule (ADR-0010). An upgrade no longer ends
   * a month.
   */
  readonly upgradedOn?: string;
  /** True while the subscription has never been paid for: the first invoice is the one unpaid. */
  readonly firstInvoice?: boolean;
}

/** How often a write runs again after the database refused one a concurrent write made stale. */
export const SUBSCRIPTION_ATTEMPTS = 5;
