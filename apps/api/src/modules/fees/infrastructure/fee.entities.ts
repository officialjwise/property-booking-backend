import type {
  FeeTaxTreatment,
  ListingFeeInvoiceStatus,
  ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';
import { SUBSCRIPTION_ENTITIES } from './subscription.entities';

/*
 * Listing fees (ADR-0010). Amounts are `bigint` in the database and read as
 * strings, so no fee ever passes through a float.
 */

/** One entry of the fee schedule. Never updated or deleted (FEE-002). */
@Entity({ name: 'listing_fees' })
export class ListingFeeEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ name: 'tax_treatment', type: 'text' })
  taxTreatment!: FeeTaxTreatment;

  @Column({ name: 'effective_from', type: 'timestamptz' })
  effectiveFrom!: Date;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * A listing's invoice for one period. Owned by the organization that
 * listed it; reached only through `fee-tables.ts`. ADR-0008.
 */
@Entity({ name: 'listing_fee_invoices' })
export class ListingFeeInvoiceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ name: 'listing_fee_id', type: 'uuid' })
  listingFeeId!: string;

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

  /** The property's calendar date the period begins on. */
  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string;

  /** Exclusive: the first date after the period. */
  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string;

  @Column({ name: 'time_zone', type: 'text' })
  timeZone!: string;

  @Column({ type: 'text' })
  status!: ListingFeeInvoiceStatus;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ name: 'issue_key', type: 'text' })
  issueKey!: string;

  /** The member who issued it; null when the system billed a listing in its response window. */
  @Column({ name: 'issued_by', type: 'uuid', nullable: true })
  issuedBy!: string | null;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  /** `provider:event id` of the event that paid it. */
  @Column({ name: 'paid_by_event', type: 'text', nullable: true })
  paidByEvent!: string | null;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voidedAt!: Date | null;
}

/** A provider event about a fee invoice, recorded once with what it did. */
@Entity({ name: 'listing_fee_payment_events' })
export class ListingFeePaymentEventEntity {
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

  @Column({ type: 'text' })
  outcome!: 'paid' | 'recorded' | 'reconciliation' | 'disputed' | 'charged_back';

  @Column({ name: 'reconciliation_reason', type: 'text', nullable: true })
  reconciliationReason!:
    | 'amount_mismatch'
    | 'invoice_already_paid'
    | 'invoice_void'
    | 'dispute_on_unpaid_invoice'
    | null;

  @Column({ type: 'text' })
  note!: string;
}

export const FEE_ENTITIES = [
  ListingFeeEntity,
  ListingFeeInvoiceEntity,
  ListingFeePaymentEventEntity,
  ...SUBSCRIPTION_ENTITIES,
];
