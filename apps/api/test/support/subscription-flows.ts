import { randomUUID } from 'node:crypto';
import {
  AdPlacement,
  AnalyticsDepth,
  asCurrencyCode,
  type Entitlements,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { SubscriptionBillingJob } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import { PaySubscriptionInSandboxUseCase } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import {
  CreateSubscriptionPlanUseCase,
  PublishSubscriptionPlanVersionUseCase,
  type PlanVersionRecord,
} from '../../src/modules/fees/application/subscriptions/subscription-plans.use-cases';
import {
  ChangeSubscriptionUseCase,
  SubscribeUseCase,
  type SubscriptionRecord,
} from '../../src/modules/fees/application/subscriptions/subscriptions.use-cases';
import type { SubscriptionInvoiceEntity } from '../../src/modules/fees/infrastructure/subscription.entities';
import { feeAdministrator } from './fee-flows';
import type { ApplicationHarness } from './identity-harness';
import type { Person } from './organization-flows';

/** Every placement, advanced analytics, the feed, ten seats: what the top plan grants. */
export const EVERYTHING: Entitlements = {
  promotedPlacements: [
    AdPlacement.SearchResult,
    AdPlacement.HomepageFeature,
    AdPlacement.LocalityFeature,
  ],
  analyticsDepth: AnalyticsDepth.Advanced,
  feedAccess: true,
  staffSeats: 10,
};

/** Nothing a plan can grant: no placement, basic analytics, no feed, two seats. */
export const LITTLE: Entitlements = {
  promotedPlacements: [],
  analyticsDepth: AnalyticsDepth.Basic,
  feedAccess: false,
  staffSeats: 2,
};

export const TERMS =
  'Billed monthly in advance. Cancel any time; it ends with the month paid for. No refund of part of a month.';

/** A platform administrator creates a plan and publishes one version of it, available now. */
export async function publishPlan(
  harness: ApplicationHarness,
  options: {
    readonly entitlements?: Entitlements;
    readonly priceMinor?: number;
    readonly trialDays?: number;
    readonly endsAt?: Date;
    readonly planId?: string;
    readonly code?: string;
  } = {},
): Promise<PlanVersionRecord> {
  const administrator = await feeAdministrator(harness);
  const subject = await administrator.subject();
  const planId =
    options.planId ??
    (
      await harness.moduleRef.get(CreateSubscriptionPlanUseCase).execute(subject, {
        code: options.code ?? `plan-${randomUUID().slice(0, 8)}`,
        name: 'Agency plan',
      })
    ).id;
  return harness.moduleRef.get(PublishSubscriptionPlanVersionUseCase).execute(subject, planId, {
    price: { amountMinor: options.priceMinor ?? 250_00, currency: asCurrencyCode('GHS') },
    entitlements: options.entitlements ?? EVERYTHING,
    trialDays: options.trialDays ?? 0,
    terms: TERMS,
    ...(options.endsAt ? { endsAt: options.endsAt.toISOString() as never } : {}),
  });
}

export async function subscribe(
  harness: ApplicationHarness,
  who: Person,
  organizationId: string,
  planVersionId: string,
  key = `subscribe-${randomUUID()}`,
): Promise<SubscriptionRecord> {
  const result = await harness.moduleRef
    .get(SubscribeUseCase)
    .execute(
      await who.subject(),
      organizationId,
      { planVersionId: planVersionId as Uuid, acceptTerms: true },
      key,
    );
  return result.record;
}

export async function changeSubscription(
  harness: ApplicationHarness,
  who: Person,
  organizationId: string,
  change: { cancelAtPeriodEnd?: boolean; nextPlanVersionId?: string | null },
): Promise<SubscriptionRecord> {
  return harness.moduleRef
    .get(ChangeSubscriptionUseCase)
    .execute(await who.subject(), organizationId, change as never);
}

/** The sandbox checkout's outcome for a subscription invoice, through the inbox. */
export async function paySubscription(
  harness: ApplicationHarness,
  who: Person,
  invoiceId: string,
  outcome: 'processing' | 'succeeded' | 'failed' = 'succeeded',
): Promise<SubscriptionInvoiceEntity> {
  return harness.moduleRef
    .get(PaySubscriptionInSandboxUseCase)
    .execute(await who.subject(), invoiceId, outcome);
}

export function runSubscriptionBilling(harness: ApplicationHarness) {
  return harness.moduleRef.get(SubscriptionBillingJob).run();
}

/**
 * The organization subscribed to a plan granting `entitlements` and its
 * first month paid: what an advertiser holds before it starts a campaign
 * (ADS-020, ADS-021). With fee collection off nobody can subscribe, and
 * nothing is done: a suite proving that refusal never reaches a campaign.
 */
export async function entitled(
  harness: ApplicationHarness,
  administrator: Person,
  organizationId: string,
  entitlements: Entitlements = EVERYTHING,
): Promise<SubscriptionRecord | null> {
  if (!harness.config.features.payments) return null;
  const plan = await publishPlan(harness, { entitlements });
  const record = await subscribe(harness, administrator, organizationId, plan.version.id);
  await paySubscription(harness, administrator, record.openInvoiceId!);
  await harness.deliverOutbox();
  return record;
}
