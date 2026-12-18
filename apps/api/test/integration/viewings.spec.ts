import { randomUUID } from 'node:crypto';
import {
  AddressReleaseGround,
  ErrorCode,
  TravelStatus,
  ViewingCancellationReason,
  ViewingOutcome,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import { AppError } from '../../src/common/errors/app-error';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { AssignLeadUseCase } from '../../src/modules/leads/application/lead.use-cases';
import { ReleasePreciseAddressUseCase } from '../../src/modules/listings/application/public-listings';
import { RemoveMembershipUseCase } from '../../src/modules/organizations/application/memberships/membership.use-cases';
import { RecordTravelStatusUseCase } from '../../src/modules/viewings/application/travel.use-cases';
import { UpdateViewingSettingsUseCase } from '../../src/modules/viewings/application/viewing-settings.use-cases';
import {
  AssignViewingUseCase,
  CALENDAR_ATTEMPTS,
  CancelViewingUseCase,
  CompleteViewingUseCase,
  ConfirmViewingUseCase,
  CreateViewingUseCase,
  GetViewingUseCase,
  ProposeViewingTimeUseCase,
  RequestViewingUseCase,
} from '../../src/modules/viewings/application/viewing.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, leadOf } from '../support/lead-flows';
import { person } from '../support/organization-flows';
import {
  confirmedViewing,
  localIn,
  viewingWorld,
  type ViewingWorld,
} from '../support/viewing-flows';

const START = '2026-12-01T09:00:00.000Z';

/**
 * Viewings (TRK-001 to TRK-015) through the use-cases against the real
 * schema: who sets and confirms a time, the attendees' calendars held by an
 * exclusion constraint under concurrent requests, manual travel status, and
 * what a viewing never is: a booking.
 */
describe('viewings (TRK-001 to TRK-015)', () => {
  let harness: ApplicationHarness;
  let world: ViewingWorld;
  let seeker: UserSubject;
  let agent: UserSubject;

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
  const request = (who: UserSubject, minutes = 24 * 60, listingId = world.rentListingId) =>
    use(RequestViewingUseCase).execute(who, {
      listingId,
      localStart: localIn(harness, minutes),
      durationMinutes: 60,
    });

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await viewingWorld(harness);
    seeker = await world.seeker.subject();
    agent = await world.agent.subject();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('is asked for after an enquiry, at a future time on the property’s clock, one open at a time (TRK-001 to TRK-003)', async () => {
    expect((await failure(request(seeker))).code).toBe(ErrorCode.ENQUIRY_REQUIRED);
    await enquire(harness, seeker, world.rentListingId);
    expect((await failure(request(seeker, -60))).code).toBe(ErrorCode.VALIDATION_FAILED);

    const asked = await request(seeker);
    expect(asked.viewing).toMatchObject({
      status: ViewingStatus.Requested,
      timeZone: 'Africa/Accra',
      accompanied: true,
      assigneeUserId: null,
    });
    expect(asked.organizationSide).toBe(false);
    expect((await failure(request(seeker, 48 * 60))).code).toBe(ErrorCode.VIEWING_STATE_INVALID);
    // The database holds the rule whatever the application does.
    await expect(
      query(
        `INSERT INTO viewings
           SELECT (jsonb_populate_record(NULL::viewings, to_jsonb(v) || jsonb_build_object('id', $2::uuid))).*
             FROM viewings v WHERE v.id = $1`,
        [asked.viewing.id, randomUUID()],
      ),
    ).rejects.toThrow(/viewings_one_open_per_lead|duplicate key/);
  });

  it('is confirmed only by the side that did not suggest the time (TRK-004 to TRK-006)', async () => {
    const enquiry = await enquire(harness, seeker, world.rentListingId);
    const { viewing } = await request(seeker);
    expect((await failure(use(ConfirmViewingUseCase).execute(seeker, viewing.id))).code).toBe(
      ErrorCode.VIEWING_STATE_INVALID,
    );
    const proposed = await use(ProposeViewingTimeUseCase).execute(agent, viewing.id, {
      localStart: localIn(harness, 26 * 60),
    });
    expect(proposed.viewing.status).toBe(ViewingStatus.Proposed);
    expect((await failure(use(ConfirmViewingUseCase).execute(agent, viewing.id))).code).toBe(
      ErrorCode.VIEWING_STATE_INVALID,
    );
    const back = await use(ProposeViewingTimeUseCase).execute(seeker, viewing.id, {
      localStart: localIn(harness, 27 * 60),
    });
    expect(back.viewing.status).toBe(ViewingStatus.Requested);
    // Nobody to attend yet.
    expect((await failure(use(ConfirmViewingUseCase).execute(agent, viewing.id))).code).toBe(
      ErrorCode.VIEWING_STATE_INVALID,
    );
    await use(AssignViewingUseCase).execute(agent, viewing.id, {
      assigneeUserId: world.agent.userId,
      secondAttendeeUserId: null,
    });
    const confirmed = await use(ConfirmViewingUseCase).execute(agent, viewing.id);
    expect(confirmed.viewing.status).toBe(ViewingStatus.Confirmed);

    // The organization proposes on a lead; the seeker confirms.
    const other = await person(harness, 'second-seeker@public.test');
    const otherSeeker = await other.subject();
    const otherEnquiry = await enquire(harness, otherSeeker, world.rentListingId);
    const offered = await use(CreateViewingUseCase).execute(
      agent,
      await leadOf(harness, otherEnquiry),
      {
        localStart: localIn(harness, 30 * 60),
        durationMinutes: 45,
        assigneeUserId: world.colleague.userId,
        secondAttendeeUserId: null,
        accompanied: true,
        safetyNote: 'Gate code from the caretaker.',
      },
    );
    expect(offered.viewing.status).toBe(ViewingStatus.Proposed);
    const accepted = await use(ConfirmViewingUseCase).execute(otherSeeker, offered.viewing.id);
    expect(accepted.viewing.status).toBe(ViewingStatus.Confirmed);
    expect(enquiry.enquiry.id).not.toBe(otherEnquiry.enquiry.id);
  });

  it('never books an attendee into two viewings at once, however the requests interleave (TRK-008 to TRK-010)', async () => {
    // Six people each ask to see the house at the same hour.
    const subjects: UserSubject[] = [];
    for (let index = 0; index < 6; index += 1) {
      const subject = await (await person(harness, `asker-${index}@public.test`)).subject();
      await enquire(harness, subject, world.rentListingId);
      subjects.push(subject);
    }
    const viewings = [];
    for (const subject of subjects) {
      viewings.push((await request(subject, 24 * 60)).viewing.id);
    }
    // All at once, the agency assigns the same agent to every one of them.
    const outcomes = await Promise.allSettled(
      viewings.map((viewingId) =>
        use(AssignViewingUseCase).execute(agent, viewingId, {
          assigneeUserId: world.agent.userId,
          secondAttendeeUserId: null,
        }),
      ),
    );
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const refused = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(refused).toHaveLength(5);
    for (const outcome of refused) {
      expect((outcome.reason as { code: string }).code).toBe(ErrorCode.ATTENDEE_UNAVAILABLE);
    }
    const [held] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM viewing_assignments WHERE user_id = $1 AND ended_at IS NULL`,
      [world.agent.userId],
    );
    expect(held!.n).toBe(1);

    // Written straight to the table, an overlapping current assignment is refused too.
    await expect(
      query(
        `INSERT INTO viewing_assignments
           (id, organization_id, viewing_id, user_id, role, period, assigned_at, assigned_by, ended_at)
         SELECT $1, organization_id, $2, user_id, role, period, now(), NULL, NULL
           FROM viewing_assignments WHERE user_id = $3 AND ended_at IS NULL`,
        [
          randomUUID(),
          viewings[outcomes.findIndex((outcome) => outcome.status === 'rejected')],
          world.agent.userId,
        ],
      ),
    ).rejects.toThrow(/viewing_assignments_no_overlap|conflicting key/);

    // A cancelled viewing frees the calendar; the history stays.
    const taken = viewings[outcomes.findIndex((outcome) => outcome.status === 'fulfilled')]!;
    await use(CancelViewingUseCase).execute(agent, taken, {
      reason: ViewingCancellationReason.AgentUnavailable,
      note: null,
    });
    const freed = viewings.find((id) => id !== taken)!;
    await use(AssignViewingUseCase).execute(agent, freed, {
      assigneeUserId: world.agent.userId,
      secondAttendeeUserId: null,
    });
    const [history] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM viewing_assignments WHERE user_id = $1`,
      [world.agent.userId],
    );
    expect(history!.n).toBe(2);
  });

  /**
   * The race above is the one CI lost on 2026-12-18 (24f94e7): an
   * assignment was chosen as a deadlock's victim on every one of its
   * attempts, and its caller got the driver's `40P01` instead of
   * `ATTENDEE_UNAVAILABLE`. The calendar held; the loser was answered in the
   * wrong words.
   *
   * Here the assignment loses every attempt on purpose, to a real deadlock.
   * A raw connection holds an uncommitted assignment of the same agent that
   * overlaps the hour, so the assignment's insert waits on it in the
   * exclusion constraint. The connection then inserts another overlapping
   * assignment, which waits on the assignment's row: each waits on the
   * other, and the engine aborts the one that waited first, the
   * assignment, with `40P01`. Each of the connection's rows takes its own
   * ten minutes of the hour, so they never clash with each other. It runs
   * again, waits again, and loses again, for exactly `CALENDAR_ATTEMPTS`
   * rounds.
   */
  it('refuses an assignment that loses every attempt to a deadlock with ATTENDEE_UNAVAILABLE, never the driver’s 40P01 (TRK-008)', async () => {
    const viewings: string[] = [];
    for (let index = 0; index <= CALENDAR_ATTEMPTS + 1; index += 1) {
      const subject = await (await person(harness, `loser-${index}@public.test`)).subject();
      await enquire(harness, subject, world.rentListingId);
      viewings.push((await request(subject, 24 * 60)).viewing.id);
    }
    const [target, ...others] = viewings;
    const rival = new Client({ connectionString: process.env.DATABASE_URL });
    await rival.connect();
    const { rows } = await rival.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const rivalPid = rows[0]!.pid;
    /** The agent at slice `index` of the target's hour, on another viewing, uncommitted. */
    const clash = (index: number) =>
      rival.query(
        `INSERT INTO viewing_assignments
           (id, organization_id, viewing_id, user_id, role, period, assigned_at, assigned_by, ended_at)
         SELECT $1, organization_id, $2, $3, 'assignee',
                tstzrange(starts_at + $4 * interval '10 minutes',
                          starts_at + ($4 + 1) * interval '10 minutes', '[)'),
                now(), NULL, NULL
           FROM viewings WHERE id = $5`,
        [randomUUID(), others[index], world.agent.userId, index, target],
      );
    /** The backend waiting on the rival's lock, or null once the assignment has settled. */
    const waitingOnRival = async (done: () => boolean): Promise<number | null> => {
      for (let attempt = 0; attempt < 500; attempt += 1) {
        if (done()) return null;
        const [row] = await query<Array<{ pid: number }>>(
          `SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) LIMIT 1`,
          [rivalPid],
        );
        if (row) return row.pid;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('nothing waited on the rival');
    };

    let refused: unknown;
    try {
      await rival.query('BEGIN');
      await clash(0);

      let settled = false;
      const outcome = use(AssignViewingUseCase)
        .execute(agent, target!, { assigneeUserId: world.agent.userId, secondAttendeeUserId: null })
        .then(
          () => null,
          (error: unknown) => error,
        )
        .finally(() => {
          settled = true;
        });

      for (let round = 1; round <= CALENDAR_ATTEMPTS; round += 1) {
        expect(await waitingOnRival(() => settled), `attempt ${round} never waited`).not.toBeNull();
        // Closes the cycle; returns once the engine has aborted the assignment.
        await clash(round);
      }

      // No attempt is left: the assignment does not wait again, and is refused.
      expect(await waitingOnRival(() => settled)).toBeNull();
      refused = await outcome;
    } finally {
      await rival.query('ROLLBACK');
      await rival.end();
    }

    expect(refused).toBeInstanceOf(AppError);
    expect(refused).toMatchObject({ code: ErrorCode.ATTENDEE_UNAVAILABLE, httpStatus: 409 });
    expect(refused).not.toHaveProperty('driverError');
    expect(refused).not.toHaveProperty('query');
    const [held] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM viewing_assignments WHERE user_id = $1`,
      [world.agent.userId],
    );
    expect(held!.n).toBe(0);
  });

  it('back-to-back viewings do not clash; an unlicensed member only ever attends second (TRK-009, TRK-010)', async () => {
    const first = await confirmedViewing(harness, world, { startsInMinutes: 24 * 60 });
    const other = await person(harness, 'next@public.test');
    const next = await other.subject();
    await enquire(harness, next, world.rentListingId);
    const { viewing } = await request(next, 25 * 60);
    expect(
      (
        await failure(
          use(AssignViewingUseCase).execute(agent, viewing.id, {
            assigneeUserId: world.assistant.userId,
            secondAttendeeUserId: null,
          }),
        )
      ).code,
    ).toBe(ErrorCode.ASSIGNEE_NOT_ELIGIBLE);
    const assigned = await use(AssignViewingUseCase).execute(agent, viewing.id, {
      assigneeUserId: world.agent.userId,
      secondAttendeeUserId: world.assistant.userId,
    });
    expect(assigned.viewing.assigneeUserId).toBe(world.agent.userId);
    expect(first.viewingId).not.toBe(viewing.id);
  });

  it('records travel by hand, moves forward only, holds no position, and keeps every event (TRK-011 to TRK-014)', async () => {
    const { viewingId } = await confirmedViewing(harness, world);
    const travel = (
      status: TravelStatus,
      extra: { minutesLate?: number | null; geofenceConfirmed?: boolean | null } = {},
    ) =>
      use(RecordTravelStatusUseCase).execute(agent, viewingId, {
        status,
        minutesLate: extra.minutesLate ?? null,
        note: null,
        geofenceConfirmed: extra.geofenceConfirmed ?? null,
      });
    expect((await failure(travel(TravelStatus.RunningLate))).code).toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    expect((await failure(travel(TravelStatus.OnTheWay, { geofenceConfirmed: true }))).code).toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    await travel(TravelStatus.OnTheWay);
    expect((await use(GetViewingUseCase).execute(agent, viewingId)).viewing.status).toBe(
      ViewingStatus.AgentEnRoute,
    );
    await travel(TravelStatus.RunningLate, { minutesLate: 10 });
    await travel(TravelStatus.Arrived, { geofenceConfirmed: true });
    await travel(TravelStatus.OnTheWay);
    expect((await use(GetViewingUseCase).execute(seeker, viewingId)).viewing.status).toBe(
      ViewingStatus.Arrived,
    );
    const columns = await query<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'viewing_travel_events'`,
    );
    const locationWords = [
      'latitude',
      'longitude',
      'lat',
      'lng',
      'lon',
      'coordinates',
      'position',
      'location',
      'geom',
      'geography',
    ];
    for (const { column_name: column } of columns) {
      expect(
        column.split('_').some((part) => locationWords.includes(part)),
        column,
      ).toBe(false);
    }
    await expect(
      query(`UPDATE viewing_travel_events SET minutes_late = 1 WHERE viewing_id = $1`, [viewingId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      query(`DELETE FROM viewing_travel_events WHERE viewing_id = $1`, [viewingId]),
    ).rejects.toThrow(/append-only/);
  });

  it('completes only once it has started, and is cancelled with a reason; ended viewings free their attendees (TRK-002, TRK-015)', async () => {
    const { viewingId } = await confirmedViewing(harness, world);
    expect(
      (
        await failure(
          use(CompleteViewingUseCase).execute(agent, viewingId, ViewingOutcome.Completed),
        )
      ).code,
    ).toBe(ErrorCode.VIEWING_STATE_INVALID);
    harness.clock.advanceMs(90 * 60_000);
    const done = await use(CompleteViewingUseCase).execute(agent, viewingId, ViewingOutcome.NoShow);
    expect(done.viewing.status).toBe(ViewingStatus.NoShow);
    expect(
      (
        await failure(
          use(CancelViewingUseCase).execute(agent, viewingId, {
            reason: ViewingCancellationReason.Other,
            note: null,
          }),
        )
      ).code,
    ).toBe(ErrorCode.VIEWING_STATE_INVALID);
    const [current] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM viewing_assignments WHERE viewing_id = $1 AND ended_at IS NULL`,
      [viewingId],
    );
    expect(current!.n).toBe(0);
  });

  it('an organization can require two attendees: a viewing is neither agreed nor left with one (TRK-007)', async () => {
    await use(UpdateViewingSettingsUseCase).execute(agent, world.agency, {
      requireTwoPersonAttendance: true,
    });
    await enquire(harness, seeker, world.rentListingId);
    const asked = await request(seeker);
    const alone = { assigneeUserId: world.agent.userId, secondAttendeeUserId: null };
    await use(AssignViewingUseCase).execute(agent, asked.viewing.id, alone);
    const refused = await failure(use(ConfirmViewingUseCase).execute(agent, asked.viewing.id));
    expect(refused).toMatchObject({ code: ErrorCode.VIEWING_STATE_INVALID });
    expect(refused.message).toMatch(/second attendee/);

    await use(AssignViewingUseCase).execute(agent, asked.viewing.id, {
      assigneeUserId: world.agent.userId,
      secondAttendeeUserId: world.assistant.userId,
    });
    const agreed = await use(ConfirmViewingUseCase).execute(agent, asked.viewing.id);
    expect(agreed.viewing.status).toBe(ViewingStatus.Confirmed);
    // Once agreed, the second attendee cannot be dropped.
    const dropped = await failure(
      use(AssignViewingUseCase).execute(agent, asked.viewing.id, alone),
    );
    expect(dropped).toMatchObject({ code: ErrorCode.VIEWING_STATE_INVALID });
  });

  it('a member who leaves the organization leaves its leads and unagreed viewings waiting for someone new (ORG-012, TRK-010)', async () => {
    const record = await enquire(harness, seeker, world.rentListingId);
    const leadId = await leadOf(harness, record);
    await use(AssignLeadUseCase).execute(agent, leadId, world.colleague.userId);
    const asked = await request(seeker);
    await use(AssignViewingUseCase).execute(agent, asked.viewing.id, {
      assigneeUserId: world.colleague.userId,
      secondAttendeeUserId: world.assistant.userId,
    });
    const [membership] = await query<Array<{ id: string }>>(
      `SELECT id FROM organization_memberships WHERE user_id = $1 AND organization_id = $2`,
      [world.colleague.userId, world.agency],
    );
    await use(RemoveMembershipUseCase).execute(agent, world.agency, membership!.id);
    await harness.deliverOutbox();

    const [lead] = await query<Array<{ status: string; assignee_user_id: string | null }>>(
      `SELECT status, assignee_user_id FROM leads WHERE id = $1`,
      [leadId],
    );
    expect(lead).toEqual({ status: 'new', assignee_user_id: null });
    const events = await query<Array<{ type: string; assignee_user_id: string | null }>>(
      `SELECT type, assignee_user_id FROM lead_events WHERE lead_id = $1 AND type = 'unassigned'`,
      [leadId],
    );
    expect(events).toEqual([{ type: 'unassigned', assignee_user_id: world.colleague.userId }]);
    const [waiting] = await query<
      Array<{
        status: string;
        assignee_user_id: string | null;
        second_attendee_user_id: string | null;
      }>
    >(`SELECT status, assignee_user_id, second_attendee_user_id FROM viewings WHERE id = $1`, [
      asked.viewing.id,
    ]);
    expect(waiting).toEqual({
      status: 'requested',
      assignee_user_id: null,
      second_attendee_user_id: null,
    });
    const [current] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM viewing_assignments WHERE viewing_id = $1 AND ended_at IS NULL`,
      [asked.viewing.id],
    );
    expect(current!.n).toBe(0);
    // Delivered again, it changes nothing more.
    await harness.deliverOutbox();
    const again = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND type = 'unassigned'`,
      [leadId],
    );
    expect(again[0]!.n).toBe(1);
  });

  it('shows the organization’s own arrangements only to it, and the viewing to nobody else (TRK-002)', async () => {
    const { viewingId } = await confirmedViewing(harness, world);
    expect((await use(GetViewingUseCase).execute(agent, viewingId)).organizationSide).toBe(true);
    expect((await use(GetViewingUseCase).execute(seeker, viewingId)).organizationSide).toBe(false);
    const stranger = await (await person(harness, 'stranger@public.test')).subject();
    const owner = await world.owner.subject();
    for (const outsider of [stranger, owner]) {
      expect((await failure(use(GetViewingUseCase).execute(outsider, viewingId))).code).toBe(
        ErrorCode.NOT_FOUND,
      );
    }
  });

  it('a confirmed viewing releases the precise address to the person viewing, and nothing reserves anything (TRK-004, LIST address privacy)', async () => {
    await enquire(harness, seeker, world.rentListingId);
    await request(seeker);
    // Asked for, not yet agreed: no address.
    expect(
      (await failure(use(ReleasePreciseAddressUseCase).execute(seeker, world.rentListingId))).code,
    ).toBe(ErrorCode.FORBIDDEN);
    const viewing = await confirmedViewing(harness, world, {
      listingId: world.saleListingId,
      startsInMinutes: 24 * 60,
    });
    const release = await use(ReleasePreciseAddressUseCase).execute(
      viewing.seeker,
      world.saleListingId,
    );
    expect(release).toMatchObject({ ground: { type: AddressReleaseGround.AcceptedViewing } });
    const columns = await query<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name IN ('viewings', 'viewing_assignments', 'viewing_settings', 'viewing_travel_events')`,
    );
    for (const { column_name: column } of columns) {
      expect(column).not.toMatch(/reserv|hold|book|deposit|payment|price|amount/);
    }
  });
});
