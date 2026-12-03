import {
  asIsoDateTime,
  type IsoDateTime,
  type TimeZoneId,
  type TravelStatusEventView,
  type Uuid,
  type ViewingAssignmentView,
  type ViewingSettingsView,
  type ViewingView,
} from '@officialjwise/property-booking-contracts';
import type { ViewingSettings } from '../application/viewing-settings.use-cases';
import type { ViewingRecord } from '../application/viewing.use-cases';
import { onClock } from '../domain/viewing-slot';
import type {
  ViewingAssignmentEntity,
  ViewingTravelEventEntity,
} from '../infrastructure/viewing.entities';

/**
 * Explicit allowlists. A viewing is an appointment: nothing here names a
 * reservation, a hold, a booking or a price (TRK-004), and nothing here
 * carries a position.
 */

const uuid = (value: string): Uuid => value as Uuid;
const uuidOrNull = (value: string | null): Uuid | null => (value === null ? null : uuid(value));
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

/**
 * `viewerTimeZone`, when given, adds the slot on the caller's clock; the
 * property's own clock is always there and is what was agreed (TRK-005).
 */
export function presentViewing(record: ViewingRecord, viewerTimeZone?: string): ViewingView {
  const { viewing } = record;
  const onProperty = onClock(viewing, viewing.timeZone);
  return {
    id: uuid(viewing.id),
    organizationId: uuid(viewing.organizationId),
    listingId: uuid(viewing.listingId),
    listingTitle: record.listingTitle,
    conversationId: uuid(viewing.conversationId),
    seekerUserId: uuid(viewing.seekerUserId),
    status: viewing.status,
    slot: {
      timeZone: viewing.timeZone as TimeZoneId,
      localStart: viewing.localStart,
      localEnd: onProperty.localEnd,
      startsAt: asIsoDateTime(viewing.startsAt),
      endsAt: asIsoDateTime(viewing.endsAt),
      viewer: viewerTimeZone
        ? { timeZone: viewerTimeZone as TimeZoneId, ...onClock(viewing, viewerTimeZone) }
        : null,
    },
    accompanied: viewing.accompanied,
    safetyNote: record.organizationSide ? viewing.safetyNote : null,
    assigneeUserId: uuidOrNull(viewing.assigneeUserId),
    secondAttendeeUserId: uuidOrNull(viewing.secondAttendeeUserId),
    cancellation:
      viewing.cancelledAt && viewing.cancellationReason && viewing.cancelledSide
        ? {
            reason: viewing.cancellationReason,
            note: viewing.cancellationNote,
            side: viewing.cancelledSide,
            at: asIsoDateTime(viewing.cancelledAt),
          }
        : null,
    outcome: viewing.outcome,
    completedAt: instant(viewing.completedAt),
    createdAt: asIsoDateTime(viewing.createdAt),
    updatedAt: asIsoDateTime(viewing.updatedAt),
    version: viewing.version,
  };
}

export function presentAssignment(assignment: ViewingAssignmentEntity): ViewingAssignmentView {
  return {
    id: uuid(assignment.id),
    userId: uuid(assignment.userId),
    role: assignment.role,
    assignedAt: asIsoDateTime(assignment.assignedAt),
    assignedByUserId: uuidOrNull(assignment.assignedBy),
    endedAt: instant(assignment.endedAt),
  };
}

export function presentTravel(event: ViewingTravelEventEntity): TravelStatusEventView {
  return {
    id: uuid(event.id),
    viewingId: uuid(event.viewingId),
    status: event.status,
    minutesLate: event.minutesLate,
    note: event.note,
    geofenceConfirmed: event.geofenceConfirmed,
    recordedByUserId: uuid(event.recordedBy),
    recordedAt: asIsoDateTime(event.recordedAt),
  };
}

export function presentViewingSettings(settings: ViewingSettings): ViewingSettingsView {
  return {
    organizationId: uuid(settings.organizationId),
    requireTwoPersonAttendance: settings.requireTwoPersonAttendance,
    updatedAt: instant(settings.updatedAt),
  };
}
