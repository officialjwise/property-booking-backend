import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type IdempotencyStatus = 'in_progress' | 'completed';

/**
 * One row per (key, endpoint, subject). The unique index on those three
 * columns is what makes concurrent retries safe: both requests try to insert,
 * the database picks a winner, and the loser is told the first is running.
 */
@Entity({ name: 'idempotency_records' })
@Index('idempotency_records_expiry_idx', ['expiresAt'])
export class IdempotencyRecordEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'idempotency_key', type: 'text' })
  idempotencyKey!: string;

  /** `METHOD /path`, so one key cannot be replayed against another endpoint. */
  @Column({ name: 'endpoint', type: 'text' })
  endpoint!: string;

  /** The authenticated user or partner. Scopes keys per caller. */
  @Column({ name: 'subject_id', type: 'text' })
  subjectId!: string;

  /** SHA-256 of the canonical request body. A different body is a conflict. */
  @Column({ name: 'request_digest', type: 'text' })
  requestDigest!: string;

  @Column({ name: 'status', type: 'text', default: 'in_progress' })
  status!: IdempotencyStatus;

  @Column({ name: 'response_status', type: 'int', nullable: true })
  responseStatus!: number | null;

  @Column({ name: 'response_body', type: 'jsonb', nullable: true })
  responseBody!: unknown;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
}
