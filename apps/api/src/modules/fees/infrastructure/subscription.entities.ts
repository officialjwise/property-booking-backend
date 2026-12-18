import type {
  AnalyticsDepth,
  AdPlacement,
  FeeTaxTreatment,
  SubscriptionEndReason,
  SubscriptionInvoiceStatus,
  SubscriptionInvoiceVoidReason,
  SubscriptionState,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/*
 * Subscriptions (ADS-020 to ADS-026). Amounts are `bigint` in the database
 * and read as strings, so no price passes through a float. Dates are UTC
 * calendar dates, read as `YYYY-MM-DD` strings.
 */

/** A plan: a name and a code. Its prices and entitlements are its versions'. */
@Entity({ name: 'subscription_plans' })
export class SubscriptionPlanEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  code!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** A version of a plan: price, entitlements, terms. Never changed (ADS-020, ADS-026). */
@Entity({ name: 'subscription_plan_versions' })
export class SubscriptionPlanVersionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ name: 'price_minor', type: 'bigint' })
  priceMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'tax_treatment', type: 'text' })
  taxTreatment!: FeeTaxTreatment;

  @Column({ name: 'promoted_placements', type: 'text', array: true })
  promotedPlacements!: AdPlacement[];

  @Column({ name: 'analytics_depth', type: 'text' })
  analyticsDepth!: AnalyticsDepth;

  @Column({ name: 'feed_access', type: 'boolean' })
  feedAccess!: boolean;

  @Column({ name: 'staff_seats', type: 'integer', nullable: true })
  staffSeats!: number | null;

  @Column({ name: 'trial_days', type: 'integer' })
  trialDays!: number;

  @Column({ type: 'text' })
  terms!: string;

  @Column({ name: 'available_from', type: 'timestamptz' })
  availableFrom!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * An organization's subscription. Owned by the organization; reached only
 * through `fee-tables.ts`. ADR-0008.
 */
@Entity({ name: 'organization_subscriptions' })
export class OrganizationSubscriptionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The version of the month most lately paid for, or of the trial. */
  @Column({ name: 'plan_version_id', type: 'uuid' })
  planVersionId!: string;

  /** The version a plan change moves to: from the next month, or from `scheduledFrom`. */
  @Column({ name: 'scheduled_plan_version_id', type: 'uuid', nullable: true })
  scheduledPlanVersionId!: string | null;

  /**
   * The first month the scheduled change applies to, when that is not the
   * next month invoiced: a downgrade waiting for an upgrade to be carried by
   * one invoice at its price (ADR-0010). Null means the next month.
   */
  @Column({ name: 'scheduled_from', type: 'date', nullable: true })
  scheduledFrom!: string | null;

  @Column({ type: 'text' })
  state!: SubscriptionState;

  /** Set when it began with a trial: the plan whose trial is used up. */
  @Column({ name: 'trial_plan_id', type: 'uuid', nullable: true })
  trialPlanId!: string | null;

  @Column({ name: 'cancel_at_period_end', type: 'boolean' })
  cancelAtPeriodEnd!: boolean;

  @Column({ name: 'cancel_requested_at', type: 'timestamptz', nullable: true })
  cancelRequestedAt!: Date | null;

  @Column({ name: 'terms_accepted_at', type: 'timestamptz' })
  termsAcceptedAt!: Date;

  @Column({ name: 'subscribe_key', type: 'text' })
  subscribeKey!: string;

  @Column({ name: 'started_by', type: 'uuid' })
  startedBy!: string;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'end_reason', type: 'text', nullable: true })
  endReason!: SubscriptionEndReason | null;

  @Column({ type: 'integer' })
  version!: number;
}

/**
 * One month of a subscription, invoiced. Owned by the organization; reached
 * only through `fee-tables.ts`. ADR-0008.
 */
