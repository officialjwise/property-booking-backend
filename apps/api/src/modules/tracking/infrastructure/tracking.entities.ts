import type {
  TrackingCaptureMechanism,
  TrackingPurpose,
  TrackingSessionStatus,
  TrackingTerminationCause,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A tracking session for one viewing (TRK-016). What survives its samples is
 * non-location only: that it existed, its viewing, its parties, when it ran
 * and how it ended (ADR-0003, point 6).
 */
@Entity({ name: 'tracking_sessions' })
export class TrackingSessionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'viewing_id', type: 'uuid' })
  viewingId!: string;

  @Column({ name: 'sharer_user_id', type: 'uuid' })
  sharerUserId!: string;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string;

  @Column({ type: 'text' })
  status!: TrackingSessionStatus;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'last_sequence', type: 'integer' })
  lastSequence!: number;

  @Column({ name: 'last_recorded_at', type: 'timestamptz', nullable: true })
  lastRecordedAt!: Date | null;

  @Column({ name: 'declined_at', type: 'timestamptz', nullable: true })
  declinedAt!: Date | null;

  @Column({ name: 'terminated_at', type: 'timestamptz', nullable: true })
  terminatedAt!: Date | null;

  @Column({ name: 'termination_cause', type: 'text', nullable: true })
  terminationCause!: TrackingTerminationCause | null;

  @Column({ name: 'samples_purged_at', type: 'timestamptz', nullable: true })
  samplesPurgedAt!: Date | null;

  @Column({ name: 'samples_purged_count', type: 'integer', nullable: true })
  samplesPurgedCount!: number | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** The consent for exactly one session (TRK-018). Only its revocation ever changes. */
@Entity({ name: 'tracking_consents' })
export class TrackingConsentEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @Column({ name: 'granted_by', type: 'uuid' })
  grantedBy!: string;

  @Column({ type: 'text' })
  purpose!: TrackingPurpose;

  @Column({ type: 'uuid', array: true })
  recipients!: string[];

  @Column({ name: 'capture_mechanism', type: 'text' })
  captureMechanism!: TrackingCaptureMechanism;

  @Column({ type: 'boolean' })
  affirmed!: boolean;

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;
}

/**
 * A raw precise position. Read only through a session the caller was
 * authorized for at that moment; hard-deleted 24 hours after the session
 * ends (TRK-037). Numeric columns are strings here so nothing rounds.
 */
@Entity({ name: 'tracking_samples' })
export class TrackingSampleEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @Column({ type: 'integer' })
  sequence!: number;

  @Column({ type: 'numeric' })
  latitude!: string;

  @Column({ type: 'numeric' })
  longitude!: string;

  @Column({ name: 'accuracy_metres', type: 'numeric' })
  accuracyMetres!: string;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;

  @Column({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;
}

/** Every read of a position (TRK-040). Outlives the samples it names. */
@Entity({ name: 'tracking_access_log' })
export class TrackingAccessLogEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @Column({ name: 'accessor_user_id', type: 'uuid' })
  accessorUserId!: string;

  @Column({ name: 'access_kind', type: 'text' })
  accessKind!: 'session_read' | 'stream_delivery';

  @Column({ name: 'sample_id', type: 'uuid' })
  sampleId!: string;

  @Column({ name: 'accessed_at', type: 'timestamptz' })
  accessedAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const TRACKING_ENTITIES = [
  TrackingSessionEntity,
  TrackingConsentEntity,
  TrackingSampleEntity,
  TrackingAccessLogEntity,
] as const;
