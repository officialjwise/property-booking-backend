import type {
  EvidenceKind,
  EvidenceStatus,
  PrecheckOutcome,
  VerificationLevel,
  VerificationOutcome,
  VerificationStatus,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { EvidenceContentType } from '../domain/evidence-content';

/*
 * Organization-owned, every one: reached only through the scoped tables in
 * `verification-tables.ts`. ADR-0008. `EvidenceAccessGrantEntity` is the
 * exception, platform-owned and written only by the issuing use-case.
 */

@Entity({ name: 'verification_cases' })
export class VerificationCaseEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'subject_type', type: 'text' })
  subjectType!: VerificationSubjectType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  @Column({ type: 'text' })
  status!: VerificationStatus;

  @Column({ type: 'text', nullable: true })
  level!: VerificationLevel | null;

  /** Null for a re-verification the system opened when an approval lapsed. */
  @Column({ name: 'opened_by', type: 'uuid', nullable: true })
  openedBy!: string | null;

  @Column({ name: 'opened_at', type: 'timestamptz' })
  openedAt!: Date;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt!: Date | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'valid_from', type: 'timestamptz', nullable: true })
  validFrom!: Date | null;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @Column({ name: 'claimed_by', type: 'uuid', nullable: true })
  claimedBy!: string | null;

  @Column({ name: 'claimed_until', type: 'timestamptz', nullable: true })
  claimedUntil!: Date | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'verification_case_transitions' })
export class VerificationTransitionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: VerificationStatus | null;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: VerificationStatus;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: 'user' | 'system';

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;
}

@Entity({ name: 'verification_decisions' })
export class VerificationDecisionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  outcome!: VerificationOutcome;

  @Column({ type: 'text', nullable: true })
  level!: VerificationLevel | null;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'valid_from', type: 'timestamptz', nullable: true })
  validFrom!: Date | null;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null;

  @Column({ name: 'decided_by', type: 'uuid' })
  decidedBy!: string;

  @Column({ name: 'decided_at', type: 'timestamptz' })
  decidedAt!: Date;
}

@Entity({ name: 'verification_evidence' })
export class VerificationEvidenceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  kind!: EvidenceKind;

  @Column({ type: 'text' })
  status!: EvidenceStatus;

  /** Detected from the bytes. */
  @Column({ name: 'content_type', type: 'text' })
  contentType!: EvidenceContentType;

  @Column({ name: 'size_bytes', type: 'int' })
  sizeBytes!: number;

  @Column({ type: 'text' })
  sha256!: string;

  @Column({ name: 'metadata_stripped', type: 'boolean' })
  metadataStripped!: boolean;

  /** Where the content is in private storage. Never serialised, anywhere. */
  @Column({ name: 'storage_key', type: 'text', nullable: true })
  storageKey!: string | null;

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy!: string;

  @Column({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;

  @Column({ name: 'scanned_at', type: 'timestamptz', nullable: true })
  scannedAt!: Date | null;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason!: string | null;

  @Column({ name: 'retain_until', type: 'timestamptz' })
  retainUntil!: Date;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  @Column({ name: 'deleted_by_run', type: 'uuid', nullable: true })
  deletedByRun!: string | null;
}

@Entity({ name: 'verification_prechecks' })
export class VerificationPrecheckEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'check_name', type: 'text' })
  checkName!: string;

  @Column({ type: 'text' })
  outcome!: PrecheckOutcome;

  @Column({ type: 'text' })
  detail!: string;

  @Column({ name: 'source_event_id', type: 'uuid' })
  sourceEventId!: string;

  @Column({ name: 'ran_at', type: 'timestamptz' })
  ranAt!: Date;
}

/** TRU-010. Platform-owned: every link issued to an evidence file. */
@Entity({ name: 'evidence_access_grants' })
export class EvidenceAccessGrantEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'evidence_id', type: 'uuid' })
  evidenceId!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'officer_id', type: 'uuid' })
  officerId!: string;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'correlation_id', type: 'text' })
  correlationId!: string;
}

/** Registered with the data source by name, never by glob. */
export const VERIFICATION_ENTITIES = [
  VerificationCaseEntity,
  VerificationTransitionEntity,
  VerificationDecisionEntity,
  VerificationEvidenceEntity,
  VerificationPrecheckEntity,
  EvidenceAccessGrantEntity,
] as const;
