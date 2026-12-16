import {
  asIsoDate,
  asIsoDateTime,
  type OrganizationEntitlementsView,
  type SubscriptionInvoiceView,
  type SubscriptionPlanVersionView,
  type SubscriptionPlanView,
  type SubscriptionView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { HeldEntitlements } from '../application/subscriptions/entitlements';
import type {
  PlanRecord,
  PlanVersionRecord,
} from '../application/subscriptions/subscription-plans.use-cases';
import type { SubscriptionRecord } from '../application/subscriptions/subscriptions.use-cases';
import { money } from '../application/fee-views';
import type {
  SubscriptionPlanEntity,
  SubscriptionPlanVersionEntity,
  SubscriptionInvoiceEntity,
} from '../infrastructure/subscription.entities';

function versionView(
  plan: SubscriptionPlanEntity,
  version: SubscriptionPlanVersionEntity,
): SubscriptionPlanVersionView {
  return {
    id: version.id as Uuid,
    planId: plan.id as Uuid,
    planCode: plan.code,
    planName: plan.name,
    version: version.version,
    price: money(version.priceMinor, version.currency),
    taxTreatment: version.taxTreatment,
    entitlements: {
      promotedPlacements: [...version.promotedPlacements],
      analyticsDepth: version.analyticsDepth,
      feedAccess: version.feedAccess,
      staffSeats: version.staffSeats,
    },
    trialDays: version.trialDays,
    terms: version.terms,
    partialPeriodRefund: false,
    availableFrom: asIsoDateTime(version.availableFrom),
    endsAt: version.endsAt === null ? null : asIsoDateTime(version.endsAt),
  };
}

export function presentPlanVersion({
  plan,
  version,
}: PlanVersionRecord): SubscriptionPlanVersionView {
  return versionView(plan, version);
}

export function presentPlan({ plan, offers }: PlanRecord): SubscriptionPlanView {
  return {
    id: plan.id as Uuid,
    code: plan.code,
    name: plan.name,
    offers: offers.map((version) => versionView(plan, version)),
    createdAt: asIsoDateTime(plan.createdAt),
  };
}

export function presentEntitlements(held: HeldEntitlements): OrganizationEntitlementsView {
  return {
    organizationId: held.organizationId as Uuid,
    asOf: asIsoDateTime(held.asOf),
    source: held.source,
    subscriptionId: held.subscriptionId as Uuid | null,
    planVersionId: held.planVersionId as Uuid | null,
    standing: held.standing,
    entitlements: {
      promotedPlacements: [...held.entitlements.promotedPlacements],
      analyticsDepth: held.entitlements.analyticsDepth,
      feedAccess: held.entitlements.feedAccess,
      staffSeats: held.entitlements.staffSeats,
    },
    entitledUntil: held.entitledUntil === null ? null : asIsoDateTime(held.entitledUntil),
  };
}

export function presentSubscription(record: SubscriptionRecord): SubscriptionView {
  const { subscription } = record;
  return {
    id: subscription.id as Uuid,
    organizationId: subscription.organizationId as Uuid,
    state: subscription.state,
    standing: record.standing,
    plan: presentPlanVersion(record.plan),
    nextPlan: record.nextPlan === null ? null : presentPlanVersion(record.nextPlan),
    nextPlanFrom: record.nextPlanFrom === null ? null : asIsoDate(record.nextPlanFrom),
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    coveredUntil: record.coveredUntil === null ? null : asIsoDate(record.coveredUntil),
    dunning:
      record.dunning === null
        ? null
        : {
            invoiceId: record.dunning.invoiceId as Uuid | null,
            startedOn: asIsoDate(record.dunning.startedOn),
            stepsTaken: [...record.dunning.stepsTaken],
            lapsesOn: asIsoDate(record.dunning.lapsesOn),
            paused: record.dunning.paused,
          },
    openInvoiceId: record.openInvoiceId as Uuid | null,
    entitlements: presentEntitlements(record.entitlements),
    immediateUpgradeAvailable: record.immediateUpgradeAvailable,
    termsAcceptedAt: asIsoDateTime(subscription.termsAcceptedAt),
    startedAt: asIsoDateTime(subscription.startedAt),
    endedAt: subscription.endedAt === null ? null : asIsoDateTime(subscription.endedAt),
    endReason: subscription.endReason,
    version: subscription.version,
  };
}

/** Every figure as stored when the invoice was issued. Nothing is recomputed. */
export function presentSubscriptionInvoice(
  invoice: SubscriptionInvoiceEntity,
): SubscriptionInvoiceView {
  return {
    id: invoice.id as Uuid,
    subscriptionId: invoice.subscriptionId as Uuid,
    organizationId: invoice.organizationId as Uuid,
    planVersionId: invoice.planVersionId as Uuid,
    status: invoice.status,
    period: { start: asIsoDate(invoice.periodStart), end: asIsoDate(invoice.periodEnd) },
    fee: money(invoice.feeAmountMinor, invoice.currency),
    taxTreatment: invoice.taxTreatment,
    tax: money(invoice.taxAmountMinor, invoice.currency),
    total: money(invoice.totalAmountMinor, invoice.currency),
    payment: { provider: invoice.provider, providerReference: invoice.providerReference },
    issuedAt: asIsoDateTime(invoice.issuedAt),
    paidAt: invoice.paidAt === null ? null : asIsoDateTime(invoice.paidAt),
    voidedAt: invoice.voidedAt === null ? null : asIsoDateTime(invoice.voidedAt),
    voidReason: invoice.voidReason,
  };
}
