import type { IsoDateTime, Uuid } from './common/branded';
import type { TrackingSessionStatus, TrackingTerminationCause } from './enums';

/**
 * Consented live location for one viewing. TRK-016 to TRK-042, ADR-0003.
 * Every path is relative to `/api/v1`.
 *
 * A session belongs to one confirmed viewing and nothing else. The person
 * sharing their position consents to it affirmatively, for this session only,
 * naming who may see it; it ends by itself at its expiry, and it ends at once
 * when the consent is revoked, the viewing is completed, cancelled or
 * reassigned, or an account or organization involved is suspended. Every
 * read and every delivery is authorized against the state at that moment.
 *
 * Manual travel status on the viewing is always available and never depends
 * on any of this (TRK-034). Behind `FEATURE_LIVE_TRACKING`; with it off, these
 * routes answer `403 FEATURE_DISABLED`.
 */

export const TrackingPurpose = {
  /** Showing the attendee's approach to the person they are meeting. */
  ViewingJourney: 'viewing_journey',
} as const;
export type TrackingPurpose = (typeof TrackingPurpose)[keyof typeof TrackingPurpose];

/** How the consent was captured (TRK-018). */
export const TrackingCaptureMechanism = {
  /** The person affirmed it in the app, for this session. */
  InAppAffirmation: 'in_app_affirmation',
} as const;
export type TrackingCaptureMechanism =
  (typeof TrackingCaptureMechanism)[keyof typeof TrackingCaptureMechanism];

/** Why a position cannot be shown (TRK-034). Manual status remains. */
export const LiveLocationUnavailableReason = {
  /** No consent has been given, or it was declined. */
  NotShared: 'not_shared',
  NoPositionYet: 'no_position_yet',
  /** The newest position is older than the staleness threshold. */
  Stale: 'stale',
  /** The session has ended. */
  Ended: 'ended',
  /** The caller is not a named recipient. */
  NotRecipient: 'not_recipient',
} as const;
export type LiveLocationUnavailableReason =
  (typeof LiveLocationUnavailableReason)[keyof typeof LiveLocationUnavailableReason];

/** What happened to a submitted sample (TRK-031, INV-C8). */
export const SampleOutcome = {
  Recorded: 'recorded',
  Discarded: 'discarded',
} as const;
export type SampleOutcome = (typeof SampleOutcome)[keyof typeof SampleOutcome];

export const SampleDiscardReason = {
  /** Its sequence number was already used. */
  Replayed: 'replayed',
  /** Older than a sample already recorded. */
  OutOfOrder: 'out_of_order',
  /** Taken longer ago than the staleness threshold. */
  TooOld: 'too_old',
} as const;
export type SampleDiscardReason = (typeof SampleDiscardReason)[keyof typeof SampleDiscardReason];

/**
 * `POST /tracking-sessions`. A participant of a live viewing asks for the
 * attendee's position. The session waits for that attendee's consent; nothing
 * is shared until they give it (TRK-016, TRK-017).
 */
export interface CreateTrackingSessionRequest {
  readonly viewingId: Uuid;
}

/**
 * `POST /tracking-sessions/{sessionId}/consents`. Only the person whose
 * position would be shared. Nothing defaults: `affirmed` must be literally
 * `true`, and consent never carries from one session to another (TRK-018).
 */
export interface TrackingConsentRequest {
  readonly affirmed: true;
  readonly purpose: TrackingPurpose;
  /** Who may see the position: participants of the viewing, by account id. At least one. */
  readonly recipients: readonly Uuid[];
  readonly captureMechanism: TrackingCaptureMechanism;
  /** How long the consent lasts. Capped by the server's maximum and the viewing's end. */
  readonly durationMinutes: number;
}

export interface TrackingConsentView {
  readonly grantedByUserId: Uuid;
  readonly purpose: TrackingPurpose;
  readonly recipients: readonly Uuid[];
  readonly captureMechanism: TrackingCaptureMechanism;
  readonly grantedAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
  readonly revokedAt: IsoDateTime | null;
}

/**
 * `POST /tracking-sessions/{sessionId}/samples`. Only the sharer, only while
 * the session is live. A sample less accurate than the threshold is refused
 * with `422`; a replayed, out-of-order or too-old one is discarded (TRK-031,
 * TRK-032, INV-C8).
 */
export interface LocationSampleRequest {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMetres: number;
  /** When the device took the reading. */
  readonly recordedAt: IsoDateTime;
  /** Increasing per session, from 1. */
  readonly sequence: number;
}

export interface LocationSampleResult {
  readonly outcome: SampleOutcome;
  readonly reason: SampleDiscardReason | null;
}

/** A position, always with its age (TRK-031). */
export interface PositionView {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMetres: number;
  readonly recordedAt: IsoDateTime;
  readonly ageSeconds: number;
  readonly stale: boolean;
}

/**
 * An arrival estimate is a range with its uncertainty stated, never a
 * guarantee (TRK-033).
 */
export interface EtaRange {
  readonly earliestMinutes: number;
  readonly latestMinutes: number;
  readonly statement: string;
}

export interface LiveLocationView {
  readonly available: boolean;
  readonly unavailableReason: LiveLocationUnavailableReason | null;
  readonly position: PositionView | null;
  readonly eta: EtaRange | null;
}

export interface TrackingSessionView {
  readonly id: Uuid;
  readonly viewingId: Uuid;
  readonly status: TrackingSessionStatus;
  /** Whose position the session would share: the viewing's assignee. */
  readonly sharerUserId: Uuid;
  readonly requestedByUserId: Uuid;
  readonly consent: TrackingConsentView | null;
  readonly expiresAt: IsoDateTime | null;
  readonly terminatedAt: IsoDateTime | null;
  readonly terminationCause: TrackingTerminationCause | null;
  readonly createdAt: IsoDateTime;
  /** For a named recipient: the newest position and its age; for anyone else, why there is none. */
  readonly liveLocation: LiveLocationView;
}

/**
 * Events on `GET /tracking-sessions/{sessionId}/stream`, a
 * `text/event-stream`. The event name is `type`; the data is this object as
 * JSON. The stream ends after `terminated`, and is re-authorized on every
 * event against the session as it then stands (TRK-025): a stream never
 * outlives the permission that opened it.
 */
export type TrackingStreamEvent =
  | { readonly type: 'position'; readonly position: PositionView; readonly eta: EtaRange | null }
  | { readonly type: 'unavailable'; readonly reason: LiveLocationUnavailableReason }
  | { readonly type: 'terminated'; readonly cause: TrackingTerminationCause | null };
