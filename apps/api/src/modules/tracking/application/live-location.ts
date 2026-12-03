import { Inject, Injectable } from '@nestjs/common';
import {
  LiveLocationUnavailableReason,
  TrackingSessionStatus,
  ViewingStatus,
  asIsoDateTime,
  type EtaRange,
  type PositionView,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { PropertyDirectory } from '@/modules/properties/public';
import { distanceMetres, etaRange, positionAge } from '../domain/tracking-rules';
import {
  TrackingAccessLog,
  TrackingSamples,
  type TrackingAccessKind,
} from '../infrastructure/tracking-store';
import { isRecipient, type SessionState } from './tracking-support';

/** A position as it may be shown: always with its age (TRK-031). */
export interface ShownPosition {
  readonly sampleId: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMetres: number;
  readonly recordedAt: Date;
  readonly ageSeconds: number;
  readonly stale: boolean;
}

/**
 * What one person may see of a session now. A stale position is shown
 * marked stale, with no estimate from it, and live location is reported as
 * unavailable so the manual status is what the person relies on (TRK-034).
 */
export type LiveLocation =
  | {
      readonly available: true;
      readonly position: ShownPosition;
      readonly eta: EtaRange | null;
    }
  | {
      readonly available: false;
      readonly reason: LiveLocationUnavailableReason;
      readonly position: ShownPosition | null;
    };

/** An estimate only while the attendee is still on the way. */
const ETA_STATUSES: readonly ViewingStatus[] = [
  ViewingStatus.Confirmed,
  ViewingStatus.AgentEnRoute,
];

export function positionView(position: ShownPosition): PositionView {
  return {
    latitude: position.latitude,
    longitude: position.longitude,
    accuracyMetres: position.accuracyMetres,
    recordedAt: asIsoDateTime(position.recordedAt),
    ageSeconds: position.ageSeconds,
    stale: position.stale,
  };
}

@Injectable()
export class LiveLocations {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly properties: PropertyDirectory,
    private readonly samples: TrackingSamples,
    private readonly accessLog: TrackingAccessLog,
  ) {}

  /**
   * What `viewerUserId` may see of the session at `now`: decided on the
   * session, its consent and its viewing as they stand, never on what they
   * were when the viewer first asked (TRK-025). Only a person the consent
   * names, who is still one of the viewing's people, sees a position.
   */
  async seenBy(
    manager: EntityManager,
    state: SessionState,
    viewerUserId: string,
    now: Date,
  ): Promise<LiveLocation> {
    const unavailable = (reason: LiveLocationUnavailableReason): LiveLocation => ({
      available: false,
      reason,
      position: null,
    });
    switch (state.session.status) {
      case TrackingSessionStatus.Terminated:
        return unavailable(LiveLocationUnavailableReason.Ended);
      case TrackingSessionStatus.Declined:
      case TrackingSessionStatus.Requested:
        return unavailable(LiveLocationUnavailableReason.NotShared);
      default:
        break;
    }
    if (!isRecipient(state, viewerUserId)) {
      return unavailable(LiveLocationUnavailableReason.NotRecipient);
    }
    const latest = await this.samples.latest(manager, state.session.id);
    if (!latest) {
      return unavailable(LiveLocationUnavailableReason.NoPositionYet);
    }
    const age = positionAge(latest.recordedAt, now, this.config.tracking.staleAfterSeconds);
    const position: ShownPosition = {
      sampleId: latest.id,
      latitude: latest.latitude,
      longitude: latest.longitude,
      accuracyMetres: latest.accuracyMetres,
      recordedAt: latest.recordedAt,
      ...age,
    };
    if (age.stale) {
      return { available: false, reason: LiveLocationUnavailableReason.Stale, position };
    }
    return { available: true, position, eta: await this.etaFor(manager, state, position) };
  }

  /**
   * TRK-040: every time a position reaches someone, who, which session,
   * which sample and when. The record outlives the samples and holds no
   * position.
   */
  async disclosed(
    manager: EntityManager,
    state: SessionState,
    viewerUserId: string,
    position: ShownPosition,
    kind: TrackingAccessKind,
    now: Date,
  ): Promise<void> {
    await this.accessLog.record(manager, {
      sessionId: state.session.id,
      accessorUserId: viewerUserId,
      kind,
      sampleId: position.sampleId,
      at: now,
    });
  }

  /** TRK-033: a range to the property, with its uncertainty stated. */
  private async etaFor(
    manager: EntityManager,
    state: SessionState,
    position: ShownPosition,
  ): Promise<EtaRange | null> {
    if (!ETA_STATUSES.includes(state.viewing.status)) {
      return null;
    }
    const property = await this.properties.describe(manager, state.viewing.propertyId);
    if (property?.latitude == null || property.longitude == null) {
      return null;
    }
    return etaRange(
      distanceMetres(position, { latitude: property.latitude, longitude: property.longitude }),
    );
  }
}
