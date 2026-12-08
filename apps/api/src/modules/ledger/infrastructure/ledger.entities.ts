import type {
  FinanceAlertKind,
  LedgerAccountType,
  LedgerPostingKind,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** ISO 4217 currencies the ledger may hold, with their minor-unit exponents (PAY-030). */
@Entity({ name: 'currencies' })
export class CurrencyEntity {
  @PrimaryColumn({ type: 'text' })
  code!: string;

  @Column({ name: 'minor_unit_exponent', type: 'smallint' })
  minorUnitExponent!: number;
}

/**
 * An account: one per type and currency, and for what the platform owes a
 * supplier, one per organization as well. Never changed.
 */
@Entity({ name: 'ledger_accounts' })
export class LedgerAccountEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  type!: LedgerAccountType;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** One movement of money: balanced, in one currency, never changed (PAY-024 to PAY-028). */
@Entity({ name: 'ledger_postings' })
export class LedgerPostingEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  kind!: LedgerPostingKind;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'idempotency_key', type: 'text' })
  idempotencyKey!: string;

  @Column({ name: 'source_type', type: 'text' })
  sourceType!: string;

  @Column({ name: 'source_id', type: 'text' })
  sourceId!: string;

  @Column({ name: 'booking_id', type: 'uuid', nullable: true })
  bookingId!: string | null;

  @Column({ name: 'external_reference', type: 'text', nullable: true })
  externalReference!: string | null;

  @Column({ name: 'reverses_posting_id', type: 'uuid', nullable: true })
  reversesPostingId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'jsonb' })
  details!: Record<string, unknown>;

  @Column({ name: 'line_count', type: 'smallint' })
  lineCount!: number;

  @Column({ name: 'effective_at', type: 'timestamptz' })
  effectiveAt!: Date;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null;
}

/** A posting's line on one account. A debit is positive and a credit negative. */
@Entity({ name: 'ledger_lines' })
export class LedgerLineEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'posting_id', type: 'uuid' })
  postingId!: string;

  @Column({ name: 'account_id', type: 'uuid' })
  accountId!: string;

  @Column({ type: 'text' })
  currency!: string;

  /** bigint, as a string: an amount is never a float. */
  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;
}

/** Two postings, one in each currency, and the rate between them (PAY-029). */
@Entity({ name: 'ledger_conversions' })
export class LedgerConversionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'request_digest', type: 'text' })
  requestDigest!: string;

  @Column({ name: 'from_posting_id', type: 'uuid' })
  fromPostingId!: string;

  @Column({ name: 'to_posting_id', type: 'uuid' })
  toPostingId!: string;

  @Column({ name: 'from_currency', type: 'text' })
  fromCurrency!: string;

  @Column({ name: 'to_currency', type: 'text' })
  toCurrency!: string;

  @Column({ name: 'from_amount_minor', type: 'bigint' })
  fromAmountMinor!: string;

  @Column({ name: 'to_amount_minor', type: 'bigint' })
  toAmountMinor!: string;

  /** numeric(24,12), as a string: a rate is read exactly, never as a float. */
  @Column({ type: 'numeric' })
  rate!: string;

  @Column({ name: 'rate_quoted_at', type: 'timestamptz' })
  rateQuotedAt!: Date;

  @Column({ name: 'rate_source', type: 'text' })
  rateSource!: string;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;
}

/** Something finance must look at. Raised once per condition; acknowledged once. */
@Entity({ name: 'finance_alerts' })
export class FinanceAlertEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  kind!: FinanceAlertKind;

  @Column({ name: 'subject_type', type: 'text' })
  subjectType!: string;

  @Column({ name: 'subject_id', type: 'text' })
  subjectId!: string;

  @Column({ name: 'dedupe_key', type: 'text' })
  dedupeKey!: string;

  @Column({ type: 'text' })
  summary!: string;

  @Column({ type: 'jsonb' })
  details!: Record<string, unknown>;

  @Column({ name: 'raised_at', type: 'timestamptz' })
  raisedAt!: Date;

  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt!: Date | null;

  @Column({ name: 'acknowledged_by', type: 'uuid', nullable: true })
  acknowledgedBy!: string | null;
}

// Exported as values: the data source registry needs the constructors.
export const LEDGER_ENTITIES = [
  CurrencyEntity,
  LedgerAccountEntity,
  LedgerPostingEntity,
  LedgerLineEntity,
  LedgerConversionEntity,
  FinanceAlertEntity,
] as const;
