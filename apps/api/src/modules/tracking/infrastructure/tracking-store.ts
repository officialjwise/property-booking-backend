import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { TrackingAccessLogEntity, TrackingSampleEntity } from './tracking.entities';

/** A recorded position, as numbers. Never logged, never put in an event. */
export interface StoredPosition {
  readonly id: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMetres: number;
  readonly recordedAt: Date;
}

/**
 * Raw positions (TRK-031, TRK-037). The table has no organization column:
 * it is reached only here, and only for a session the caller has already
 * been authorized for. The database refuses a sample for a session that is
 * not live (`tracking_samples_session_live`), whatever calls this.
 */
@Injectable()
export class TrackingSamples {
  async record(
    manager: EntityManager,
    sample: {
      sessionId: string;
      sequence: number;
      latitude: number;
      longitude: number;
      accuracyMetres: number;
      recordedAt: Date;
      receivedAt: Date;
    },
  ): Promise<string> {
    const id = randomUUID();
    await manager.getRepository(TrackingSampleEntity).insert({
      id,
      sessionId: sample.sessionId,
      sequence: sample.sequence,
      latitude: sample.latitude.toFixed(6),
      longitude: sample.longitude.toFixed(6),
      accuracyMetres: sample.accuracyMetres.toFixed(2),
      recordedAt: sample.recordedAt,
      receivedAt: sample.receivedAt,
    });
    return id;
  }

  async latest(manager: EntityManager, sessionId: string): Promise<StoredPosition | null> {
    const row = await manager.getRepository(TrackingSampleEntity).findOne({
      where: { sessionId },
      order: { sequence: 'DESC' },
    });
    return row
      ? {
          id: row.id,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          accuracyMetres: Number(row.accuracyMetres),
          recordedAt: row.recordedAt,
        }
      : null;
  }

  /** Hard-deletes a session's positions (TRK-037). Returns how many went. */
  async purge(manager: EntityManager, sessionId: string): Promise<number> {
    const result = await manager.getRepository(TrackingSampleEntity).delete({ sessionId });
    return result.affected ?? 0;
  }

  async count(manager: EntityManager, sessionId: string): Promise<number> {
    return manager.getRepository(TrackingSampleEntity).count({ where: { sessionId } });
  }
}

export type TrackingAccessKind = 'session_read' | 'stream_delivery';

/**
 * TRK-040: every read of a position, by whom, of which sample, when. It
 * outlives the samples, which is why it names a sample without referencing
 * it. Append-only.
 */
@Injectable()
export class TrackingAccessLog {
  async record(
    manager: EntityManager,
    entry: {
      sessionId: string;
      accessorUserId: string;
      kind: TrackingAccessKind;
      sampleId: string;
      at: Date;
    },
  ): Promise<void> {
    await manager.getRepository(TrackingAccessLogEntity).insert({
      id: randomUUID(),
      sessionId: entry.sessionId,
      accessorUserId: entry.accessorUserId,
      accessKind: entry.kind,
      sampleId: entry.sampleId,
      accessedAt: entry.at,
    });
  }
}
