import type {
  AppealStatus,
  FlagStatus,
  ModeratedContentType,
  ModerationAction,
  ModerationSeverity,
  ReportReason,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/*
 * Organization-owned by the organization whose content each row concerns,
 * and reached only through `moderation-tables.ts`. ADR-0008.
 */

@Entity({ name: 'content_flags' })
export class ContentFlagEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ModeratedContentType;

  @Column({ name: 'content_id', type: 'uuid' })
  contentId!: string;

  @Column({ type: 'text' })
  severity!: ModerationSeverity;

  @Column({ type: 'text', array: true })
  reasons!: ReportReason[];

  @Column({ type: 'text' })
  status!: FlagStatus;

  @Column({ name: 'report_count', type: 'int' })
  reportCount!: number;

  @Column({ name: 'first_reported_at', type: 'timestamptz' })
  firstReportedAt!: Date;

  @Column({ name: 'last_reported_at', type: 'timestamptz' })
  lastReportedAt!: Date;

  @Column({ name: 'queue_key', type: 'timestamptz' })
  queueKey!: Date;

  @Column({ name: 'claimed_by', type: 'uuid', nullable: true })
  claimedBy!: string | null;

  @Column({ name: 'claimed_until', type: 'timestamptz', nullable: true })
  claimedUntil!: Date | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;
}

@Entity({ name: 'content_reports' })
export class ContentReportEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'flag_id', type: 'uuid' })
  flagId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  @Column({ type: 'text' })
  reason!: ReportReason;

  @Column({ type: 'text', nullable: true })
  details!: string | null;

  @Column({ name: 'reported_at', type: 'timestamptz' })
  reportedAt!: Date;
}

@Entity({ name: 'moderation_decisions' })
export class ModerationDecisionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'flag_id', type: 'uuid', nullable: true })
  flagId!: string | null;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ModeratedContentType;

  @Column({ name: 'content_id', type: 'uuid' })
  contentId!: string;

  @Column({ type: 'text' })
  action!: ModerationAction;

  @Column({ type: 'text' })
  reason!: string;

  /**
   * The category the organization is told (ADM-019, ADM-022). Every take-down
   * carries one; a dismissal or a restoration has none, and neither do the
   * take-downs decided before 2026-12-18.
   */
  @Column({ name: 'reason_code', type: 'text', nullable: true })
  reasonCode!: ReportReason | null;

  @Column({ name: 'decided_by', type: 'uuid' })
  decidedBy!: string;

  @Column({ name: 'decided_at', type: 'timestamptz' })
  decidedAt!: Date;
}

@Entity({ name: 'content_takedowns' })
export class ContentTakedownEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ModeratedContentType;

  @Column({ name: 'content_id', type: 'uuid' })
  contentId!: string;

  @Column({ name: 'decision_id', type: 'uuid' })
  decisionId!: string;

  @Column({ name: 'taken_down_at', type: 'timestamptz' })
  takenDownAt!: Date;

  @Column({ name: 'restored_at', type: 'timestamptz', nullable: true })
  restoredAt!: Date | null;

  @Column({ name: 'restored_by', type: 'uuid', nullable: true })
  restoredBy!: string | null;
}

@Entity({ name: 'moderation_appeals' })
export class ModerationAppealEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'decision_id', type: 'uuid' })
  decisionId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'appellant_id', type: 'uuid' })
  appellantId!: string;

  @Column({ type: 'text' })
  statement!: string;

  @Column({ name: 'original_decider_id', type: 'uuid' })
  originalDeciderId!: string;

  @Column({ type: 'text' })
  status!: AppealStatus;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;
}

/** Registered with the data source by name, never by glob. */
export const MODERATION_ENTITIES = [
  ContentFlagEntity,
  ContentReportEntity,
  ModerationDecisionEntity,
  ContentTakedownEntity,
  ModerationAppealEntity,
] as const;
