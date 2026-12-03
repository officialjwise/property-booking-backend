import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AuditAction,
  OrganizationStatus,
  TrackingSessionStatus,
  type TrackingTerminationCause,
} from '@officialjwise/property-booking-contracts';
import { In, type EntityManager } from 'typeorm';
import type { AppConfig } from '@/config/app-config';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { featureDisabled } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { AccountDirectory, AccountStatusHooks } from '@/modules/identity/public';
import { OrganizationQueries, OrganizationStatusHooks } from '@/modules/organizations/public';
import {
  ViewingDirectory,
  ViewingTaskHooks,
  type ViewingTaskFacts,
} from '@/modules/viewings/public';
import { OPEN_SESSION_STATUSES, terminationCauseAt } from '../domain/tracking-rules';
import { TrackingBroker } from '../infrastructure/tracking-broker';
import type {
  TrackingConsentEntity,
  TrackingSessionEntity,
} from '../infrastructure/tracking.entities';
import { TrackingTables } from '../infrastructure/tracking-tables';

/** Every route answers `FEATURE_DISABLED` while live tracking is off (TRK-042, `[GATE-DPIA]`). */
export function ensureLiveTrackingEnabled(config: AppConfig): void {
  if (!config.features.liveTracking) {
    throw featureDisabled('FEATURE_LIVE_TRACKING');
  }
}

/**
 * The scope a participant reaches a session with. The row is read by its id
 * and the policy then decides on the people of its viewing, never on
 * membership: an organization administrator who is not a participant is
 * told the session does not exist (TRK-026, TRK-036).
 */
export function participantScope(organizationId?: string): OrganizationScope {
  return organizationId === undefined
    ? OrganizationScope.forSystem('live-tracking')
    : OrganizationScope.forSystem('live-tracking', [organizationId]);
}

/** A session with what decides it: its consent and its viewing as they stand. */
export interface SessionState {
  readonly session: TrackingSessionEntity;
  readonly consent: TrackingConsentEntity | null;
  readonly viewing: ViewingTaskFacts;
}

/** The people of a session's viewing, and the session's own two parties. */
export function participantsOf(state: Pick<SessionState, 'session' | 'viewing'>): string[] {
  return [
    ...new Set(
      [
        state.viewing.seekerUserId,
        state.viewing.assigneeUserId,
        state.viewing.secondAttendeeUserId,
        state.session.sharerUserId,
        state.session.requestedBy,
      ].filter((userId): userId is string => userId !== null),
    ),
  ];
}

export function sessionResource(state: Pick<SessionState, 'session' | 'viewing'>) {
  return {
    type: 'tracking_session' as const,
    organizationId: state.session.organizationId,
    participantUserIds: participantsOf(state),
  };
}

/** The viewing's people as they stand now: the only ones a position may reach (TRK-025). */
export function currentTaskPeopleOf(viewing: ViewingTaskFacts): string[] {
  return [viewing.seekerUserId, viewing.assigneeUserId, viewing.secondAttendeeUserId].filter(
    (userId): userId is string => userId !== null,
  );
}

/**
 * Whether the position may reach this person now: named by the consent
 * (TRK-019) and still one of the viewing's people. Someone taken off the
 * viewing stops seeing the position at once, even though the consent that
 * named them stands for the others.
 */
export function isRecipient(
  state: Pick<SessionState, 'consent' | 'viewing'>,
  userId: string,
): boolean {
  return (
    (state.consent?.recipients.includes(userId) ?? false) &&
    currentTaskPeopleOf(state.viewing).includes(userId)
  );
}

/**
 * Reads a session's state and ends it the moment any of the seven causes
 * applies (TRK-022, INV-C2 to INV-C7). Every path that changes something a
 * session depends on comes through here inside its own transaction, so the
 * session ends in the same commit as the change: consent revoked, viewing
 * cancelled, completed or moved, attendee replaced, an account or the
 * organization suspended. Expiry, which needs no write to happen, is caught
 * by the sweep and by every read.
 */
