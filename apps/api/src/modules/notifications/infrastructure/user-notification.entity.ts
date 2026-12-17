import type {
  NotificationKind,
  NotificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** One thing one person was told. Theirs alone: no organization or member of staff reads it. */
@Entity({ name: 'user_notifications' })
export class UserNotificationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: NotificationKind;

  @Column({ name: 'subject_type', type: 'text' })
  subjectType!: NotificationSubjectType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  /** The organization it concerns, for the link it leads to. It grants that organization nothing. */
  @Column({ name: 'about_organization_id', type: 'uuid', nullable: true })
  aboutOrganizationId!: string | null;

  @Column({ type: 'jsonb' })
  details!: Record<string, string>;

  /** The outbox event that caused it: one per person and event (MSG-015). */
  @Column({ name: 'source_event_id', type: 'uuid' })
  sourceEventId!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt!: Date | null;
}

export const NOTIFICATION_ENTITIES = [UserNotificationEntity] as const;
