import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type OutboxStatus = 'pending' | 'delivered' | 'dead';

/**
 * A domain event written inside the same transaction as the state change that
 * produced it, then delivered by the relay.
 *
 * This is the only legal way to cause an effect outside the database. A
 * notification sent before commit is a notification about something that may
 * never have happened.
 */
@Entity({ name: 'outbox_events' })
@Index('outbox_events_aggregate_idx', ['aggregateType', 'aggregateId'])
export class OutboxEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'aggregate_type', type: 'text' })
  aggregateType!: string;

  @Column({ name: 'aggregate_id', type: 'text' })
  aggregateId!: string;

  @Column({ name: 'event_type', type: 'text' })
  eventType!: string;

  @Column({ name: 'event_version', type: 'int', default: 1 })
  eventVersion!: number;

  @Column({ name: 'payload', type: 'jsonb' })
  payload!: Record<string, unknown>;

  /**
   * The payload holds personal data needed only to deliver the event, so the
   * relay deletes the row once it is delivered rather than keeping it.
   */
  @Column({ name: 'erase_on_delivery', type: 'boolean', default: false })
  eraseOnDelivery!: boolean;

  @Column({ name: 'correlation_id', type: 'text' })
  correlationId!: string;

  @Column({ name: 'status', type: 'text', default: 'pending' })
  status!: OutboxStatus;

  @Column({ name: 'attempts', type: 'int', default: 0 })
  attempts!: number;

  /** Backoff. The relay only picks up rows whose time has come. */
  @Column({ name: 'available_at', type: 'timestamptz', default: () => 'now()' })
  availableAt!: Date;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt!: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;
}