@Injectable()
export class TrackingSessions implements OnModuleInit {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly viewings: ViewingDirectory,
    private readonly accounts: AccountDirectory,
    private readonly organizations: OrganizationQueries,
    private readonly audit: AuditService,
    private readonly broker: TrackingBroker,
    private readonly viewingHooks: ViewingTaskHooks,
    private readonly organizationHooks: OrganizationStatusHooks,
    private readonly accountHooks: AccountStatusHooks,
  ) {}

  onModuleInit(): void {
    // INV-C3, INV-C4: the viewing changed; whatever it ended, ends now.
    this.viewingHooks.onChange((manager, change) =>
      this.endWhatIsDueForViewing(manager, change.viewingId, change.at),
    );
    // INV-C5: an organization that is no longer active shares nothing.
    this.organizationHooks.onStatusChange(async (manager, change) => {
      if (change.to !== OrganizationStatus.Active) {
        await this.endWhatIsDueForOrganization(manager, change.organizationId, this.clock.now());
      }
    });
    // INV-C5: an account suspended or closed ends every session it is in.
    this.accountHooks.onStatusChange((manager, change) =>
      this.endWhatIsDueForAccount(manager, change.userId, this.clock.now()),
    );
  }

  /** The session and what decides it, or null when there is no such session. */
  async state(
    manager: EntityManager,
    sessionId: string,
    lock = false,
  ): Promise<SessionState | null> {
    const session = await TrackingTables.sessions.findOne(
      manager,
      participantScope(),
      { id: sessionId },
      lock ? { lock: 'pessimistic_write' } : {},
    );
    return session ? this.stateOf(manager, session) : null;
  }

  async stateOf(manager: EntityManager, session: TrackingSessionEntity): Promise<SessionState> {
    const consent = await TrackingTables.consents.findOne(
      manager,
      participantScope(session.organizationId),
      { sessionId: session.id },
    );
    const viewing = await this.viewings.task(manager, session.viewingId);
    return { session, consent, viewing: viewing! };
  }

  /** The cause that ends the session now, or null if it may go on. */
  async causeAt(
    manager: EntityManager,
    state: SessionState,
    now: Date,
  ): Promise<TrackingTerminationCause | null> {
    if (!OPEN_SESSION_STATUSES.includes(state.session.status)) {
      return null;
    }
    const people = [
      state.session.sharerUserId,
      state.session.requestedBy,
      ...(state.consent?.recipients ?? []),
    ];
    const active = await this.accounts.activeAmong(manager, people);
    const standing = await this.organizations.standingOf(manager, state.session.organizationId);
    return terminationCauseAt(
      {
        status: state.session.status,
        expiresAt: state.session.expiresAt,
        sharerUserId: state.session.sharerUserId,
        consent: state.consent,
        viewing: {
          status: state.viewing.status,
          assigneeUserId: state.viewing.assigneeUserId,
          endsAt: state.viewing.endsAt,
        },
        suspendedAccount: people.some((userId) => !active.has(userId)),
        organizationActive: standing?.status === OrganizationStatus.Active,
      },
      now,
    );
  }

  /**
   * Ends the session if a cause applies, and says which. The session row is
   * locked first, so a sample being recorded at the same moment either
   * commits before this or is refused by the database after it.
   */
  async endIfDue(
    manager: EntityManager,
    sessionId: string,
    now: Date,
  ): Promise<TrackingTerminationCause | null> {
    const state = await this.state(manager, sessionId, true);
    if (!state) {
      return null;
    }
    const cause = await this.causeAt(manager, state, now);
    if (cause !== null) {
      await this.terminate(manager, state.session, cause, now, null);
    }
    return cause;
  }

  /**
   * The session as it stands once anything due has been applied: a caller
   * that found it locked ends it first if a cause applies, then decides on
   * what is true now, never on what was true when the session was read.
   */
  async settle(manager: EntityManager, state: SessionState, now: Date): Promise<SessionState> {
    if ((await this.causeAt(manager, state, now)) === null) {
      return state;
    }
    // Decided again under the row lock, so two nodes never both end it.
    await this.endIfDue(manager, state.session.id, now);
    return (await this.state(manager, state.session.id))!;
  }

  /**
   * Ends an open session for good: it never resumes (the schema refuses),
   * no sample is accepted after it, and every node's streams are told.
   */
  async terminate(
    manager: EntityManager,
    session: TrackingSessionEntity,
    cause: TrackingTerminationCause,
    now: Date,
    actorUserId: string | null,
  ): Promise<void> {
    await TrackingTables.sessions.update(
      manager,
      participantScope(session.organizationId),
      { id: session.id, status: In([...OPEN_SESSION_STATUSES]) },
      {
        status: TrackingSessionStatus.Terminated,
        terminatedAt: now,
        terminationCause: cause,
        updatedAt: now,
      },
    );
    // INV-C10: the cause and the ids, never a position.
    await this.audit.record(
      {
        action: AuditAction.TrackingSessionTerminated,
        actorType: actorUserId ? 'user' : 'system',
        actorId: actorUserId,
        organizationId: session.organizationId,
        targetType: 'tracking_session',
        targetId: session.id,
        metadata: { cause, viewingId: session.viewingId },
      },
      manager,
    );
    await this.broker.signal(manager, session.id, 'ended');
  }

  private async endWhatIsDueForViewing(
    manager: EntityManager,
    viewingId: string,
    at: Date,
  ): Promise<void> {
    const open = await TrackingTables.sessions.find(manager, participantScope(), {
      where: { viewingId, status: In([...OPEN_SESSION_STATUSES]) },
    });
    for (const session of open) {
      const cause = await this.endIfDue(manager, session.id, at);
      if (cause === null) {
        // Still live, but who is on the viewing may have changed: every
        // stream re-decides now rather than at its next heartbeat.
        await this.broker.signal(manager, session.id, 'changed');
      }
    }
  }

  private async endWhatIsDueForOrganization(
    manager: EntityManager,
    organizationId: string,
    at: Date,
  ): Promise<void> {
    const open = await TrackingTables.sessions.find(manager, participantScope(organizationId), {
      where: { status: In([...OPEN_SESSION_STATUSES]) },
    });
    for (const session of open) {
      await this.endIfDue(manager, session.id, at);
    }
  }

  private async endWhatIsDueForAccount(
    manager: EntityManager,
    userId: string,
    at: Date,
  ): Promise<void> {
    const scope = participantScope();
    const asParty = await TrackingTables.sessions
      .createQueryBuilder(manager, scope, 'session')
      .andWhere('session.status IN (:...open)', { open: OPEN_SESSION_STATUSES })
      .andWhere('(session.sharerUserId = :userId OR session.requestedBy = :userId)', { userId })
      .getMany();
    const asRecipient = await TrackingTables.consents
      .createQueryBuilder(manager, scope, 'consent')
      .andWhere(':userId = ANY(consent.recipients)', { userId })
      .andWhere('consent.revokedAt IS NULL')
      .getMany();
    const sessionIds = new Set([
      ...asParty.map((session) => session.id),
      ...asRecipient.map((consent) => consent.sessionId),
    ]);
    for (const sessionId of sessionIds) {
      await this.endIfDue(manager, sessionId, at);
    }
  }
}
