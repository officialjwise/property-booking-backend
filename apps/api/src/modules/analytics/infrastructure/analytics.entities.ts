import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A derived analytics event (ANL-001 to ANL-006). Append-only, and owned by
 * the organization it is about: read only through `AnalyticsTables`, with
 * the same organization scope a transactional read carries (ANL-019).
 */
@Entity({ name: 'analytics_events' })
export class AnalyticsEventEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('text')
  name!: string;

  @Column('smallint')
  version!: number;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;

  /** The outbox event it was derived from. */
  @Column({ name: 'source_event_id', type: 'uuid' })
  sourceEventId!: string;

  @Column({ name: 'correlation_id', type: 'text' })
  correlationId!: string;

  @Column({ name: 'subject_kind', type: 'text' })
  subjectKind!: 'user' | 'organization' | 'system';

  /** ANL-003: the person's analytics pseudonym, never their account id. */
  @Column({ name: 'subject_pseudonym', type: 'uuid', nullable: true })
  subjectPseudonym!: string | null;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The taxonomy's declared properties, and nothing else (ANL-004). */
  @Column('jsonb')
  properties!: Record<string, string | boolean>;
}

/** ANL-003: a person's random analytics pseudonym. The only link to the account. */
@Entity({ name: 'analytics_subjects' })
export class AnalyticsSubjectEntity {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column('uuid')
  pseudonym!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const ANALYTICS_ENTITIES = [AnalyticsEventEntity, AnalyticsSubjectEntity];
