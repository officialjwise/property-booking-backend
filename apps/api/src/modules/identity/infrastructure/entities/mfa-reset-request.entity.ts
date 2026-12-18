import type { MfaResetStatus } from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A staff reset of someone's two-step verification (ACC-030). The status
 * stored is never `expired` while it waits: a pending request past
 * `expiresAt` is read as expired, and closed as such when next touched.
 */
@Entity({ name: 'mfa_reset_requests' })
export class MfaResetRequestEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: MfaResetStatus;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string;

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'identity_check', type: 'text', nullable: true })
  identityCheck!: string | null;

  @Column({ name: 'refusal_reason', type: 'text', nullable: true })
  refusalReason!: string | null;
}
