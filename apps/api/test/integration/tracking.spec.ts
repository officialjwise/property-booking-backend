import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  LiveLocationUnavailableReason,
  PlatformRole,
  SampleDiscardReason,
  SampleOutcome,
  TrackingCaptureMechanism,
  TrackingPurpose,
  TrackingSessionStatus,
  TrackingTerminationCause,
  ViewingCancellationReason,
  ViewingOutcome,
  asIsoDateTime,
  asUuid,
  type TrackingStreamEvent,
} from '@officialjwise/property-booking-contracts';
import { JobRuns } from '../../src/common/jobs/job-runs';
import type { AppConfig } from '../../src/config/app-config';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { SuspendAccountUseCase } from '../../src/modules/identity/application/administration/suspend-account.use-case';
import { CloseAccountUseCase } from '../../src/modules/identity/application/closure/close-account.use-case';
import { RemoveMembershipUseCase } from '../../src/modules/organizations/application/memberships/membership.use-cases';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { PlatformSettings } from '../../src/modules/settings/application/platform-settings';
import {
  TrackingExpirySweepJob,
  TrackingSamplePurgeJob,
} from '../../src/modules/tracking/application/tracking-jobs';
import { TrackingStreams } from '../../src/modules/tracking/application/tracking-stream';
import { TrackingSessions } from '../../src/modules/tracking/application/tracking-support';
import {
  DeclineTrackingConsentUseCase,
  GetTrackingSessionUseCase,
  GrantTrackingConsentUseCase,
  ListViewingTrackingSessionsUseCase,
  OpenTrackingSessionUseCase,
  RevokeTrackingConsentUseCase,
  SubmitLocationSampleUseCase,
} from '../../src/modules/tracking/application/tracking.use-cases';
import { TrackingSamples } from '../../src/modules/tracking/infrastructure/tracking-store';
import {
  AssignViewingUseCase,
  CancelViewingUseCase,
  CompleteViewingUseCase,
  ProposeViewingTimeUseCase,
} from '../../src/modules/viewings/application/viewing.use-cases';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person, staffPerson } from '../support/organization-flows';
import {
  COORDINATE_TRACES,
  confirmedViewing,
  eventually,
  follow,
  liveSession,
  localIn,
  reading,
  viewingWorld,
  type ConfirmedViewing,
  type Followed,
  type ViewingWorld,
} from '../support/viewing-flows';

const START = '2026-12-01T09:00:00.000Z';

/**
 * Consented live tracking, INV-C1 to INV-C10, through the use-cases against
 * the real schema and the real Postgres broker. Every termination cause has
 * its own test, and each proves that nothing reaches anyone afterwards by any
 * channel: the API, the table itself, a read, a stream that was open, and a
 * reconnect.
 */
