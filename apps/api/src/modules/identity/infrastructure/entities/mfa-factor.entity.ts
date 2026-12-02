import { Column, Entity, PrimaryColumn } from 'typeorm';

export type MfaFactorTypeValue = 'totp';
export type MfaFactorStatusValue = 'pending' | 'active' | 'removed';

/** A second factor. The secret is sealed and bound to this row; never serialised. */
@Entity({ name: 'mfa_factors' })
export class MfaFactorEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  type!: MfaFactorTypeValue;

  @Column({ type: 'text' })
  status!: MfaFactorStatusValue;

  /** `SecretBox` output. Null once the factor is removed. */
  @Column({ name: 'secret_ciphertext', type: 'text', nullable: true })
  secretCiphertext!: string | null;

  /**
   * The highest time step a code has been accepted for. A code is accepted
   * only for a later step, so none can be used twice (ACC-027). bigint in the
   * schema; the driver returns it as a string, which the code converts.
   */
  @Column({ name: 'last_used_step', type: 'bigint', nullable: true })
  lastUsedStep!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt!: Date | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;
}
