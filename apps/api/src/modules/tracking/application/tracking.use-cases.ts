import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  SampleOutcome,
  TrackingSessionStatus,
  TrackingTerminationCause,
  type CursorPage,
  type CursorPageQuery,
  type LocationSampleRequest,
  type LocationSampleResult,
  type TrackingConsentRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, IsNull, QueryFailedError, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ViewingDirectory } from '@/modules/viewings/public';
import {
  OPEN_SESSION_STATUSES,
  consentExpiry,
  judgeSample,
  taskIsLive,
} from '../domain/tracking-rules';
import { TrackingBroker } from '../infrastructure/tracking-broker';
import { TrackingSamples } from '../infrastructure/tracking-store';
import { TrackingTables } from '../infrastructure/tracking-tables';
import { LiveLocations, type LiveLocation } from './live-location';
import {
  TrackingSessions,
  currentTaskPeopleOf,
  ensureLiveTrackingEnabled,
  participantScope,
  sessionResource,
  type SessionState,
} from './tracking-support';

/** A session as one person may see it. */
export interface TrackingSessionRecord {
  readonly state: SessionState;
  readonly liveLocation: LiveLocation;
}

type SessionAction =
  | typeof Action.TrackingSessionRead
  | typeof Action.TrackingConsentGrant
  | typeof Action.TrackingConsentDecline
  | typeof Action.TrackingConsentRevoke
  | typeof Action.TrackingSampleSubmit;

const ENDED_STATUSES: readonly TrackingSessionStatus[] = [
  TrackingSessionStatus.Terminated,
  TrackingSessionStatus.Declined,
];

function taskNotLive(): AppError {
  return new AppError(
    ErrorCode.TRACKING_TASK_NOT_LIVE,
    'Live location is only for a confirmed viewing, from shortly before it starts until it ends.',
  );
}

function sessionEnded(): AppError {
  return new AppError(
    ErrorCode.TRACKING_SESSION_TERMINATED,
    'This session has ended. Nothing more is shared on it.',
  );
}

function notSharer(what: string): AppError {
  return new AppError(ErrorCode.TRACKING_NOT_PARTICIPANT, what);
}

function isSessionNotLiveInDatabase(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError: unknown = error.driverError;
  return (
    typeof driverError === 'object' &&
    driverError !== null &&
    'constraint' in driverError &&
    driverError.constraint === 'tracking_samples_session_live'
  );
}

/**
 * Every session route reaches the session the same way: by its id, told it
 * does not exist unless a participant asks (TRK-026), and settled first, so
 * whatever has ended it is applied before anything is decided on it. A write
 * locks the row, so the decision and the change are made on one state.
 */
@Injectable()
export class SessionAccess {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly sessions: TrackingSessions,
  ) {}

  async reach(
    manager: EntityManager,
    subject: UserSubject,
    sessionId: string,
    action: SessionAction,
    now: Date,
    lock: boolean,
  ): Promise<SessionState> {
    const found = await this.sessions.state(manager, sessionId, lock);
    if (!found) {
      throw notFound('Tracking session');
    }
    this.authorization.ensure(subject, action, sessionResource(found));
    return this.sessions.settle(manager, found, now);
  }
}

/**
 * TRK-016, TRK-017: a participant of a live viewing asks for the attendee's
 * position. Nothing is shared yet: the session waits for that attendee's own
 * consent. One open session per viewing; it lasts no longer than the
 * viewing does.
 */
