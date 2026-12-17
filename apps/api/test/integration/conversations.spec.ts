import {
  ContactTextPolicy,
  ConversationSide,
  ErrorCode,
  OrganizationRole,
  PlatformRole,
  ReservationDecision,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import type { BookingRecord } from '../../src/modules/bookings/application/booking.use-cases';
import {
  GetConversationUseCase,
  ListConversationMessagesUseCase,
  ListMyConversationsUseCase,
  ListOrganizationConversationsUseCase,
  MarkConversationReadUseCase,
  OpenBookingConversationUseCase,
  SendMessageUseCase,
} from '../../src/modules/leads/application/conversation.use-cases';
import type { ConversationMessageEntity } from '../../src/modules/leads/infrastructure/lead.entities';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson, type Person } from '../support/organization-flows';
import {
  STAY_START,
  decideRequest,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

const PHONE = 'Call me on 024 412 3456 when you land.';

/** Conversations about a booking, the organization's inbox and the message sequence (MSG-001 to MSG-010, LEAD-026). */
describe('booking conversations (MSG-001 to MSG-005, MSG-010, LEAD-026)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let agent: UserSubject;
  let booking: BookingRecord;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return (error as { code: string }).code;
    }
    throw new Error('Expected the call to be refused');
  };
  const open = (who: UserSubject) =>
    use(OpenBookingConversationUseCase).execute(who, booking.booking.id);
  const send = (who: UserSubject, conversationId: string, body: string) =>
    use(SendMessageUseCase).execute(who, conversationId, body);
  const read = (who: UserSubject, conversationId: string, query = {}) =>
    use(ListConversationMessagesUseCase).execute(who, conversationId, query);

  beforeAll(async () => {
    harness = await bootApplication(STAY_START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    guest = await world.guest.subject();
    agent = await world.agent.subject();
    booking = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
  });

  afterAll(async () => {
    await harness.close();
  });

  it('either side opens it, there is one per booking, and its context is recorded (MSG-001)', async () => {
    const [first, second] = await Promise.all([open(guest), open(agent)]);
    expect(second.conversation.id).toBe(first.conversation.id);
    expect(first.conversation).toMatchObject({
      bookingId: booking.booking.id,
      leadId: null,
      listingId: world.listingId,
      organizationId: world.agency,
      seekerUserId: world.guest.userId,
    });
    expect(first.side).toBe(ConversationSide.Seeker);
    expect(second.side).toBe(ConversationSide.Organization);
    // Each is told who the other is, and neither is told their own name.
    const names = await harness.dataSource.query<Array<{ agency: string; guest: string }>>(
      `SELECT (SELECT display_name FROM organizations WHERE id = $1) AS agency,
              (SELECT display_name FROM users WHERE id = $2) AS guest`,
      [world.agency, world.guest.userId],
    );
    expect(first.counterpartName).toBe(names[0]!.agency);
    expect(second.counterpartName).toBe(names[0]!.guest);
  });

  it('the database refuses a conversation about both a lead and a booking, or neither (MSG-001)', async () => {
    const { conversation } = await open(guest);
    const insert = (bookingId: string | null) =>
      harness.dataSource.query(
        `INSERT INTO conversations (id, organization_id, lead_id, booking_id, listing_id, seeker_user_id, created_at)
         SELECT gen_random_uuid(), organization_id, NULL, $2, listing_id, seeker_user_id, created_at
           FROM conversations WHERE id = $1`,
        [conversation.id, bookingId],
      );
    await expect(insert(null)).rejects.toThrow('conversations_one_context');
    await expect(insert(booking.booking.id)).rejects.toThrow('conversations_one_per_booking');
  });

  it('nobody but the guest and the listing organization’s front desk has a part in it (MSG-002, MSG-010)', async () => {
    const reader = await person(harness, 'reader@agency.test');
    await addMember(harness, world.agent, world.agency, reader, OrganizationRole.ReadOnly);
    const stranger = await person(harness, 'stranger@public.test');
    const administrator = await staffPerson(harness, 'platform@staff.test', [
      PlatformRole.Administrator,
      PlatformRole.SupportAgent,
    ]);
    const refusedOpen: Array<[Person, string]> = [
      [reader, ErrorCode.FORBIDDEN],
      [stranger, ErrorCode.NOT_FOUND],
      [administrator, ErrorCode.NOT_FOUND],
    ];
    for (const [who, code] of refusedOpen) {
      expect(await failure(open(await who.subject()))).toBe(code);
    }

    const { conversation } = await open(guest);
    await send(guest, conversation.id, 'What time may we arrive?');
    // A read-only member reads the organization's inbox and writes nothing.
    const asReader = await reader.subject();
    const inbox = await use(ListOrganizationConversationsUseCase).execute(
      asReader,
      world.agency,
      {},
    );
    expect(inbox.items.map((item) => item.conversation.id)).toEqual([conversation.id]);
    expect(await failure(send(asReader, conversation.id, 'Any time.'))).toBe(ErrorCode.FORBIDDEN);
    for (const who of [stranger, administrator]) {
      const subject = await who.subject();
      expect(await failure(read(subject, conversation.id))).toBe(ErrorCode.NOT_FOUND);
      expect(await failure(send(subject, conversation.id, 'Hello'))).toBe(ErrorCode.NOT_FOUND);
      expect(
        await failure(use(ListOrganizationConversationsUseCase).execute(subject, world.agency, {})),
      ).toBe(ErrorCode.NOT_FOUND);
    }
  });

  it('is in nobody’s inbox until somebody writes, then leads both, latest message first', async () => {
    const { conversation } = await open(guest);
    const mine = () => use(ListMyConversationsUseCase).execute(guest, {});
    const theirs = () => use(ListOrganizationConversationsUseCase).execute(agent, world.agency, {});
    expect((await mine()).items).toEqual([]);
    expect((await theirs()).items).toEqual([]);

    await send(guest, conversation.id, 'What time may we arrive?');
    const other = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 20),
      localDay(harness, 22),
    );
    harness.clock.advanceMs(1_000);
    const later = await use(OpenBookingConversationUseCase).execute(agent, other.booking.id);
    await send(agent, later.conversation.id, 'Thank you for your request.');

    const order = [later.conversation.id, conversation.id];
    expect((await mine()).items.map((item) => item.conversation.id)).toEqual(order);
    expect((await mine()).items.map((item) => item.unreadCount)).toEqual([1, 0]);
    const inbox = await theirs();
    expect(inbox.items.map((item) => item.conversation.id)).toEqual(order);
    expect(inbox.items.map((item) => item.unreadCount)).toEqual([0, 1]);
    expect(inbox.items[1]!.latest?.body).toBe('What time may we arrive?');

    // One a page, following the cursor.
    const first = await use(ListOrganizationConversationsUseCase).execute(agent, world.agency, {
      limit: 1,
    });
    const second = await use(ListOrganizationConversationsUseCase).execute(agent, world.agency, {
      limit: 1,
      cursor: first.pageInfo.nextCursor!,
    });
    expect([...first.items, ...second.items].map((item) => item.conversation.id)).toEqual(order);
    expect(second.pageInfo.hasNextPage).toBe(false);
  });

  it('numbers messages from 1 with no gaps however they arrive, and resumes after any of them (MSG-004)', async () => {
    const { conversation } = await open(guest);
    // Twelve at once, from both sides, all in the same instant.
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        send(index % 2 === 0 ? guest : agent, conversation.id, `Message ${index}`),
      ),
    );
    const sequences = async (query: object) =>
      (await read(guest, conversation.id, query)).items.map((message) => message.sequence);
    const all = Array.from({ length: 12 }, (_, index) => index + 1);
    expect(await sequences({})).toEqual(all);
    expect(await sequences({ afterSequence: 9 })).toEqual([10, 11, 12]);
    expect(await sequences({ afterSequence: 12 })).toEqual([]);
    expect(await sequences({ order: 'desc', limit: 3 })).toEqual([12, 11, 10]);

    const paged: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await read(guest, conversation.id, {
        order: 'desc',
        limit: 5,
        ...(cursor === null ? {} : { cursor }),
      });
      paged.push(...page.items.map((message) => message.sequence));
      cursor = page.pageInfo.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual([...all].reverse());
  });

  it('counts unread by sequence, so messages of one instant are all counted, and never moves back (MSG-005)', async () => {
    const { conversation } = await open(guest);
    const sent: ConversationMessageEntity[] = [];
    for (const body of ['One', 'Two', 'Three']) {
      sent.push((await send(agent, conversation.id, body)).message);
    }
    const unread = async () =>
      (await use(GetConversationUseCase).execute(guest, conversation.id)).unreadCount;
    const mark = (index: number) =>
      use(MarkConversationReadUseCase).execute(guest, conversation.id, sent[index]!.id);
    expect(await unread()).toBe(3);
    expect((await mark(1)).unreadCount).toBe(1);
    expect((await mark(0)).unreadCount).toBe(1);
    expect((await mark(2)).unreadCount).toBe(0);
  });

  it('a sent message cannot be renumbered, edited or deleted (MSG-003)', async () => {
    const { conversation } = await open(guest);
    const { message } = await send(guest, conversation.id, 'What time may we arrive?');
    for (const statement of [
      `UPDATE conversation_messages SET sequence = 9 WHERE id = $1`,
      `UPDATE conversation_messages SET body = 'x' WHERE id = $1`,
      `DELETE FROM conversation_messages WHERE id = $1`,
    ]) {
      await expect(harness.dataSource.query(statement, [message.id])).rejects.toThrow();
    }
  });

  it('masks contact details until the stay is agreed, then lets the two sides arrange it (LEAD-025, LEAD-026)', async () => {
    const { conversation } = await open(guest);
    const requested = await send(guest, conversation.id, PHONE);
    expect(requested.contactCheck).toMatchObject({
      policy: ContactTextPolicy.Mask,
      detected: true,
    });
    expect(requested.message.body).not.toContain('412');

    const accepted = await decideRequest(harness, agent, booking, ReservationDecision.Accept);
    const arranged = await send(guest, conversation.id, PHONE);
    expect(arranged.contactCheck).toEqual({
      policy: ContactTextPolicy.Allow,
      detected: true,
      warning: null,
    });
    expect(arranged.message.body).toBe(PHONE);
    expect(accepted.booking.status).toBe('confirmed');
  });

  it('a declined request leaves nothing to arrange, so contact details stay masked (LEAD-026)', async () => {
    const { conversation } = await open(guest);
    await decideRequest(harness, agent, booking, ReservationDecision.Decline, 'Closed for repairs');
    const after = await send(guest, conversation.id, PHONE);
    expect(after.message.body).not.toContain('412');
  });
});
