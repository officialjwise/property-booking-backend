import type {
  OccupancyBasis,
  RateCharge,
  RateOverride,
  RatePlanStatus,
  TaxBase,
  TaxMode,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** One refund tier of a policy, as the schema stores it. */
export interface StoredTier {
  readonly daysBeforeArrival: number;
  readonly refundPercent: number;
}

/**
 * One version of an organization's cancellation policy. BOOK-007, BOOK-008.
 * `policyId` names the policy, and is the id of its first version. A version
 * is never changed: a change is the next version.
 */
@Entity({ name: 'cancellation_policies' })
export class CancellationPolicyEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'policy_id', type: 'uuid' })
  policyId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ type: 'text' })
  name!: string;

  /** The words the guest agrees to, in full. */
  @Column({ type: 'text' })
  wording!: string;

  @Column({ type: 'jsonb' })
  tiers!: StoredTier[];

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * How a unit's nights are priced. RATE-001. One active plan per night, by
 * exclusion constraint (RATE-002). A change is the next version, and never
 * touches what was already quoted, held or booked (RATE-007).
 */
@Entity({ name: 'rate_plans' })
export class RatePlanEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  currency!: string;

  /** bigint, as a string: an amount is never a float. */
  @Column({ name: 'base_amount_minor', type: 'bigint' })
  baseAmountMinor!: string;

  @Column({ name: 'occupancy_basis', type: 'text' })
  occupancyBasis!: OccupancyBasis;

  /** The policy, by its id; a quote captures its latest version. */
  @Column({ name: 'cancellation_policy_id', type: 'uuid' })
  cancellationPolicyId!: string;

  /** A local calendar date, `YYYY-MM-DD`. */
  @Column({ name: 'active_from', type: 'date' })
  activeFrom!: string;

  /** Exclusive; null for no end. */
  @Column({ name: 'active_until', type: 'date', nullable: true })
  activeUntil!: string | null;

  @Column({ type: 'text' })
  status!: RatePlanStatus;

  @Column({ type: 'jsonb' })
  overrides!: RateOverride[];

  @Column({ type: 'jsonb' })
  charges!: RateCharge[];

  @Column({ type: 'integer' })
  version!: number;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy!: string;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** A jurisdiction's tax on stays: the platform keeps these. RATE-011. */
@Entity({ name: 'tax_rules' })
export class TaxRuleEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'country_code', type: 'text' })
  countryCode!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'basis_points', type: 'integer' })
  basisPoints!: number;

  @Column({ type: 'text' })
  mode!: TaxMode;

  @Column({ type: 'text' })
  base!: TaxBase;

  @Column({ name: 'active_from', type: 'date' })
  activeFrom!: string;

  @Column({ name: 'active_until', type: 'date', nullable: true })
  activeUntil!: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'retired_by', type: 'uuid', nullable: true })
  retiredBy!: string | null;

  @Column({ name: 'retired_at', type: 'timestamptz', nullable: true })
  retiredAt!: Date | null;
}

/**
 * One local date of a unit's calendar. RATE-016 to RATE-019, RATE-026 to
 * RATE-028. `availableCount` moves only with allocation rows, by trigger
 * (RATE-020); the check constraint keeps it within capacity (RATE-017).
 */
@Entity({ name: 'availability_days' })
export class AvailabilityDayEntity {
  @PrimaryColumn({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @PrimaryColumn({ type: 'date' })
  date!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'integer' })
  capacity!: number;

  @Column({ name: 'available_count', type: 'integer' })
  availableCount!: number;

  @Column({ type: 'boolean' })
  closed!: boolean;

  @Column({ name: 'min_stay', type: 'smallint', nullable: true })
  minStay!: number | null;

  @Column({ name: 'max_stay', type: 'smallint', nullable: true })
  maxStay!: number | null;

  @Column({ name: 'closed_to_arrival', type: 'boolean' })
  closedToArrival!: boolean;

  @Column({ name: 'closed_to_departure', type: 'boolean' })
  closedToDeparture!: boolean;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

// Exported as values: the data source registry needs the constructors.
export const RATES_ENTITIES = [
  CancellationPolicyEntity,
  RatePlanEntity,
  TaxRuleEntity,
  AvailabilityDayEntity,
] as const;