@Injectable()
export class OpenTrackingSessionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly viewings: ViewingDirectory,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
  ) {}

  async execute(subject: UserSubject, viewingId: string): Promise<TrackingSessionRecord> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      // Locked, so two requests for one viewing take turns.
      const viewing = await this.viewings.task(manager, viewingId, true);
      if (!viewing) {
        throw notFound('Viewing');
      }
      this.authorization.ensure(subject, Action.TrackingSessionCreate, {
        type: 'viewing',
        organizationId: viewing.organizationId,
        seekerUserId: viewing.seekerUserId,
        attendeeUserIds: currentTaskPeopleOf(viewing).filter(
          (userId) => userId !== viewing.seekerUserId,
        ),
      });
      if (
        viewing.assigneeUserId === null ||
        !taskIsLive(viewing, now, this.config.tracking.leadMinutes)
      ) {
        throw taskNotLive();
      }
      const scope = participantScope(viewing.organizationId);
      const open = await TrackingTables.sessions.findOne(manager, scope, {
        viewingId: viewing.id,
        status: In([...OPEN_SESSION_STATUSES]),
      });
      if (open) {
        throw conflict('This viewing already has a live location session. Use that one.');
      }
      const sessionId = randomUUID();
      await TrackingTables.sessions.insert(manager, scope, {
        id: sessionId,
        organizationId: viewing.organizationId,
        viewingId: viewing.id,
        sharerUserId: viewing.assigneeUserId,
        requestedBy: subject.userId,
        status: TrackingSessionStatus.Requested,
        // Unanswered, it ends with the viewing it was for (TRK-020).
        expiresAt: new Date(viewing.endsAt.getTime() + this.config.tracking.graceMinutes * 60_000),
        lastSequence: 0,
        lastRecordedAt: null,
        declinedAt: null,
        terminatedAt: null,
        terminationCause: null,
        samplesPurgedAt: null,
        samplesPurgedCount: null,
        createdAt: now,
        updatedAt: now,
      });
      const state = (await this.sessions.state(manager, sessionId))!;
      return { state, liveLocation: await this.live.seenBy(manager, state, subject.userId, now) };
    });
  }
}

/**
 * A session as the caller may see it. A named recipient who is still on the
 * viewing gets the newest position with its age; anyone else is told why
 * there is none. Every position shown is logged (TRK-040).
 */
@Injectable()
export class GetTrackingSessionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: SessionAccess,
    private readonly live: LiveLocations,
  ) {}

  async execute(subject: UserSubject, sessionId: string): Promise<TrackingSessionRecord> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const state = await this.access.reach(
        manager,
        subject,
        sessionId,
        Action.TrackingSessionRead,
        now,
        false,
      );
      const liveLocation = await this.live.seenBy(manager, state, subject.userId, now);
      if (liveLocation.position) {
        await this.live.disclosed(
          manager,
          state,
          subject.userId,
          liveLocation.position,
          'session_read',
          now,
        );
      }
      return { state, liveLocation };
    });
  }
}

/** The sessions of a viewing, newest first, for its people. */
@Injectable()
export class ListViewingTrackingSessionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly viewings: ViewingDirectory,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<TrackingSessionRecord>> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const viewing = await this.viewings.task(manager, viewingId);
      if (!viewing) {
        throw notFound('Viewing');
      }
      this.authorization.ensure(subject, Action.TrackingSessionRead, {
        type: 'tracking_session',
        organizationId: viewing.organizationId,
        participantUserIds: currentTaskPeopleOf(viewing),
      });
      const rows = await keysetPage(
        TrackingTables.sessions
          .createQueryBuilder(manager, participantScope(viewing.organizationId), 'session')
          .andWhere('session.viewingId = :viewingId', { viewingId: viewing.id }),
        'session',
        'createdAt',
        query,
      ).getMany();
      const records = new Map<string, TrackingSessionRecord>();
      for (const row of rows) {
        const state = await this.sessions.settle(
          manager,
          await this.sessions.stateOf(manager, row),
          now,
        );
        const liveLocation = await this.live.seenBy(manager, state, subject.userId, now);
        if (liveLocation.position) {
          await this.live.disclosed(
            manager,
            state,
            subject.userId,
            liveLocation.position,
            'session_read',
            now,
          );
        }
        records.set(row.id, { state, liveLocation });
      }
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => records.get(row.id)!,
      );
    });
  }
}

/**
 * TRK-018, TRK-019: the attendee, and only the attendee, consents to sharing
 * their position, affirmatively, for this session only, naming who may see
 * it. The consent lasts no longer than asked, the server's maximum, and the
 * viewing plus a grace period, whichever ends first (TRK-020).
 */
