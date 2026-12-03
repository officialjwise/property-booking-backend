import {
  asIsoDateTime,
  type IsoDateTime,
  type LiveLocationView,
  type TrackingSessionView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { positionView, type LiveLocation } from '../application/live-location';
import type { TrackingSessionRecord } from '../application/tracking.use-cases';

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

export function presentLiveLocation(location: LiveLocation): LiveLocationView {
  return location.available
    ? {
        available: true,
        unavailableReason: null,
        position: positionView(location.position),
        eta: location.eta,
      }
    : {
        available: false,
        unavailableReason: location.reason,
        position: location.position ? positionView(location.position) : null,
        eta: null,
      };
}

/**
 * A session for one person. The position, where there is one, is the only
 * location in any response, and only a named recipient on the viewing gets
 * it; the session itself names its parties and its times, nothing more.
 */
export function presentTrackingSession({
  state,
  liveLocation,
}: TrackingSessionRecord): TrackingSessionView {
  const { session, consent } = state;
  return {
    id: uuid(session.id),
    viewingId: uuid(session.viewingId),
    status: session.status,
    sharerUserId: uuid(session.sharerUserId),
    requestedByUserId: uuid(session.requestedBy),
    consent: consent
      ? {
          grantedByUserId: uuid(consent.grantedBy),
          purpose: consent.purpose,
          recipients: consent.recipients.map(uuid),
          captureMechanism: consent.captureMechanism,
          grantedAt: asIsoDateTime(consent.grantedAt),
          expiresAt: asIsoDateTime(consent.expiresAt),
          revokedAt: instant(consent.revokedAt),
        }
      : null,
    expiresAt: instant(session.expiresAt),
    terminatedAt: instant(session.terminatedAt),
    terminationCause: session.terminationCause,
    createdAt: asIsoDateTime(session.createdAt),
    liveLocation: presentLiveLocation(liveLocation),
  };
}
