import { Inject, Injectable, Logger, type MessageEvent } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  LiveLocationUnavailableReason,
  TrackingSessionStatus,
  type TrackingStreamEvent,
} from '@officialjwise/property-booking-contracts';
import { Observable } from 'rxjs';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import { TrackingBroker } from '../infrastructure/tracking-broker';
import { LiveLocations, positionView } from './live-location';
import { TrackingSessions, ensureLiveTrackingEnabled, sessionResource } from './tracking-support';

/** What one evaluation of a stream decided: an event to send, or that permission is gone. */
type Delivery =
  | { readonly kind: 'event'; readonly event: TrackingStreamEvent }
  | { readonly kind: 'refused'; readonly error: AppError };

/**
 * `GET /tracking-sessions/{id}/stream` (TRK-024, TRK-025, TRK-028).
 *
 * A stream holds nothing it could deliver from. Each time anything happens
 * to the session, on whichever node, and on a heartbeat besides, it reads
 * the session again from the database and decides afresh: is the caller
 * still a participant, with an active account; is the session still live;
 * are they still named by the consent and still on the viewing. Only then is
 * a position sent, and every position sent is logged. So a stream never
 * outlives the permission that opened it, a reconnect to any node gets the
 * same answer, and once a session ends the next thing a stream sends is that
 * it ended, after which it closes.
 */
@Injectable()
export class TrackingStreams {
  private readonly logger = new Logger(TrackingStreams.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly accounts: AccountDirectory,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
    private readonly broker: TrackingBroker,
  ) {}

  /**
   * Authorizes the opening and returns the stream. A refusal is thrown
   * here, before any event, so it reaches the caller as an ordinary error
   * response: a stranger is told the session does not exist.
   */
  async open(subject: UserSubject, sessionId: string): Promise<Observable<MessageEvent>> {
    ensureLiveTrackingEnabled(this.config);
    const first = await this.evaluate(subject, sessionId);
    if (first.kind === 'refused') {
      throw first.error;
    }
    return new Observable<MessageEvent>((subscriber) => {
      let finished = false;
      let busy = false;
      let again = false;
      const send = (event: TrackingStreamEvent): void => {
        subscriber.next({ type: event.type, data: event });
      };
      const finish = (): void => {
        if (!finished) {
          finished = true;
          subscriber.complete();
        }
      };
      const apply = (delivery: Delivery): void => {
        if (finished) {
          return;
        }
        if (delivery.kind === 'refused') {
          // Permission went while the stream was open: say so, and close.
          send({ type: 'unavailable', reason: LiveLocationUnavailableReason.NotRecipient });
          finish();
          return;
        }
        send(delivery.event);
        if (delivery.event.type === 'terminated') {
          finish();
        }
      };
      const tick = (): void => {
        if (finished) {
          return;
        }
        if (busy) {
          again = true;
          return;
        }
        busy = true;
        void this.evaluate(subject, sessionId)
          .then(apply, (error: unknown) => {
            // Nothing is sent on a failed read: the next signal or heartbeat tries again.
            this.logger.warn(
              `Tracking stream could not re-read its session: ${error instanceof Error ? error.name : 'unknown error'}`,
            );
          })
          .finally(() => {
            busy = false;
            if (again) {
              again = false;
              tick();
            }
          });
      };
      const unsubscribe = this.broker.subscribe(sessionId, tick);
      const heartbeat = setInterval(tick, this.config.tracking.sweepSeconds * 1000);
      heartbeat.unref();
      apply(first);
      return () => {
        finished = true;
        unsubscribe();
        clearInterval(heartbeat);
      };
    });
  }

  /** One decision, on the state as it stands now. */
  private evaluate(subject: UserSubject, sessionId: string): Promise<Delivery> {
    return this.dataSource.transaction(async (manager): Promise<Delivery> => {
      const now = this.clock.now();
      const found = await this.sessions.state(manager, sessionId);
      if (!found) {
        return { kind: 'refused', error: notFound('Tracking session') };
      }
      const active = await this.accounts.activeAmong(manager, [subject.userId]);
      if (!active.has(subject.userId)) {
        return { kind: 'refused', error: notFound('Tracking session') };
      }
      try {
        this.authorization.ensure(subject, Action.TrackingStreamOpen, sessionResource(found));
      } catch (error) {
        if (error instanceof AppError) {
          return { kind: 'refused', error };
        }
        throw error;
      }
      const state = await this.sessions.settle(manager, found, now);
      const { session } = state;
      if (
        session.status === TrackingSessionStatus.Terminated ||
        session.status === TrackingSessionStatus.Declined
      ) {
        return { kind: 'event', event: { type: 'terminated', cause: session.terminationCause } };
      }
      const location = await this.live.seenBy(manager, state, subject.userId, now);
      if (!location.available) {
        return { kind: 'event', event: { type: 'unavailable', reason: location.reason } };
      }
      await this.live.disclosed(
        manager,
        state,
        subject.userId,
        location.position,
        'stream_delivery',
        now,
      );
      return {
        kind: 'event',
        event: { type: 'position', position: positionView(location.position), eta: location.eta },
      };
    });
  }
}
