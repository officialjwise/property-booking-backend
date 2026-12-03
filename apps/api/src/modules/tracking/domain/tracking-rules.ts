import {
  SampleDiscardReason,
  TrackingSessionStatus,
  TrackingTerminationCause,
  ViewingStatus,
  type EtaRange,
} from '@officialjwise/property-booking-contracts';

/**
 * The rules of live tracking as pure functions (ADR-0003). Nothing here reads
 * a clock or a table: each takes the state as it stands and the moment of
 * asking, so the same answer is given on any node, at any time, for the same
 * facts (TRK-025, TRK-028).
 */

/* ----------------------------------------------------------------- consent */

export interface ConsentState {
  readonly affirmed: boolean;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

export type ConsentInvalidity = 'not_affirmed' | 'revoked' | 'expired';

/** TRK-018: consent is valid only if it was affirmed, is unrevoked, and has not expired. */
export function consentValidity(
  consent: ConsentState | null,
  now: Date,
): { readonly valid: true } | { readonly valid: false; readonly reason: ConsentInvalidity } {
  if (consent === null || !consent.affirmed) {
    return { valid: false, reason: 'not_affirmed' };
  }
  if (consent.revokedAt !== null && consent.revokedAt.getTime() <= now.getTime()) {
    return { valid: false, reason: 'revoked' };
  }
  if (consent.expiresAt.getTime() <= now.getTime()) {
    return { valid: false, reason: 'expired' };
  }
  return { valid: true };
}

/**
 * TRK-020: the hard expiry. The shortest of what the person asked for, the
 * server's maximum, and the end of the viewing plus a grace period: a session
 * never outlives the appointment it serves. Null when that moment has passed.
 */
export function consentExpiry(input: {
  readonly now: Date;
  readonly requestedMinutes: number;
  readonly maximumMinutes: number;
  readonly viewingEndsAt: Date;
  readonly graceMinutes: number;
}): Date | null {
  const minutes = Math.min(input.requestedMinutes, input.maximumMinutes);
  const expiry = Math.min(
    input.now.getTime() + minutes * 60_000,
    input.viewingEndsAt.getTime() + input.graceMinutes * 60_000,
  );
  return expiry > input.now.getTime() ? new Date(expiry) : null;
}

/** A viewing agreed by both sides and not yet over: the only task a session serves (TRK-016). */
export const LIVE_TASK_STATUSES: readonly ViewingStatus[] = [
  ViewingStatus.Confirmed,
  ViewingStatus.AgentEnRoute,
  ViewingStatus.Arrived,
  ViewingStatus.InProgress,
];

/**
 * Whether a session may be opened for a viewing at `now`: a live viewing
 * (confirmed and not over), from shortly before it starts until it ends
 * (TRK-016, TRK-017).
 */
export function taskIsLive(
  viewing: { readonly status: ViewingStatus; readonly startsAt: Date; readonly endsAt: Date },
  now: Date,
  leadMinutes: number,
): boolean {
  return (
    LIVE_TASK_STATUSES.includes(viewing.status) &&
    now.getTime() >= viewing.startsAt.getTime() - leadMinutes * 60_000 &&
    now.getTime() < viewing.endsAt.getTime()
  );
}

/* ------------------------------------------------------------- termination */

/** Everything that decides whether a session may continue, as it stands now. */
export interface SessionSnapshot {
  readonly status: TrackingSessionStatus;
  readonly expiresAt: Date | null;
  readonly sharerUserId: string;
  readonly consent: ConsentState | null;
  readonly viewing: {
    readonly status: ViewingStatus;
    readonly assigneeUserId: string | null;
    readonly endsAt: Date;
  };
  /** Accounts that matter to the session: the sharer and every named recipient. */
  readonly suspendedAccount: boolean;
  readonly organizationActive: boolean;
}

export const OPEN_SESSION_STATUSES: readonly TrackingSessionStatus[] = [
  TrackingSessionStatus.Requested,
  TrackingSessionStatus.Consented,
  TrackingSessionStatus.Active,
];

/**
 * The cause that ends an open session at `now`, or null if it may go on.
 * One of the seven (TRK-022); the first that applies, in a fixed order, so
 * every node names the same one.
 */
export function terminationCauseAt(
  snapshot: SessionSnapshot,
  now: Date,
): TrackingTerminationCause | null {
  if (!OPEN_SESSION_STATUSES.includes(snapshot.status)) {
    return null;
  }
  if (snapshot.consent?.revokedAt) {
    return TrackingTerminationCause.ConsentRevoked;
  }
  if (!snapshot.organizationActive) {
    return TrackingTerminationCause.OrganizationSuspended;
  }
  if (snapshot.suspendedAccount) {
    return TrackingTerminationCause.AccountSuspended;
  }
  if (snapshot.viewing.status === ViewingStatus.Cancelled) {
    return TrackingTerminationCause.TaskCancelled;
  }
  if (
    snapshot.viewing.status === ViewingStatus.Completed ||
    snapshot.viewing.status === ViewingStatus.NoShow
  ) {
    return TrackingTerminationCause.TaskCompleted;
  }
  // Moved back to a proposal: the appointment the session served is off.
  if (!LIVE_TASK_STATUSES.includes(snapshot.viewing.status)) {
    return TrackingTerminationCause.TaskCancelled;
  }
  if (snapshot.viewing.assigneeUserId !== snapshot.sharerUserId) {
    return TrackingTerminationCause.Reassigned;
  }
  const expired =
    (snapshot.expiresAt !== null && snapshot.expiresAt.getTime() <= now.getTime()) ||
    (snapshot.consent !== null && snapshot.consent.expiresAt.getTime() <= now.getTime()) ||
    // A session nobody consented to ends with the viewing it was for.
    (snapshot.status === TrackingSessionStatus.Requested &&
      snapshot.viewing.endsAt.getTime() <= now.getTime());
  return expired ? TrackingTerminationCause.Expired : null;
}

/* ----------------------------------------------------------------- samples */

export interface SampleThresholds {
  /** Readings less accurate than this are refused (TRK-032). */
  readonly minimumAccuracyMetres: number;
  /** A position older than this is stale (TRK-031). */
  readonly staleAfterSeconds: number;
}

export type SampleVerdict =
  | { readonly kind: 'record' }
  | { readonly kind: 'refuse'; readonly rule: 'accuracy_threshold' | 'recorded_in_future' }
  | { readonly kind: 'discard'; readonly reason: SampleDiscardReason };

/**
 * What to do with a submitted sample (TRK-031, TRK-032, INV-C8). Refused when
 * it is too inaccurate to show or claims a time in the future; discarded
 * when its sequence was used, it is older than one already recorded, or it is
 * already stale on arrival. A discarded sample is never stored or delivered.
 */
export function judgeSample(
  sample: { readonly accuracyMetres: number; readonly recordedAt: Date; readonly sequence: number },
  session: { readonly lastSequence: number; readonly lastRecordedAt: Date | null },
  now: Date,
  thresholds: SampleThresholds,
): SampleVerdict {
  if (sample.accuracyMetres > thresholds.minimumAccuracyMetres) {
    return { kind: 'refuse', rule: 'accuracy_threshold' };
  }
  // A little clock skew between a phone and the server is normal.
  if (sample.recordedAt.getTime() > now.getTime() + 30_000) {
    return { kind: 'refuse', rule: 'recorded_in_future' };
  }
  if (sample.sequence <= session.lastSequence) {
    return { kind: 'discard', reason: SampleDiscardReason.Replayed };
  }
  if (
    session.lastRecordedAt !== null &&
    sample.recordedAt.getTime() <= session.lastRecordedAt.getTime()
  ) {
    return { kind: 'discard', reason: SampleDiscardReason.OutOfOrder };
  }
  if (now.getTime() - sample.recordedAt.getTime() > thresholds.staleAfterSeconds * 1000) {
    return { kind: 'discard', reason: SampleDiscardReason.TooOld };
  }
  return { kind: 'record' };
}

/** Every displayed position carries its age; past the threshold it is marked stale (TRK-031). */
export function positionAge(
  recordedAt: Date,
  now: Date,
  staleAfterSeconds: number,
): { readonly ageSeconds: number; readonly stale: boolean } {
  const ageSeconds = Math.max(0, Math.floor((now.getTime() - recordedAt.getTime()) / 1000));
  return { ageSeconds, stale: ageSeconds > staleAfterSeconds };
}

/* --------------------------------------------------------------------- ETA */

const EARTH_RADIUS_METRES = 6_371_000;

/** Great-circle distance in metres. */
export function distanceMetres(
  from: { readonly latitude: number; readonly longitude: number },
  to: { readonly latitude: number; readonly longitude: number },
): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = radians(to.latitude - from.latitude);
  const dLng = radians(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Urban travel, slowest and fastest, for the range. Roads are longer than a
 * straight line, and traffic varies, so the range is wide on purpose.
 */
const SLOWEST_KMH = 12;
const FASTEST_KMH = 40;
const ROUTE_FACTOR = 1.4;

export const ETA_STATEMENT =
  'An estimate from the distance in a straight line, not a promise. Traffic and the route taken can change it.';

/**
 * TRK-033: an arrival estimate is a range with its uncertainty stated, never
 * a single time and never a guarantee. A stale or inaccurate position widens
 * nothing here: the caller does not offer an estimate from a stale position.
 */
export function etaRange(distance: number): EtaRange {
  const routeKm = (distance * ROUTE_FACTOR) / 1000;
  const earliest = Math.floor((routeKm / FASTEST_KMH) * 60);
  const latest = Math.max(earliest + 5, Math.ceil((routeKm / SLOWEST_KMH) * 60) + 5);
  return { earliestMinutes: earliest, latestMinutes: latest, statement: ETA_STATEMENT };
}