@Injectable()
export class GrantTrackingConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: SessionAccess,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
    private readonly audit: AuditService,
    private readonly broker: TrackingBroker,
  ) {}

  async execute(
    subject: UserSubject,
    sessionId: string,
    request: TrackingConsentRequest,
  ): Promise<TrackingSessionRecord> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const state = await this.access.reach(
        manager,
        subject,
        sessionId,
        Action.TrackingConsentGrant,
        now,
        true,
      );
      const { session, viewing } = state;
      if (subject.userId !== session.sharerUserId) {
        throw notSharer('Only the person whose position would be shared can consent to it.');
      }
      if (ENDED_STATUSES.includes(session.status)) {
        throw sessionEnded();
      }
      if (session.status !== TrackingSessionStatus.Requested) {
        throw conflict('Consent has already been given on this session.');
      }
      if (!taskIsLive(viewing, now, this.config.tracking.leadMinutes)) {
        throw taskNotLive();
      }
      // TRK-019: only the viewing's own people, never the sharer themself.
      const eligible = currentTaskPeopleOf(viewing).filter(
        (userId) => userId !== session.sharerUserId,
      );
      const recipients = [...new Set(request.recipients)];
      if (recipients.some((userId) => !eligible.includes(userId))) {
        throw validationFailed([
          {
            field: 'recipients',
            rule: 'participants',
            message: 'must name only people on this viewing, other than you',
          },
        ]);
      }
      const expiresAt = consentExpiry({
        now,
        requestedMinutes: request.durationMinutes,
        maximumMinutes: this.config.domain.trackingSessionMaxMinutes,
        viewingEndsAt: viewing.endsAt,
        graceMinutes: this.config.tracking.graceMinutes,
      });
      if (expiresAt === null) {
        throw taskNotLive();
      }
      const scope = participantScope(session.organizationId);
      await TrackingTables.consents.insert(manager, scope, {
        id: randomUUID(),
        organizationId: session.organizationId,
        sessionId: session.id,
        grantedBy: subject.userId,
        purpose: request.purpose,
        recipients,
        captureMechanism: request.captureMechanism,
        affirmed: true,
        grantedAt: now,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
      });
      await TrackingTables.sessions.update(
        manager,
        scope,
        { id: session.id, status: TrackingSessionStatus.Requested },
        { status: TrackingSessionStatus.Consented, expiresAt, updatedAt: now },
      );
      await this.audit.record(
        {
          action: AuditAction.TrackingConsentGranted,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: session.organizationId,
          targetType: 'tracking_session',
          targetId: session.id,
          metadata: {
            viewingId: session.viewingId,
            purpose: request.purpose,
            captureMechanism: request.captureMechanism,
            recipients,
            expiresAt: expiresAt.toISOString(),
          },
        },
        manager,
      );
      await this.broker.signal(manager, session.id, 'changed');
      const fresh = (await this.sessions.state(manager, session.id))!;
      return {
        state: fresh,
        liveLocation: await this.live.seenBy(manager, fresh, subject.userId, now),
      };
    });
  }
}

/** TRK-018: the attendee says no. The session ends; nothing was ever shared. */
@Injectable()
export class DeclineTrackingConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: SessionAccess,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
    private readonly audit: AuditService,
    private readonly broker: TrackingBroker,
  ) {}

  async execute(subject: UserSubject, sessionId: string): Promise<TrackingSessionRecord> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const state = await this.access.reach(
        manager,
        subject,
        sessionId,
        Action.TrackingConsentDecline,
        now,
        true,
      );
      const { session } = state;
      if (subject.userId !== session.sharerUserId) {
        throw notSharer('Only the person whose position would be shared can decline to share it.');
      }
      if (ENDED_STATUSES.includes(session.status)) {
        throw sessionEnded();
      }
      if (session.status !== TrackingSessionStatus.Requested) {
        throw conflict('Consent was given on this session. Revoke it to stop sharing.');
      }
      await TrackingTables.sessions.update(
        manager,
        participantScope(session.organizationId),
        { id: session.id, status: TrackingSessionStatus.Requested },
        { status: TrackingSessionStatus.Declined, declinedAt: now, updatedAt: now },
      );
      await this.audit.record(
        {
          action: AuditAction.TrackingConsentDeclined,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: session.organizationId,
          targetType: 'tracking_session',
          targetId: session.id,
          metadata: { viewingId: session.viewingId },
        },
        manager,
      );
      await this.broker.signal(manager, session.id, 'ended');
      const fresh = (await this.sessions.state(manager, session.id))!;
      return {
        state: fresh,
        liveLocation: await this.live.seenBy(manager, fresh, subject.userId, now),
      };
    });
  }
}

/**
 * INV-C1: the attendee withdraws consent and sharing stops dead. The session
 * ends in the same commit, every node's streams are told, and the database
 * refuses any sample for it from then on, however late it arrives.
 */