describe('live tracking (TRK-016 to TRK-042, INV-C1 to INV-C10)', () => {
  let harness: ApplicationHarness;
  let world: ViewingWorld;
  let viewing: ConfirmedViewing;
  /** When the viewing ends: an hour after it starts, about an hour from now. */
  let viewingEnds: number;
  const followed: Followed[] = [];

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error as { code: string; message: string };
    }
    throw new Error('Expected the call to be refused');
  };
  const watch = async (subject: UserSubject, sessionId: string): Promise<Followed> => {
    const stream = follow(await use(TrackingStreams).open(subject, sessionId));
    followed.push(stream);
    return stream;
  };
  const sessionRow = async (sessionId: string) => {
    const [row] = await query<
      Array<{
        status: string;
        termination_cause: string | null;
        expires_at: Date | null;
        samples_purged_at: Date | null;
        samples_purged_count: number | null;
      }>
    >(
      `SELECT status, termination_cause, expires_at, samples_purged_at, samples_purged_count
         FROM tracking_sessions WHERE id = $1`,
      [sessionId],
    );
    return row!;
  };
  const sampleCount = async (sessionId: string) => {
    const [row] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM tracking_samples WHERE session_id = $1`,
      [sessionId],
    );
    return row!.n;
  };
  const submit = (sessionId: string, sequence: number) =>
    use(SubmitLocationSampleUseCase).execute(viewing.agent, sessionId, reading(harness, sequence));
  const positionsIn = (stream: Followed) =>
    stream.events.filter((event) => event.type === 'position').length;

  /**
   * INV-C: once the session has ended by `cause`, nothing reaches anyone by
   * any channel.
   */
  async function expectNothingAfter(
    sessionId: string,
    cause: TrackingTerminationCause,
    open: Followed,
    sharer: UserSubject,
    reader: UserSubject,
    nextSequence: number,
  ): Promise<void> {
    expect(await sessionRow(sessionId)).toMatchObject({
      status: TrackingSessionStatus.Terminated,
      termination_cause: cause,
    });
    // The stream open at the time is told how it ended, and closes.
    await eventually(() => open.completed(), 5_000, 'the open stream to close');
    const terminated: TrackingStreamEvent = { type: 'terminated', cause };
    expect(open.events.at(-1)).toEqual(terminated);
    const positionsBefore = positionsIn(open);

    // A late reading through the API is refused,
    expect(
      (
        await failure(
          use(SubmitLocationSampleUseCase).execute(
            sharer,
            sessionId,
            reading(harness, nextSequence),
          ),
        )
      ).code,
    ).toBe(ErrorCode.TRACKING_SESSION_TERMINATED);
    // and so is one written straight to the table, as a delayed or replayed one would be.
    await expect(
      query(
        `INSERT INTO tracking_samples
           (id, session_id, sequence, latitude, longitude, accuracy_metres, recorded_at, received_at)
         VALUES ($1, $2, $3, 5.5, -0.2, 10, $4, $4)`,
        [randomUUID(), sessionId, nextSequence + 1, harness.clock.now()],
      ),
    ).rejects.toThrow(/not live; the sample is refused/);
    expect(await sampleCount(sessionId)).toBeLessThan(nextSequence);

    // A read shows no position.
    const read = await use(GetTrackingSessionUseCase).execute(reader, sessionId);
    expect(read.liveLocation).toEqual({
      available: false,
      reason: LiveLocationUnavailableReason.Ended,
      position: null,
    });
    // A reconnect is told at once, and closes.
    const again = await watch(reader, sessionId);
    await eventually(() => again.completed(), 5_000, 'the reconnect to close');
    expect(again.events).toEqual([terminated]);
    // Nothing more reached the stream that was open.
    expect(positionsIn(open)).toBe(positionsBefore);

    // The ending is audited once, by cause, with no position.
    const audits = await query<Array<{ metadata: Record<string, unknown> }>>(
      `SELECT metadata FROM audit_events WHERE action = 'tracking.session_terminated' AND target_id = $1`,
      [sessionId],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toEqual({ cause, viewingId: viewing.viewingId });
  }

  /** A live session the seeker watches, with one position already delivered. */
  async function watchedSession(recipients?: string[]) {
    const sessionId = await liveSession(harness, viewing, recipients ?? [world.seeker.userId]);
    expect(await submit(sessionId, 1)).toEqual({ outcome: SampleOutcome.Recorded, reason: null });
    const open = await watch(viewing.seeker, sessionId);
    await eventually(() => positionsIn(open) === 1, 5_000, 'the first position');
    return { sessionId, open };
  }

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await viewingWorld(harness);
    viewing = await confirmedViewing(harness, world, {
      secondAttendeeUserId: world.assistant.userId,
    });
    const [row] = await query<Array<{ ends_at: Date }>>(
      `SELECT ends_at FROM viewings WHERE id = $1`,
      [viewing.viewingId],
    );
    viewingEnds = row!.ends_at.getTime();
  });

  afterEach(() => {
    for (const stream of followed.splice(0)) {
      stream.stop();
    }
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('opening and consent', () => {
    it('opens only for a live viewing, by someone on it, once; nothing is shared yet (TRK-016, TRK-017)', async () => {
      const opened = await use(OpenTrackingSessionUseCase).execute(
        viewing.seeker,
        viewing.viewingId,
      );
      expect(opened.state.session).toMatchObject({
        status: TrackingSessionStatus.Requested,
        sharerUserId: world.agent.userId,
        requestedBy: world.seeker.userId,
      });
      // Unanswered, it would end with the viewing.
      expect(opened.state.session.expiresAt?.getTime()).toBe(
        viewingEnds + harness.config.tracking.graceMinutes * 60_000,
      );
      expect(opened.state.consent).toBeNull();
      expect(opened.liveLocation).toMatchObject({
        available: false,
        reason: LiveLocationUnavailableReason.NotShared,
      });
      expect(
        (await failure(use(OpenTrackingSessionUseCase).execute(viewing.agent, viewing.viewingId)))
          .code,
      ).toBe(ErrorCode.CONFLICT);

      // A confirmed viewing two days away is not live yet.
      const later = await confirmedViewing(harness, world, {
        listingId: world.saleListingId,
        startsInMinutes: 2 * 24 * 60,
      });
      expect(
        (await failure(use(OpenTrackingSessionUseCase).execute(later.seeker, later.viewingId)))
          .code,
      ).toBe(ErrorCode.TRACKING_TASK_NOT_LIVE);
    });

    it('takes consent only from the attendee, affirmatively, naming people on the viewing (TRK-018, TRK-019)', async () => {
      const { state } = await use(OpenTrackingSessionUseCase).execute(
        viewing.seeker,
        viewing.viewingId,
      );
      const sessionId = state.session.id;
      const consent = {
        affirmed: true as const,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [asUuid(world.seeker.userId)],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        durationMinutes: 180,
      };
      expect(
        (
          await failure(
            use(GrantTrackingConsentUseCase).execute(viewing.seeker, sessionId, consent),
          )
        ).code,
      ).toBe(ErrorCode.TRACKING_NOT_PARTICIPANT);
      expect((await failure(submit(sessionId, 1))).code).toBe(ErrorCode.TRACKING_CONSENT_REQUIRED);
      for (const recipients of [[asUuid(world.colleague.userId)], [asUuid(world.agent.userId)]]) {
        expect(
          (
            await failure(
              use(GrantTrackingConsentUseCase).execute(viewing.agent, sessionId, {
                ...consent,
                recipients,
              }),
            )
          ).code,
        ).toBe(ErrorCode.VALIDATION_FAILED);
      }

      const granted = await use(GrantTrackingConsentUseCase).execute(
        viewing.agent,
        sessionId,
        consent,
      );
      // The shortest of what was asked, the maximum, and the viewing's end plus grace.
      const expiry = viewingEnds + harness.config.tracking.graceMinutes * 60_000;
      expect(granted.state.session.status).toBe(TrackingSessionStatus.Consented);
      expect(granted.state.session.expiresAt?.getTime()).toBe(expiry);
      expect(granted.state.consent).toMatchObject({
        grantedBy: world.agent.userId,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [world.seeker.userId],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        affirmed: true,
        revokedAt: null,
      });
      expect(granted.state.consent?.grantedAt.getTime()).toBe(harness.clock.nowMs());
      expect(granted.state.consent?.expiresAt.getTime()).toBe(expiry);
      expect(
        (await failure(use(GrantTrackingConsentUseCase).execute(viewing.agent, sessionId, consent)))
          .code,
      ).toBe(ErrorCode.CONFLICT);
      const [audit] = await query<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_events WHERE action = 'tracking.consent_granted' AND target_id = $1`,
        [sessionId],
      );
      expect(audit?.metadata).toMatchObject({ recipients: [world.seeker.userId] });
      // The database keeps the consent as given: it is never amended.
      await expect(
        query(`UPDATE tracking_consents SET recipients = ARRAY[$1::uuid] WHERE session_id = $2`, [
          world.colleague.userId,
          sessionId,
        ]),
      ).rejects.toThrow(/never amended/);
    });

    it('a declined request ends without anything shared, and consent never carries to the next (TRK-018)', async () => {
      const first = await use(OpenTrackingSessionUseCase).execute(
        viewing.seeker,
        viewing.viewingId,
      );
      const declined = await use(DeclineTrackingConsentUseCase).execute(
        viewing.agent,
        first.state.session.id,
      );
      expect(declined.state.session.status).toBe(TrackingSessionStatus.Declined);
      expect((await failure(submit(first.state.session.id, 1))).code).toBe(
        ErrorCode.TRACKING_SESSION_TERMINATED,
      );
      const reconnect = await watch(viewing.seeker, first.state.session.id);
      await eventually(() => reconnect.completed());
      expect(reconnect.events).toEqual([{ type: 'terminated', cause: null }]);

      // Asked again a moment later: the fixed clock would otherwise give both
      // the same creation time, and newest first would fall to the id.
      harness.clock.advanceMs(1_000);
      const second = await use(OpenTrackingSessionUseCase).execute(
        viewing.seeker,
        viewing.viewingId,
      );
      expect(second.state.consent).toBeNull();
      expect(second.state.session.status).toBe(TrackingSessionStatus.Requested);
      const page = await use(ListViewingTrackingSessionsUseCase).execute(
        viewing.seeker,
        viewing.viewingId,
        {},
      );
      expect(page.items.map((item) => item.state.session.status)).toEqual([
        TrackingSessionStatus.Requested,
        TrackingSessionStatus.Declined,
      ]);
    });
  });

  describe('positions', () => {
    it('reaches only the people named, with its age, an arrival range, and a record of who saw it, and only the newest (TRK-019, TRK-027, TRK-031, TRK-033, TRK-040)', async () => {
      const sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
      expect(await submit(sessionId, 1)).toEqual({ outcome: SampleOutcome.Recorded, reason: null });
      expect((await sessionRow(sessionId)).status).toBe(TrackingSessionStatus.Active);

      const seen = await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId);
      expect(seen.liveLocation).toMatchObject({
        available: true,
        position: { ageSeconds: 0, stale: false, accuracyMetres: 20 },
      });
      if (!seen.liveLocation.available) {
        throw new Error('expected a position');
      }
      const eta = seen.liveLocation.eta!;
      expect(eta.latestMinutes).toBeGreaterThan(eta.earliestMinutes);
      expect(eta.statement).toMatch(/not a promise/);

      // On the viewing but not named: told why there is nothing.
      const assistant = await world.assistant.subject();
      expect(
        (await use(GetTrackingSessionUseCase).execute(assistant, sessionId)).liveLocation,
      ).toEqual({
        available: false,
        reason: LiveLocationUnavailableReason.NotRecipient,
        position: null,
      });
      const log = await query<Array<{ accessor_user_id: string; access_kind: string }>>(
        `SELECT accessor_user_id, access_kind FROM tracking_access_log WHERE session_id = $1`,
        [sessionId],
      );
      expect(log).toEqual([{ accessor_user_id: world.seeker.userId, access_kind: 'session_read' }]);

      // Past the threshold the position is marked stale and no estimate is made from it.
      harness.clock.advanceMs((harness.config.tracking.staleAfterSeconds + 1) * 1000);
      const stale = await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId);
      expect(stale.liveLocation).toMatchObject({
        available: false,
        reason: LiveLocationUnavailableReason.Stale,
        position: { stale: true },
      });

      // A new reading replaces the last in every view: one position, never a trail (TRK-027).
      await use(SubmitLocationSampleUseCase).execute(
        viewing.agent,
        sessionId,
        reading(harness, 2, { latitude: 5.5822 }),
      );
      const newest = await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId);
      expect(newest.liveLocation).toMatchObject({
        available: true,
        position: { latitude: 5.5822, ageSeconds: 0, stale: false },
      });
      expect(Object.keys(newest.liveLocation).sort()).toEqual(['available', 'eta', 'position']);
    });

    it('INV-C8: refuses an inaccurate reading, and discards a replayed, out-of-order or stale one (TRK-032)', async () => {
      const sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
      const send = (sequence: number, overrides: Parameters<typeof reading>[2]) =>
        use(SubmitLocationSampleUseCase).execute(
          viewing.agent,
          sessionId,
          reading(harness, sequence, overrides),
        );
      expect(
        (
          await failure(
            send(1, { accuracyMetres: harness.config.tracking.minimumAccuracyMetres + 1 }),
          )
        ).code,
      ).toBe(ErrorCode.VALIDATION_FAILED);
      expect(
        (
          await failure(
            send(1, { recordedAt: asIsoDateTime(new Date(harness.clock.nowMs() + 300_000)) }),
          )
        ).code,
      ).toBe(ErrorCode.VALIDATION_FAILED);

      harness.clock.advanceMs(10_000);
      expect(await send(5, {})).toEqual({ outcome: SampleOutcome.Recorded, reason: null });
      expect(await send(5, {})).toEqual({
        outcome: SampleOutcome.Discarded,
        reason: SampleDiscardReason.Replayed,
      });
      expect(
        await send(6, { recordedAt: asIsoDateTime(new Date(harness.clock.nowMs() - 5_000)) }),
      ).toEqual({
        outcome: SampleOutcome.Discarded,
        reason: SampleDiscardReason.OutOfOrder,
      });
      harness.clock.advanceMs((harness.config.tracking.staleAfterSeconds + 30) * 1000);
      expect(
        await send(7, {
          recordedAt: asIsoDateTime(
            new Date(
              harness.clock.nowMs() - (harness.config.tracking.staleAfterSeconds + 1) * 1000,
            ),
          ),
        }),
      ).toEqual({ outcome: SampleOutcome.Discarded, reason: SampleDiscardReason.TooOld });
      expect(await sampleCount(sessionId)).toBe(1);
      // The database refuses a sequence used once, whatever the application does.
      await expect(
        query(
          `INSERT INTO tracking_samples
             (id, session_id, sequence, latitude, longitude, accuracy_metres, recorded_at, received_at)
           VALUES ($1, $2, 5, 5.5, -0.2, 10, $3, $3)`,
          [randomUUID(), sessionId, harness.clock.now()],
        ),
      ).rejects.toThrow(/tracking_samples_sequence_once|duplicate key/);
    });
  });

  describe('every way a session ends, and nothing afterwards (TRK-022)', () => {
    it('INV-C1: revoking consent stops sharing dead, in the same commit', async () => {
      const { sessionId, open } = await watchedSession();
      expect(
        (await failure(use(RevokeTrackingConsentUseCase).execute(viewing.seeker, sessionId))).code,
      ).toBe(ErrorCode.TRACKING_NOT_PARTICIPANT);
      await use(RevokeTrackingConsentUseCase).execute(viewing.agent, sessionId);
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.ConsentRevoked,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
      const [consent] = await query<Array<{ revoked_by: string; revoked_at: Date }>>(
        `SELECT revoked_by, revoked_at FROM tracking_consents WHERE session_id = $1`,
        [sessionId],
      );
      expect(consent).toMatchObject({ revoked_by: world.agent.userId });
      await expect(
        query(`UPDATE tracking_consents SET revoked_at = NULL WHERE session_id = $1`, [sessionId]),
      ).rejects.toThrow(/stays revoked/);
      await expect(
        query(
          `UPDATE tracking_sessions SET status = 'active', terminated_at = NULL, termination_cause = NULL WHERE id = $1`,
          [sessionId],
        ),
      ).rejects.toThrow(/never resumes/);
    });

    it('INV-C2: a session ends at its expiry with no client action (TRK-020)', async () => {
      const { sessionId, open } = await watchedSession();
      const { expires_at } = await sessionRow(sessionId);
      harness.clock.set(new Date(expires_at!.getTime() + 1_000).toISOString());
      await use(TrackingExpirySweepJob).run();
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.Expired,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C3: completing the viewing ends the session', async () => {
      const { sessionId, open } = await watchedSession();
      harness.clock.set('2026-12-01T10:30:00.000Z');
      await use(CompleteViewingUseCase).execute(
        viewing.agent,
        viewing.viewingId,
        ViewingOutcome.Completed,
      );
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.TaskCompleted,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C3: cancelling the viewing ends the session', async () => {
      const { sessionId, open } = await watchedSession();
      await use(CancelViewingUseCase).execute(viewing.seeker, viewing.viewingId, {
        reason: ViewingCancellationReason.SeekerUnavailable,
        note: null,
      });
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.TaskCancelled,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C3: moving the viewing to a new time ends the session for the old one', async () => {
      const { sessionId, open } = await watchedSession();
      await use(ProposeViewingTimeUseCase).execute(viewing.seeker, viewing.viewingId, {
        localStart: localIn(harness, 24 * 60),
      });
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.TaskCancelled,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C4: reassigning the viewing ends the session, and the new attendee starts from nothing', async () => {
      const { sessionId, open } = await watchedSession();
      await use(AssignViewingUseCase).execute(viewing.agent, viewing.viewingId, {
        assigneeUserId: world.colleague.userId,
        secondAttendeeUserId: world.assistant.userId,
      });
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.Reassigned,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
      const next = await use(OpenTrackingSessionUseCase).execute(viewing.seeker, viewing.viewingId);
      expect(next.state.session).toMatchObject({
        sharerUserId: world.colleague.userId,
        status: TrackingSessionStatus.Requested,
      });
      expect(next.state.consent).toBeNull();

      // The new attendee consents and shares; the previous one, off the
      // viewing now, is shown nothing of it by any route.
      const colleague = await world.colleague.subject();
      const nextId = next.state.session.id;
      await use(GrantTrackingConsentUseCase).execute(colleague, nextId, {
        affirmed: true,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [asUuid(world.seeker.userId)],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        durationMinutes: 60,
      });
      await use(SubmitLocationSampleUseCase).execute(colleague, nextId, reading(harness, 1));
      expect(
        (await use(GetTrackingSessionUseCase).execute(viewing.seeker, nextId)).liveLocation
          .available,
      ).toBe(true);
      const previous = viewing.agent;
      // One at a time: each is asked only once the last has answered, so no
      // refusal is left waiting unobserved while another is awaited.
      for (const attempt of [
        () => use(GetTrackingSessionUseCase).execute(previous, nextId),
        () => use(TrackingStreams).open(previous, nextId),
        () => use(ListViewingTrackingSessionsUseCase).execute(previous, viewing.viewingId, {}),
      ]) {
        expect((await failure(attempt())).code).toBe(ErrorCode.NOT_FOUND);
      }
    });

    it('INV-C5: suspending the attendee’s account ends the session', async () => {
      const { sessionId, open } = await watchedSession();
      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);
      await use(SuspendAccountUseCase).execute(
        await support.subject(),
        world.agent.userId,
        'Reported during a viewing.',
        ORIGIN,
      );
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.AccountSuspended,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C5: suspending the organization ends the session', async () => {
      const { sessionId, open } = await watchedSession();
      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Licence under review.',
      );
      await expectNothingAfter(
        sessionId,
        TrackingTerminationCause.OrganizationSuspended,
        open,
        viewing.agent,
        viewing.seeker,
        2,
      );
    });

    it('INV-C5: a recipient closing their account ends the session in the same commit', async () => {
      const { sessionId, open } = await watchedSession();
      await use(CloseAccountUseCase).execute(await world.seeker.subject(), ORIGIN);
      expect(await sessionRow(sessionId)).toMatchObject({
        status: TrackingSessionStatus.Terminated,
        termination_cause: TrackingTerminationCause.AccountSuspended,
      });
      await eventually(() => open.completed(), 5_000, 'the closed account’s stream to close');
      expect(positionsIn(open)).toBe(1);
      expect((await failure(submit(sessionId, 2))).code).toBe(
        ErrorCode.TRACKING_SESSION_TERMINATED,
      );
    });
  });

  describe('leaving the organization (ORG-012)', () => {
    it('INV-C4, INV-C7: from the commit that removes a member, before its event arrives, they are shown nothing and share nothing', async () => {
      const membershipOf = async (userId: string) => {
        const [row] = await query<Array<{ id: string }>>(
          `SELECT id FROM organization_memberships WHERE user_id = $1 AND organization_id = $2`,
          [userId, world.agency],
        );
        return row!.id;
      };
      const administrator = await world.agent.subject();
      const { sessionId, open } = await watchedSession([
        world.seeker.userId,
        world.assistant.userId,
      ]);
      const assistant = await world.assistant.subject();
      const seconded = await watch(assistant, sessionId);
      await eventually(
        () => positionsIn(seconded) === 1,
        5_000,
        'the position for the second attendee',
      );

      // The second attendee leaves. The outbox is not delivered yet, so the
      // viewing still names them; the next position reaches the seeker only.
      await use(RemoveMembershipUseCase).execute(
        administrator,
        world.agency,
        await membershipOf(world.assistant.userId),
      );
      harness.clock.advanceMs(1_000);
      expect(await submit(sessionId, 2)).toEqual({ outcome: SampleOutcome.Recorded, reason: null });
      await eventually(() => positionsIn(open) === 2, 5_000, 'the second position, for the seeker');
      await eventually(
        () => seconded.completed(),
        5_000,
        'the stream of the member who left to close',
      );
      expect(seconded.events.at(-1)).toEqual({ type: 'unavailable', reason: 'not_recipient' });
      expect(positionsIn(seconded)).toBe(1);
      expect(
        (await failure(use(GetTrackingSessionUseCase).execute(assistant, sessionId))).code,
      ).toBe(ErrorCode.NOT_FOUND);
      // The removal's event then takes them off the viewing itself; the session goes on.
      await harness.deliverOutbox();
      expect(
        (await failure(use(GetTrackingSessionUseCase).execute(assistant, sessionId))).code,
      ).toBe(ErrorCode.NOT_FOUND);
      expect((await sessionRow(sessionId)).status).toBe(TrackingSessionStatus.Active);
      expect(open.completed()).toBe(false);

      // The colleague takes the viewing, shares, and then leaves too. Before
      // the event arrives, what they send is refused, and the next decision
      // ends the session: they are no longer the viewing's attendee.
      await use(AssignViewingUseCase).execute(administrator, viewing.viewingId, {
        assigneeUserId: world.colleague.userId,
        secondAttendeeUserId: null,
      });
      const colleague = await world.colleague.subject();
      const next = await use(OpenTrackingSessionUseCase).execute(viewing.seeker, viewing.viewingId);
      await use(GrantTrackingConsentUseCase).execute(colleague, next.state.session.id, {
        affirmed: true,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [asUuid(world.seeker.userId)],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        durationMinutes: 60,
      });
      await use(SubmitLocationSampleUseCase).execute(
        colleague,
        next.state.session.id,
        reading(harness, 1),
      );
      const following = await watch(viewing.seeker, next.state.session.id);
      await eventually(() => positionsIn(following) === 1, 5_000, 'the colleague’s position');
      await use(RemoveMembershipUseCase).execute(
        administrator,
        world.agency,
        await membershipOf(world.colleague.userId),
      );
      harness.clock.advanceMs(1_000);
      expect(
        (
          await failure(
            use(SubmitLocationSampleUseCase).execute(
              colleague,
              next.state.session.id,
              reading(harness, 2),
            ),
          )
        ).code,
      ).toBe(ErrorCode.TRACKING_SESSION_TERMINATED);
      expect(positionsIn(following)).toBe(1);
      // The seeker's next read is a committed decision, and records the end.
      expect(
        (await use(GetTrackingSessionUseCase).execute(viewing.seeker, next.state.session.id))
          .liveLocation,
      ).toEqual({ available: false, reason: LiveLocationUnavailableReason.Ended, position: null });
      // The removal's event then calls the agreed viewing off. The session
      // stays ended as it was, recorded once.
      await harness.deliverOutbox();
      const [called] = await query<Array<{ status: string; cancellation_reason: string }>>(
        `SELECT status, cancellation_reason FROM viewings WHERE id = $1`,
        [viewing.viewingId],
      );
      expect(called).toEqual({ status: 'cancelled', cancellation_reason: 'agent_unavailable' });
      await expectNothingAfter(
        next.state.session.id,
        TrackingTerminationCause.Reassigned,
        following,
        colleague,
        viewing.seeker,
        3,
      );
    });
  });

  describe('who can reach a session', () => {
    it('INV-C6: nobody off the viewing can open, read, follow, consent to or feed a session, even holding its id (TRK-026)', async () => {
      const sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
      await submit(sessionId, 1);
      const consent = {
        affirmed: true as const,
        purpose: TrackingPurpose.ViewingJourney,
        recipients: [asUuid(world.seeker.userId)],
        captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
        durationMinutes: 60,
      };
      const outsiders = [
        await (await person(harness, 'stranger@public.test')).subject(),
        // The agency's own colleague and its administrator's staff equivalent: not on the viewing.
        await world.colleague.subject(),
        await world.moderator.subject(),
      ];
      for (const outsider of outsiders) {
        const attempts: Array<() => Promise<unknown>> = [
          () => use(OpenTrackingSessionUseCase).execute(outsider, viewing.viewingId),
          () => use(ListViewingTrackingSessionsUseCase).execute(outsider, viewing.viewingId, {}),
          () => use(GetTrackingSessionUseCase).execute(outsider, sessionId),
          () => use(TrackingStreams).open(outsider, sessionId),
          () => use(GrantTrackingConsentUseCase).execute(outsider, sessionId, consent),
          () => use(DeclineTrackingConsentUseCase).execute(outsider, sessionId),
          () => use(RevokeTrackingConsentUseCase).execute(outsider, sessionId),
          () => use(SubmitLocationSampleUseCase).execute(outsider, sessionId, reading(harness, 9)),
        ];
        for (const attempt of attempts) {
          expect((await failure(attempt())).code).toBe(ErrorCode.NOT_FOUND);
        }
      }
      // Guessing: a session that exists and one that does not get the same answer.
      const real = await failure(use(GetTrackingSessionUseCase).execute(outsiders[0]!, sessionId));
      const guessed = await failure(
        use(GetTrackingSessionUseCase).execute(outsiders[0]!, randomUUID()),
      );
      expect(guessed).toMatchObject({ code: real.code, message: real.message });
      const [seen] = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM tracking_access_log WHERE accessor_user_id <> $1`,
        [world.seeker.userId],
      );
      expect(seen!.n).toBe(0);
      expect(await sampleCount(sessionId)).toBe(1);
    });

    it('INV-C7: an open stream and a reconnect are decided on the state as it now stands (TRK-025)', async () => {
      const sessionId = await liveSession(harness, viewing, [
        world.seeker.userId,
        world.assistant.userId,
      ]);
      await submit(sessionId, 1);
      const assistant = await world.assistant.subject();
      const open = await watch(assistant, sessionId);
      await eventually(() => positionsIn(open) === 1, 5_000, 'the assistant’s first position');

      // The assistant is taken off the viewing. The session goes on for the others.
      await use(AssignViewingUseCase).execute(viewing.agent, viewing.viewingId, {
        assigneeUserId: world.agent.userId,
        secondAttendeeUserId: null,
      });
      expect((await sessionRow(sessionId)).status).toBe(TrackingSessionStatus.Active);
      await eventually(() => open.completed(), 5_000, 'the assistant’s stream to close');
      harness.clock.advanceMs(5_000);
      await submit(sessionId, 2);

      expect(positionsIn(open)).toBe(1);
      expect(open.events.at(-1)).toEqual({
        type: 'unavailable',
        reason: LiveLocationUnavailableReason.NotRecipient,
      });
      expect((await failure(use(TrackingStreams).open(assistant, sessionId))).code).toBe(
        ErrorCode.NOT_FOUND,
      );
      expect(
        (await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId)).liveLocation
          .available,
      ).toBe(true);
    });
  });

  describe('what is kept', () => {
    it('INV-C9: raw positions are deleted after the retention period, and the deletion is counted (TRK-037 to TRK-040)', async () => {
      const sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
      for (const sequence of [1, 2, 3]) {
        harness.clock.advanceMs(5_000);
        await submit(sessionId, sequence);
      }
      await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId);
      await use(RevokeTrackingConsentUseCase).execute(viewing.agent, sessionId);
      const retentionMs = harness.config.domain.trackingRawRetentionHours * 3_600_000;
      const purge = use(TrackingSamplePurgeJob);

      harness.clock.advanceMs(retentionMs - 60_000);
      await purge.run();
      expect(await sampleCount(sessionId)).toBe(3);
      expect((await sessionRow(sessionId)).samples_purged_at).toBeNull();

      harness.clock.advanceMs(120_000);
      const run = await purge.run();
      expect(run).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 3 });
      expect(await sampleCount(sessionId)).toBe(0);
      expect(await sessionRow(sessionId)).toMatchObject({ samples_purged_count: 3 });
      const [audit] = await query<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_events WHERE action = 'tracking.samples_purged' AND target_id = $1`,
        [sessionId],
      );
      expect(audit?.metadata).toEqual({ samplesDeleted: 3, viewingId: viewing.viewingId });
      // The record of who saw a position outlives the positions.
      const [log] = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM tracking_access_log WHERE session_id = $1`,
        [sessionId],
      );
      expect(log!.n).toBe(1);
      await expect(
        query(`UPDATE tracking_sessions SET samples_purged_count = 0 WHERE id = $1`, [sessionId]),
      ).rejects.toThrow(/recorded once/);
    });

    it('INV-C2, INV-C9: switching live tracking off stops new positions, never the expiry or the purge of those held', async () => {
      const revoked = await liveSession(harness, viewing, [world.seeker.userId]);
      await submit(revoked, 1);
      await use(RevokeTrackingConsentUseCase).execute(viewing.agent, revoked);
      // A second session on the viewing, still live when the feature goes off.
      const live = await liveSession(harness, viewing, [world.seeker.userId], 20);
      await submit(live, 1);

      // A worker node, deployed with the feature switched off.
      const off: AppConfig = {
        ...harness.config,
        role: 'worker',
        features: { ...harness.config.features, liveTracking: false },
      };
      const sweep = new TrackingExpirySweepJob(
        harness.dataSource,
        harness.clock,
        off,
        use(JobRuns),
        use(TrackingSessions),
      );
      const purge = new TrackingSamplePurgeJob(
        harness.dataSource,
        harness.clock,
        off,
        use(JobRuns),
        use(TrackingSamples),
        use(AuditService),
        use(PlatformSettings),
      );

      harness.clock.advanceMs(21 * 60_000);
      // Through the scheduled entry point, not `run()`: the guard is what is under test.
      await sweep.tick();
      expect(await sessionRow(live)).toMatchObject({
        status: TrackingSessionStatus.Terminated,
        termination_cause: TrackingTerminationCause.Expired,
      });

      harness.clock.advanceMs(harness.config.domain.trackingRawRetentionHours * 3_600_000);
      await purge.tick();
      expect(await sampleCount(revoked)).toBe(0);
      expect(await sampleCount(live)).toBe(0);
      expect(await sessionRow(revoked)).toMatchObject({ samples_purged_count: 1 });
      expect(await sessionRow(live)).toMatchObject({ samples_purged_count: 1 });
      const runs = await query<Array<{ job: string; affected: number }>>(
        `SELECT job, affected FROM job_runs WHERE job IN ('tracking-expiry-sweep', 'tracking-sample-purge') ORDER BY started_at`,
      );
      expect(runs).toEqual([
        { job: 'tracking-expiry-sweep', affected: 1 },
        { job: 'tracking-sample-purge', affected: 2 },
      ]);
    });

    it('INV-C10: once purged, a position is nowhere: no table, audit record, event, notice or job record holds one', async () => {
      const { sessionId, open } = await watchedSession();
      harness.clock.advanceMs(5_000);
      await submit(sessionId, 2);
      await eventually(() => positionsIn(open) === 2, 5_000, 'the second position');
      await use(GetTrackingSessionUseCase).execute(viewing.seeker, sessionId);
      await use(RevokeTrackingConsentUseCase).execute(viewing.agent, sessionId);
      await harness.deliverOutbox();
      harness.clock.advanceMs(harness.config.domain.trackingRawRetentionHours * 3_600_000 + 60_000);
      await use(TrackingSamplePurgeJob).run();

      const tables = await query<Array<{ table_name: string }>>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      expect(tables.length).toBeGreaterThan(40);
      for (const { table_name: table } of tables) {
        const rows = await query<unknown[]>(`SELECT * FROM "${table}"`);
        const text = JSON.stringify(rows);
        for (const trace of COORDINATE_TRACES) {
          expect(text.includes(trace), `${table} holds a position`).toBe(false);
        }
      }
    });
  });
});
