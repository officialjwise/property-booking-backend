import type {
  CommissionBasis,
  ListingIntent,
  MandateStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

/*
 * Each row belongs to two organizations, the owner that granted the mandate
 * and the one holding it, and is in scope for either. Reached only through
 * `mandate-tables.ts`. ADR-0008.
 */

@Entity({ name: 'mandates' })
export class MandateEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'granting_organization_id', type: 'uuid' })
  grantingOrganizationId!: string;

  @Column({ name: 'receiving_organization_id', type: 'uuid' })
  receivingOrganizationId!: string;

  @Column({ name: 'is_exclusive', type: 'boolean' })
  isExclusive!: boolean;

  @Column({ type: 'text' })
  status!: MandateStatus;

  @Column({ name: 'granted_by', type: 'uuid' })
  grantedBy!: string;

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;

  @Column({ name: 'accepted_by', type: 'uuid', nullable: true })
  acceptedBy!: string | null;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt!: Date | null;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revocation_reason', type: 'text', nullable: true })
  revocationReason!: string | null;

  @Column({ name: 'expired_at', type: 'timestamptz', nullable: true })
  expiredAt!: Date | null;

  @Column({ name: 'current_version', type: 'int' })
  currentVersion!: number;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** Immutable terms. ORG-021. */
@Entity({ name: 'mandate_versions' })
export class MandateVersionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'mandate_id', type: 'uuid' })
  mandateId!: string;

  @Column({ name: 'granting_organization_id', type: 'uuid' })
  grantingOrganizationId!: string;

  @Column({ name: 'receiving_organization_id', type: 'uuid' })
  receivingOrganizationId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ name: 'commission_basis', type: 'text' })
  commissionBasis!: CommissionBasis;

  @Column({ name: 'commission_rate_basis_points', type: 'int', nullable: true })
  commissionRateBasisPoints!: number | null;

  /** Minor units. bigint arrives as a string from the driver; see the presenter. */
  @Column({ name: 'commission_amount_minor', type: 'bigint', nullable: true })
  commissionAmountMinor!: string | null;

  @Column({ name: 'commission_currency', type: 'text', nullable: true })
  commissionCurrency!: string | null;

  @Column({ name: 'effective_from', type: 'timestamptz' })
  effectiveFrom!: Date;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** One property and intent a mandate covers. ORG-020's constraint lives on this table. */
@Entity({ name: 'mandate_coverages' })
export class MandateCoverageEntity {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'ALWAYS' })
  id!: string;

  @Column({ name: 'mandate_id', type: 'uuid' })
  mandateId!: string;

  @Column({ name: 'granting_organization_id', type: 'uuid' })
  grantingOrganizationId!: string;

  @Column({ name: 'receiving_organization_id', type: 'uuid' })
  receivingOrganizationId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ name: 'is_exclusive', type: 'boolean' })
  isExclusive!: boolean;

  /** A tstzrange literal, `[start,end)`. */
  @Column({ type: 'tstzrange' })
  period!: string;

  @Column({ name: 'is_live', type: 'boolean' })
  isLive!: boolean;
}

/** Registered with the data source by name, never by glob. */
export const MANDATES_ENTITIES = [
  MandateEntity,
  MandateVersionEntity,
  MandateCoverageEntity,
] as const;
