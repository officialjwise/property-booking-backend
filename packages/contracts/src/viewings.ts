import type { IsoDateTime, TimeZoneId, Uuid } from './common/branded';
import type { ViewingStatus } from './enums';

/**
 * Viewings: an appointment for a person to see a property with someone from
 * the organization handling it. TRK-001 to TRK-015. Every path is relative to
 * `/api/v1`.
 *
 * A viewing is an appointment with a person and nothing more. It sets nothing
 * aside and involves no money, and nothing here says or implies otherwise
 * (TRK-004).
 */

export const ViewingCancellationReason = {
  SeekerUnavailable: 'seeker_unavailable',
  AgentUnavailable: 'agent_unavailable',
  ListingUnavailable: 'listing_unavailable',
  Safety: 'safety',
  Other: 'other',
} as const;
export type ViewingCancellationReason =
  (typeof ViewingCancellationReason)[keyof typeof ViewingCancellationReason];

/** How a viewing that took place ended. */
export const ViewingOutcome = {
  Completed: 'completed',
  /** The person did not come. */
  NoShow: 'no_show',
} as const;
export type ViewingOutcome = (typeof ViewingOutcome)[keyof typeof ViewingOutcome];

/**
 * Travel status, set by hand by whoever is attending, at any time and with no
 * dependence on location data (TRK-012, TRK-013, TRK-015). Each is an
 * append-only event.
 */
export const TravelStatus = {
  OnTheWay: 'on_the_way',
  RunningLate: 'running_late',
  /** The arrival check-in, always manual (TRK-014). */
  Arrived: 'arrived',
  ViewingStarted: 'viewing_started',
  ViewingFinished: 'viewing_finished',
} as const;
export type TravelStatus = (typeof TravelStatus)[keyof typeof TravelStatus];

/** One responsible assignee at a time, and a second attendee where required (TRK-007, TRK-009). */
export const ViewingAttendeeRole = {
  Assignee: 'assignee',
  SecondAttendee: 'second_attendee',
} as const;
export type ViewingAttendeeRole = (typeof ViewingAttendeeRole)[keyof typeof ViewingAttendeeRole];

/** Which side of a viewing acted. */
export const ViewingSide = {
  Seeker: 'seeker',
  Organization: 'organization',
} as const;
export type ViewingSide = (typeof ViewingSide)[keyof typeof ViewingSide];

/**
 * A slot is stored and evaluated on the property's clock (TRK-005): a local
 * wall-clock start, `YYYY-MM-DDTHH:mm`, in the property's IANA zone, and a
 * duration. The instants are derived from them, never the other way round.
 */
export interface ViewingSlotView {
  /** The property's zone, named. */
  readonly timeZone: TimeZoneId;
  readonly localStart: string;
  readonly localEnd: string;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  /**
   * The same slot on the caller's clock, with the zone named, when the
   * request passed `?timeZone=`. Null otherwise.
   */
  readonly viewer: {
    readonly timeZone: TimeZoneId;
    readonly localStart: string;
    readonly localEnd: string;
  } | null;
}

/** `POST /viewing-requests`. A person asks to see a published listing. */
export interface RequestViewingRequest {
  readonly listingId: Uuid;
  /** On the property's clock, `YYYY-MM-DDTHH:mm`. */
  readonly localStart: string;
  /** 15 to 240. */
  readonly durationMinutes: number;
}

/** `POST /leads/{leadId}/viewings`. The organization proposes a slot. */
export interface CreateViewingRequest {
  readonly localStart: string;
  readonly durationMinutes: number;
  readonly assigneeUserId?: Uuid | null;
  readonly secondAttendeeUserId?: Uuid | null;
  /** Someone from the organization goes with the person throughout (TRK-007). */
  readonly accompanied?: boolean;
  /** Read by the organization only. */
  readonly safetyNote?: string | null;
}

/** `POST /viewings/{viewingId}/proposals`. A slot for the person to confirm. */
export interface ProposeViewingRequest {
  readonly localStart?: string;
  readonly durationMinutes?: number;
}

/** `PATCH /viewings/{viewingId}`. The organization's arrangements. */
export interface UpdateViewingRequest {
  readonly accompanied?: boolean;
  readonly safetyNote?: string | null;
}

/** `POST /viewings/{viewingId}/cancellations`. Either side. */
export interface CancelViewingRequest {
  readonly reason: ViewingCancellationReason;
  readonly note?: string | null;
}

/** `POST /viewings/{viewingId}/completions`. The organization records how it ended. */
export interface CompleteViewingRequest {
  readonly outcome: ViewingOutcome;
}

/** `PUT /viewings/{viewingId}/assignment` (TRK-009, TRK-010). */
export interface AssignViewingRequest {
  readonly assigneeUserId: Uuid;
  readonly secondAttendeeUserId?: Uuid | null;
}

export interface ViewingView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly listingId: Uuid;
  readonly listingTitle: string;
  readonly conversationId: Uuid;
  readonly seekerUserId: Uuid;
  readonly status: ViewingStatus;
  readonly slot: ViewingSlotView;
  readonly accompanied: boolean;
  /** The organization's own note; null for the person viewing. */
  readonly safetyNote: string | null;
  readonly assigneeUserId: Uuid | null;
  readonly secondAttendeeUserId: Uuid | null;
  readonly cancellation: {
    readonly reason: ViewingCancellationReason;
    readonly note: string | null;
    readonly side: ViewingSide;
    readonly at: IsoDateTime;
  } | null;
  readonly outcome: ViewingOutcome | null;
  readonly completedAt: IsoDateTime | null;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly version: number;
}

/** `GET /viewings/{viewingId}/assignments`: the full history (TRK-009). */
export interface ViewingAssignmentView {
  readonly id: Uuid;
  readonly userId: Uuid;
  readonly role: ViewingAttendeeRole;
  readonly assignedAt: IsoDateTime;
  readonly assignedByUserId: Uuid | null;
  readonly endedAt: IsoDateTime | null;
}

/** `POST /viewings/{viewingId}/travel-statuses`. By an attendee, by hand. */
export interface RecordTravelStatusRequest {
  readonly status: TravelStatus;
  /** With `running_late`: 1 to 180. */
  readonly minutesLate?: number | null;
  readonly note?: string | null;
  /**
   * With `arrived`: whether the attendee's device judged itself at the
   * property. Advisory only: recorded, never required, never blocking
   * (TRK-014). No position is sent or stored with it.
   */
  readonly geofenceConfirmed?: boolean | null;
}

export interface TravelStatusEventView {
  readonly id: Uuid;
  readonly viewingId: Uuid;
  readonly status: TravelStatus;
  readonly minutesLate: number | null;
  readonly note: string | null;
  readonly geofenceConfirmed: boolean | null;
  readonly recordedByUserId: Uuid;
  readonly recordedAt: IsoDateTime;
}

/** `GET` and `PUT /organizations/{organizationId}/viewing-settings` (TRK-007). */
export interface ViewingSettingsView {
  readonly organizationId: Uuid;
  /** Every viewing needs a second attendee before it can be confirmed. */
  readonly requireTwoPersonAttendance: boolean;
  readonly updatedAt: IsoDateTime | null;
}

export interface UpdateViewingSettingsRequest {
  readonly requireTwoPersonAttendance: boolean;
}
