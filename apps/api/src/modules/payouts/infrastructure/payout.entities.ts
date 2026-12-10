import type { PayoutMethod } from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/*
 * An organization's payout details, one version per change (PAY-049). Owned
 * by the organization; reached only through `payout-tables.ts`. ADR-0008.
 */
@Entity({ name: 'payout_beneficiaries' })
export class PayoutBeneficiaryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ type: 'text' })
  method!: PayoutMethod;

  @Column({ name: 'account_holder', type: 'text' })
  accountHolder!: string;

  @Column({ name: 'institution_code', type: 'text' })
  institutionCode!: string;

  @Column({ name: 'account_ending', type: 'text' })
  accountEnding!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ type: 'text' })
  status!: 'current' | 'superseded';

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'superseded_at', type: 'timestamptz', nullable: true })
  supersededAt!: Date | null;
}

export const PAYOUT_ENTITIES = [PayoutBeneficiaryEntity];
