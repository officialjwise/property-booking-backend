import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { OneTimeTokenPurpose } from '../../domain/tokens';

/** A one-time token, stored as a digest only. ACC-006. */
@Entity({ name: 'verification_tokens' })
export class VerificationTokenEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  purpose!: OneTimeTokenPurpose;

  @Column({ name: 'token_digest', type: 'text' })
  tokenDigest!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null;

  /** Superseded by a newer token, or spent by too many wrong attempts. */
  @Column({ name: 'invalidated_at', type: 'timestamptz', nullable: true })
  invalidatedAt!: Date | null;

  @Column({ name: 'failed_attempts', type: 'int' })
  failedAttempts!: number;
}