@Injectable()
export class RevokeTrackingConsentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: SessionAccess,
    private readonly sessions: TrackingSessions,
    private readonly live: LiveLocations,
  ) {}

  async execute(subject: UserSubject, sessionId: string): Promise<TrackingSessionRecord> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const state = await this.access.reach(
        manager,
        subject,
        sessionId,
        Action.TrackingConsentRevoke,
        now,
        true,
      );
      const { session, consent } = state;
      if (subject.userId !== session.sharerUserId) {
        throw notSharer('Only the person who consented can withdraw the consent.');
      }
      if (ENDED_STATUSES.includes(session.status)) {
        throw sessionEnded();
      }
      if (consent === null) {
        throw conflict('Nothing is being shared on this session. Decline the request instead.');
      }
      const scope = participantScope(session.organizationId);
      await TrackingTables.consents.update(
        manager,
        scope,
        { id: consent.id, revokedAt: IsNull() },
        { revokedAt: now, revokedBy: subject.userId },
      );
      await this.sessions.terminate(
        manager,
        session,
        TrackingTerminationCause.ConsentRevoked,
        now,
        subject.userId,
      );
      const fresh = (await this.sessions.state(manager, session.id))!;
      return {
        state: fresh,
        liveLocation: await this.live.seenBy(manager, fresh, subject.userId, now),
      };
    });
  }
}

/**
 * TRK-031, TRK-032, INV-C8: the attendee's device sends a reading. Only on a
 * consented, live session; a reading too inaccurate to show is refused, and a
 * replayed, out-of-order or already stale one is discarded unstored. The
 * database itself refuses a reading for a session that is not live, so one
 * that races a termination is never kept.
 *
 * Nothing here logs the reading, and the response does not echo it.
 */
@Injectable()
export class SubmitLocationSampleUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: SessionAccess,
    private readonly samples: TrackingSamples,
    private readonly broker: TrackingBroker,
  ) {}

  async execute(
    subject: UserSubject,
    sessionId: string,
    sample: LocationSampleRequest,
  ): Promise<LocationSampleResult> {
    ensureLiveTrackingEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const state = await this.access.reach(
        manager,
        subject,
        sessionId,
        Action.TrackingSampleSubmit,
        now,
        true,
      );
      const { session } = state;
      if (subject.userId !== session.sharerUserId) {
        throw notSharer('Only the person sharing their position sends it.');
      }
      if (ENDED_STATUSES.includes(session.status)) {
        throw sessionEnded();
      }
      if (session.status === TrackingSessionStatus.Requested || state.consent === null) {
        throw new AppError(
          ErrorCode.TRACKING_CONSENT_REQUIRED,
          'Nothing is shared until you consent on this session.',
        );
      }
      const recordedAt = new Date(sample.recordedAt);
      const verdict = judgeSample(
        { accuracyMetres: sample.accuracyMetres, recordedAt, sequence: sample.sequence },
        { lastSequence: session.lastSequence, lastRecordedAt: session.lastRecordedAt },
        now,
        {
          minimumAccuracyMetres: this.config.tracking.minimumAccuracyMetres,
          staleAfterSeconds: this.config.tracking.staleAfterSeconds,
        },
      );
      if (verdict.kind === 'refuse') {
        throw validationFailed([
          verdict.rule === 'accuracy_threshold'
            ? {
                field: 'accuracyMetres',
                rule: verdict.rule,
                message: `must be ${this.config.tracking.minimumAccuracyMetres} metres or better`,
              }
            : { field: 'recordedAt', rule: verdict.rule, message: 'must not be in the future' },
        ]);
      }
      if (verdict.kind === 'discard') {
        return { outcome: SampleOutcome.Discarded, reason: verdict.reason };
      }
      try {
        await this.samples.record(manager, {
          sessionId: session.id,
          sequence: sample.sequence,
          latitude: sample.latitude,
          longitude: sample.longitude,
          accuracyMetres: sample.accuracyMetres,
          recordedAt,
          receivedAt: now,
        });
      } catch (error) {
        if (isSessionNotLiveInDatabase(error)) {
          throw sessionEnded();
        }
        throw error;
      }
      await TrackingTables.sessions.update(
        manager,
        participantScope(session.organizationId),
        { id: session.id },
        {
          status: TrackingSessionStatus.Active,
          lastSequence: sample.sequence,
          lastRecordedAt: recordedAt,
          updatedAt: now,
        },
      );
      await this.broker.signal(manager, session.id, 'sample');
      return { outcome: SampleOutcome.Recorded, reason: null };
    });
  }
}
