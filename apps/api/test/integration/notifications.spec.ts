import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  NotificationKind,
  OrganizationRole,
  ReservationDecision,
  ViewingCancellationReason,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { CancelBookingUseCase } from '../../src/modules/bookings/application/booking-changes.use-cases';
import { CloseAccountUseCase } from '../../src/modules/identity/application/closure/close-account.use-case';
import {
  ListConversationMessagesUseCase,
  MarkConversationReadUseCase,
  OpenBookingConversationUseCase,
  SendMessageUseCase,
} from '../../src/modules/leads/application/conversation.use-cases';
import { MyNotifications } from '../../src/modules/notifications/application/my-notifications';
import { notify } from '../../src/modules/notifications/public';
import {
  CancelViewingUseCase,
  ProposeViewingTimeUseCase,
  RequestViewingUseCase,
} from '../../src/modules/viewings/application/viewing.use-cases';
import { truncateAll } from '../database-harness';
import { publish, readyListing } from '../support/catalogue-flows';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, leadOf } from '../support/lead-flows';
import { addMember, person, type Person } from '../support/organization-flows';
import {
  STAY_START,
  acceptedStay,
  decideRequest,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';
import { localIn } from '../support/viewing-flows';

/** What each person is told in the app (MSG-013, MSG-015, MSG-016, MSG-018, MSG-029). */
describe('notifications (MSG-013, MSG-015, MSG-016, MSG-018, MSG-029)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let agent: UserSubject;
  /** Belongs to the agency and may only look: told of nothing that needs an answer. */
  let viewer: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const mine = () => use(MyNotifications);
  const kinds = async (who: UserSubject) =>
    (await mine().list(who, {})).items.map((item) => item.kind);
  const latest = async (who: UserSubject) => (await mine().list(who, { limit: 1 })).items[0]!;
  const clear = async () => {
    await harness.deliverOutbox();
    await harness.dataSource.query(`DELETE FROM user_notifications`);
  };
  const stay = (from: number, to: number) =>
    requestStay(harness, guest, world.listingId, localDay(harness, from), localDay(harness, to));
  const tell = (userId: string, sourceEventId: string = randomUUID()) =>
    notify(harness.dataSource.manager, {
      userId,
      kind: NotificationKind.Security,
      subject: { type: 'account', id: userId },
      organizationId: null,
      details: { notice: 'password_changed' },
      sourceEventId,
      at: harness.clock.now(),
    });

  beforeAll(async () => {
    harness = await bootApplication(STAY_START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    viewer = await person(harness, 'viewer@agency.test');
    await addMember(harness, world.agent, world.agency, viewer, OrganizationRole.ReadOnly);
    await clear();
    guest = await world.guest.subject();
    agent = await world.agent.subject();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('tells the front desk of a request and the guest of its answer, once however often delivered', async () => {
    const record = await stay(10, 13);
    expect(await kinds(agent)).toEqual([]);
    await harness.deliverOutbox();
    expect(await latest(agent)).toMatchObject({
      kind: NotificationKind.ReservationRequested,
      subjectType: 'booking',
      subjectId: record.booking.id,
      aboutOrganizationId: world.agency,
      details: {
        reference: record.booking.reference,
        respondBy: record.booking.respondBy!.toISOString(),
      },
      readAt: null,
    });
    expect(await kinds(await viewer.subject())).toEqual([]);

    await decideRequest(harness, agent, record, ReservationDecision.Decline, 'Closed for repairs.');
    await harness.deliverOutbox();
    expect(await latest(guest)).toMatchObject({
      kind: NotificationKind.ReservationDeclined,
      details: { reference: record.booking.reference, reason: 'Closed for repairs.' },
    });

    // The relay delivers at least once: everything again changes nothing.
    await harness.dataSource.query(
      `UPDATE outbox_events SET status = 'pending', available_at = now() WHERE event_type LIKE 'booking.reservation%'`,
    );
    await harness.deliverOutbox();
    expect(await kinds(guest)).toEqual([NotificationKind.ReservationDeclined]);
    expect(await kinds(agent)).toEqual([NotificationKind.ReservationRequested]);
  });

  it('tells whoever did not cancel a stay, and not whoever did', async () => {
    const cancel = (who: UserSubject, bookingId: string, version: number) =>
      use(CancelBookingUseCase).execute(who, bookingId, {
        expectedVersion: version,
        reason: 'Plans changed.',
      });
    const first = await acceptedStay(
      harness,
      guest,
      agent,
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 12),
    );
    const second = await acceptedStay(
      harness,
      guest,
      agent,
      world.listingId,
      localDay(harness, 20),
      localDay(harness, 22),
    );
    await clear();

    await cancel(guest, first.booking.id, first.booking.version);
    await harness.deliverOutbox();
    expect(await latest(agent)).toMatchObject({
      kind: NotificationKind.ReservationCancelled,
      details: { reference: first.booking.reference, cancelledBy: 'guest' },
    });
    expect(await kinds(guest)).toEqual([]);

    await clear();
    await cancel(agent, second.booking.id, second.booking.version);
    await harness.deliverOutbox();
    expect(await latest(guest)).toMatchObject({
      kind: NotificationKind.ReservationCancelled,
      details: { reference: second.booking.reference, cancelledBy: 'organization' },
    });
    expect(await kinds(agent)).toEqual([]);
  });

  it('keeps a conversation to one unread notification, without a word of it, until it is read', async () => {
    const record = await stay(10, 13);
    const { conversation } = await use(OpenBookingConversationUseCase).execute(
      guest,
      record.booking.id,
    );
    await clear();
    const say = (who: UserSubject, body: string) =>
      use(SendMessageUseCase).execute(who, conversation.id, body);

    await say(guest, 'Is there parking near the cottage?');
    await say(guest, 'And a kitchen?');
    await harness.deliverOutbox();
    expect(await kinds(agent)).toEqual([NotificationKind.MessageReceived]);
    expect(await kinds(guest)).toEqual([]);
    const told = await latest(agent);
    expect(told).toMatchObject({ subjectId: conversation.id, details: {} });

    // Reading as far as the first message leaves the second to be read.
    const { items } = await use(ListConversationMessagesUseCase).execute(
      agent,
      conversation.id,
      {},
    );
    const bySequence = [...items].sort((a, b) => a.sequence - b.sequence);
    const readTo = (index: number) =>
      use(MarkConversationReadUseCase).execute(agent, conversation.id, bySequence[index]!.id);
    await readTo(0);
    expect(await mine().unread(agent)).toBe(1);
    await readTo(1);
    expect(await mine().unread(agent)).toBe(0);

    // The next message is a new notification, and answering reads it.
    await say(guest, 'One more thing.');
    await harness.deliverOutbox();
    expect(await mine().unread(agent)).toBe(1);
    await say(agent, 'Both, yes.');
    expect(await mine().unread(agent)).toBe(0);
    await harness.deliverOutbox();
    expect(await kinds(guest)).toEqual([NotificationKind.MessageReceived]);
  });

  it('says nothing of a message already read in an open chat', async () => {
    const record = await stay(10, 13);
    const { conversation } = await use(OpenBookingConversationUseCase).execute(
      guest,
      record.booking.id,
    );
    await clear();
    const { message } = await use(SendMessageUseCase).execute(guest, conversation.id, 'Hello.');
    await use(MarkConversationReadUseCase).execute(agent, conversation.id, message.id);
    await harness.deliverOutbox();
    expect(await kinds(agent)).toEqual([]);
  });

  it('tells the agency of an enquiry, and each side of what the other does to a viewing', async () => {
    const seeker = guest;
    // A stay is reserved, never enquired about (LEAD-001), so this is of a home to rent.
    const listingId = await readyListing(harness, world, world.moderator, 'agency');
    await publish(harness, world.agent, listingId);
    await clear();
    const enquiry = await enquire(harness, seeker, listingId);
    await harness.deliverOutbox();
    expect(await latest(agent)).toMatchObject({
      kind: NotificationKind.EnquiryReceived,
      subjectType: 'lead',
      subjectId: await leadOf(harness, enquiry),
      details: { listingId, conversationId: enquiry.conversationId },
    });
    expect(await kinds(await viewer.subject())).toEqual([]);
    await clear();

    const { viewing } = await use(RequestViewingUseCase).execute(seeker, {
      listingId,
      localStart: localIn(harness, 2 * 24 * 60),
      durationMinutes: 60,
    });
    await harness.deliverOutbox();
    expect(await latest(agent)).toMatchObject({
      kind: NotificationKind.ViewingRequested,
      subjectId: viewing.id,
      details: { startsAt: viewing.startsAt.toISOString() },
    });
    expect(await kinds(seeker)).toEqual([]);

    const moved = await use(ProposeViewingTimeUseCase).execute(agent, viewing.id, {
      localStart: localIn(harness, 3 * 24 * 60),
    });
    await harness.deliverOutbox();
    expect(await latest(seeker)).toMatchObject({
      kind: NotificationKind.ViewingProposed,
      details: { startsAt: moved.viewing.startsAt.toISOString() },
    });

    await use(CancelViewingUseCase).execute(agent, viewing.id, {
      reason: Object.values(ViewingCancellationReason)[0]!,
      note: 'A private note about the house on Second Street',
    });
    harness.clock.advanceMs(1_000);
    await harness.deliverOutbox();
    const cancelled = await latest(seeker);
    expect(cancelled.kind).toBe(NotificationKind.ViewingCancelled);
    expect(Object.keys(cancelled.details).sort()).toEqual(['reason', 'startsAt']);
  });

  it('belongs to one person: nobody else can list, count or mark it', async () => {
    await tell(world.guest.userId);
    const { id } = await latest(guest);
    expect(await kinds(agent)).toEqual([]);
    expect(await mine().unread(agent)).toBe(0);
    await expect(mine().mark(agent, id, true)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    await expect(mine().markThrough(agent, id)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(await mine().unread(guest)).toBe(1);
  });

  it('marks one, marks everything up to one, and leaves what arrived since', async () => {
    for (let index = 0; index < 4; index += 1) {
      await tell(world.guest.userId);
      harness.clock.advanceMs(1_000);
    }
    const { items } = await mine().list(guest, {});
    expect(await mine().unread(guest)).toBe(4);
    expect((await mine().mark(guest, items[3]!.id, true)).readAt).not.toBeNull();
    expect(await mine().unread(guest)).toBe(3);
    expect((await mine().mark(guest, items[3]!.id, false)).readAt).toBeNull();

    // items[0] is newest: it arrived after the person was shown items[1].
    expect(await mine().markThrough(guest, items[1]!.id)).toBe(1);
    const unread = await mine().list(guest, { unread: true });
    expect(unread.items.map((item) => item.id)).toEqual([items[0]!.id]);

    const page = await mine().list(guest, { limit: 3 });
    const rest = await mine().list(guest, { limit: 3, cursor: page.pageInfo.nextCursor! });
    expect([...page.items, ...rest.items].map((item) => item.id)).toEqual(
      items.map((item) => item.id),
    );
  });

  it('the database keeps one per person and event, even told twice at once (MSG-015)', async () => {
    const event = randomUUID();
    await Promise.all(Array.from({ length: 5 }, () => tell(world.guest.userId, event)));
    expect(await mine().unread(guest)).toBe(1);
  });

  it('goes with the account, and a closed account is told nothing more (ACC-036)', async () => {
    const leaver = await person(harness, 'leaver@public.test');
    const subject = await leaver.subject();
    await tell(leaver.userId);
    await use(CloseAccountUseCase).execute(subject, ORIGIN);
    await tell(leaver.userId);
    const [{ count }] = await harness.dataSource.query<[{ count: number }]>(
      `SELECT count(*)::int AS count FROM user_notifications WHERE user_id = $1`,
      [leaver.userId],
    );
    expect(count).toBe(0);
  });
});