@Entity({ name: 'subscription_invoices' })
export class SubscriptionInvoiceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'subscription_id', type: 'uuid' })
  subscriptionId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'plan_version_id', type: 'uuid' })
  planVersionId!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'fee_amount_minor', type: 'bigint' })
  feeAmountMinor!: string;

  @Column({ name: 'tax_treatment', type: 'text' })
  taxTreatment!: FeeTaxTreatment;

  @Column({ name: 'tax_amount_minor', type: 'bigint' })
  taxAmountMinor!: string;

  @Column({ name: 'total_amount_minor', type: 'bigint' })
  totalAmountMinor!: string;

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string;

  /** Exclusive: the first day of the next month. */
  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string;

  @Column({ type: 'text' })
  status!: SubscriptionInvoiceStatus;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @Column({ name: 'paid_by_event', type: 'text', nullable: true })
  paidByEvent!: string | null;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voidedAt!: Date | null;

  @Column({ name: 'void_reason', type: 'text', nullable: true })
  voidReason!: SubscriptionInvoiceVoidReason | null;
}

/** A provider's event for a subscription invoice, as applied. Never changed. */
@Entity({ name: 'subscription_payment_events' })
export class SubscriptionPaymentEventEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'provider_event_id', type: 'text' })
  providerEventId!: string;

  @Column({ type: 'text' })
  type!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ name: 'invoice_id', type: 'uuid' })
  invoiceId!: string;

  /** `charged_back`: a lost dispute ended the month the payment bought (FEE-019, 2026-12-15). */
  @Column({ type: 'text' })
  outcome!: 'paid' | 'recorded' | 'reconciliation' | 'charged_back';

  @Column({ name: 'reconciliation_reason', type: 'text', nullable: true })
  reconciliationReason!:
    'amount_mismatch' | 'invoice_already_paid' | 'invoice_void' | 'subscription_dispute' | null;

  @Column({ type: 'text' })
  note!: string;
}

/**
 * An upgrade an organization took at once (ADR-0010, 2026-12-16): in force
 * before any invoice at its price was paid. One not yet carried by such an
 * invoice is the organization's flag, whatever its subscriptions: its next
 * upgrade waits for its invoice. Carried once, and otherwise never changed.
 * Owned by the organization; reached only through `fee-tables.ts`. ADR-0008.
 */
@Entity({ name: 'subscription_immediate_upgrades' })
export class SubscriptionImmediateUpgradeEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'subscription_id', type: 'uuid' })
  subscriptionId!: string;

  @Column({ name: 'upgraded_to', type: 'uuid' })
  upgradedTo!: string;

  @Column({ name: 'taken_at', type: 'timestamptz' })
  takenAt!: Date;

  @Column({ name: 'taken_by', type: 'uuid' })
  takenBy!: string;

  /** The paid invoice, at the upgraded price or dearer, that carried it. */
  @Column({ name: 'carried_by_invoice_id', type: 'uuid', nullable: true })
  carriedByInvoiceId!: string | null;

  @Column({ name: 'carried_at', type: 'timestamptz', nullable: true })
  carriedAt!: Date | null;

  /**
   * Set when a chargeback gave the courtesy back (the product owner,
   * 2026-12-18): the row whose carry the chargeback undid. This row keeps its
   * every fact, and is carried by the rule as that one was.
   */
  @Column({ name: 'reinstates_id', type: 'uuid', nullable: true })
  reinstatesId!: string | null;

  @Column({ name: 'reinstated_by_chargeback_id', type: 'uuid', nullable: true })
  reinstatedByChargebackId!: string | null;

  @Column({ name: 'reinstated_at', type: 'timestamptz', nullable: true })
  reinstatedAt!: Date | null;
}

export const SUBSCRIPTION_ENTITIES = [
  SubscriptionPlanEntity,
  SubscriptionPlanVersionEntity,
  OrganizationSubscriptionEntity,
  SubscriptionInvoiceEntity,
  SubscriptionPaymentEventEntity,
  SubscriptionImmediateUpgradeEntity,
];
