import type {
  TravelStatus,
  ViewingAttendeeRole,
  ViewingCancellationReason,
  ViewingOutcome,
  ViewingSide,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Whether an organization requires two people at every viewing. TRK-007. */
@Entity({ name: 'viewing_settings' })
export class ViewingSettingsEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'require_two_person_attendance', type: 'boolean' })
  requireTwoPersonAttendance!: boolean;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;
}

/**
 * An appointment to see a property. TRK-002. The slot is `localStart` on the
 * property's clock (`timeZone`) and a duration; `startsAt` and `endsAt` are
 * derived, and the schema refuses a row where they disagree (TRK-005).
 */
@Entity({ name: 'viewings' })
export class ViewingEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  @Column({ name: 'seeker_user_id', type: 'uuid' })
  seekerUserId!: string;

  @Column({ type: 'text' })
  status!: ViewingStatus;

  @Column({ name: 'time_zone', type: 'text' })
  timeZone!: string;

  /** `YYYY-MM-DDTHH:mm` on the property's clock. Text, so nothing reads it in the server's zone. */
  @Column({ name: 'local_start', type: 'text' })
  localStart!: string;

  @Column({ name: 'duration_minutes', type: 'integer' })
  durationMinutes!: number;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ type: 'boolean' })
  accompanied!: boolean;

  @Column({ name: 'safety_note', type: 'text', nullable: true })
  safetyNote!: string | null;

  @Column({ name: 'assignee_user_id', type: 'uuid', nullable: true })
  assigneeUserId!: string | null;

  @Column({ name: 'second_attendee_user_id', type: 'uuid', nullable: true })
  secondAttendeeUserId!: string | null;

  @Column({ name: 'cancellation_reason', type: 'text', nullable: true })
  cancellationReason!: ViewingCancellationReason | null;

  @Column({ name: 'cancellation_note', type: 'text', nullable: true })
  cancellationNote!: string | null;

  @Column({ name: 'cancelled_side', type: 'text', nullable: true })
  cancelledSide!: ViewingSide | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy!: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  outcome!: ViewingOutcome | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ type: 'integer' })
  version!: number;
}

/**
 * Who attends a viewing, in what role, for which period: the whole history
 * (TRK-009). A current row blocks its person's calendar for the period; the
 * exclusion constraint `viewing_assignments_no_overlap` refuses a second.
 */
@Entity({ name: 'viewing_assignments' })
export class ViewingAssignmentEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'viewing_id', type: 'uuid' })
  viewingId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  role!: ViewingAttendeeRole;

  /** A `tstzrange` literal, `[start,end)`. */
  @Column({ type: 'tstzrange' })
  period!: string;

  @Column({ name: 'assigned_at', type: 'timestamptz' })
  assignedAt!: Date;

  @Column({ name: 'assigned_by', type: 'uuid', nullable: true })
  assignedBy!: string | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}

/** Travel status, by hand, append-only. TRK-012 to TRK-015. */
@Entity({ name: 'viewing_travel_events' })
export class ViewingTravelEventEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'viewing_id', type: 'uuid' })
  viewingId!: string;

  @Column({ type: 'text' })
  status!: TravelStatus;

  @Column({ name: 'minutes_late', type: 'integer', nullable: true })
  minutesLate!: number | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'geofence_confirmed', type: 'boolean', nullable: true })
  geofenceConfirmed!: boolean | null;

  @Column({ name: 'recorded_by', type: 'uuid' })
  recordedBy!: string;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const VIEWINGS_ENTITIES = [
  ViewingSettingsEntity,
  ViewingEntity,
  ViewingAssignmentEntity,
  ViewingTravelEventEntity,
] as const;
