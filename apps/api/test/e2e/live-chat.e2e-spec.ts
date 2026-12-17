import type { AddressInfo } from 'node:net';
import {
  ConversationSide,
  ErrorCode,
  RealtimeCloseCode,
  asUuid,
  type ConversationMessageView,
  type ConversationView,
  type CursorPage,
  type RealtimeClientFrame,
} from '@officialjwise/property-booking-contracts';
import { RealtimeGateway } from '../../src/modules/leads/api/realtime.gateway';
import { RevokeSessionUseCase } from '../../src/modules/identity/application/sessions/revoke-session.use-case';
import { RemoveMembershipUseCase } from '../../src/modules/organizations/application/memberships/membership.use-cases';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { signIn } from '../support/identity-flows';
import { ChatClient, chatAs } from '../support/live-chat';
import { addMember, person, type Person } from '../support/organization-flows';
import {
  STAY_START,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

/**
 * Live chat as the frontend uses it: opened over HTTP, delivered over a real
 * socket, and decided again for every delivery (ADR-0011, MSG-002, MSG-004).
 */
describe('live chat over WebSocket (ADR-0011, MSG-004, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;
  let origin: string;
  let conversation: ConversationView;
  const clients: ChatClient[] = [];

  const as = (who: Person) => `Bearer ${who.accessToken}`;
  const join = async (accessToken: string): Promise<ChatClient> => {
    const client = await chatAs(origin, accessToken);
    clients.push(client);
    return client;
  };
  const connect = (options: ConstructorParameters<typeof ChatClient>[1] = {}): ChatClient => {
    const client = new ChatClient(origin, options);
    clients.push(client);
    return client;
  };
  const post = async (who: Person, body: string): Promise<ConversationMessageView> =>
    (
      await harness
        .http()
        .post(api(`/conversations/${conversation.id}/messages`))
        .set('Authorization', as(who))
        .send({ body })
        .expect(201)
    ).body as ConversationMessageView;
  /** Long enough for a delivery that was going to come to have come. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
    await harness.app.listen(0, '127.0.0.1');
    const { port } = harness.app.getHttpServer().address() as AddressInfo;
    origin = `ws://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    const booking = await requestStay(
      harness,
      await world.guest.subject(),
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
    conversation = (
      await harness
        .http()
        .post(api(`/bookings/${booking.booking.id}/conversations`))
        .set('Authorization', as(world.guest))
        .expect(201)
    ).body as ConversationView;
  });

  afterEach(() => {
    for (const client of clients.splice(0)) {
      client.close();
    }
  });

  afterAll(async () => {
    await harness.close();
  });

  it('delivers each message to both sides in order, as the HTTP route reads it', async () => {
    const guest = await join(world.guest.accessToken);
    const host = await join(world.agent.accessToken);
    const sent = [
      await post(world.guest, 'What time may we arrive?'),
      await post(world.agent, 'Any time after two.'),
      await post(world.guest, 'Thank you.'),
    ];
    await guest.until('message', 3);
    await host.until('message', 3);

    const page = (
      await harness
        .http()
        .get(api(`/conversations/${conversation.id}/messages`))
        .set('Authorization', as(world.guest))
        .expect(200)
    ).body as CursorPage<ConversationMessageView>;
    expect(page.items.map((message) => message.sequence)).toEqual([1, 2, 3]);
    expect(page.items.map((message) => message.id)).toEqual(sent.map((message) => message.id));
    for (const client of [guest, host]) {
      expect(
        client.frames.flatMap((frame) => (frame.type === 'message' ? [frame.message] : [])),
      ).toEqual(page.items);
    }
  });

  it('a client that was away fetches what it missed by sequence', async () => {
    await post(world.agent, 'Welcome.');
    const guest = await join(world.guest.accessToken);
    await post(world.agent, 'The gate code will follow.');
    await guest.until('message');
    expect(guest.messages()).toEqual(['The gate code will follow.']);
    const missed = await harness
      .http()
      .get(api(`/conversations/${conversation.id}/messages?afterSequence=0`))
      .set('Authorization', as(world.guest))
      .expect(200);
    expect((missed.body as CursorPage<ConversationMessageView>).items).toHaveLength(2);
    await harness
      .http()
      .get(api(`/conversations/${conversation.id}/messages?afterSequence=-1`))
      .set('Authorization', as(world.guest))
      .expect(422);
  });

  it('tells the other side that somebody is writing, and never the writer', async () => {
    const guest = await join(world.guest.accessToken);
    const host = await join(world.agent.accessToken);
    guest.send({ type: 'typing', conversationId: conversation.id });
    await host.until('typing');
    expect(host.frames.at(-1)).toEqual({
      type: 'typing',
      conversationId: conversation.id,
      side: ConversationSide.Seeker,
    });
    await settle();
    expect(guest.frames.map((frame) => frame.type)).toEqual(['ready']);
  });

  it('a stranger hears nothing, and is told a conversation they name does not exist (MSG-002)', async () => {
    const stranger = await person(harness, 'stranger@public.test');
    const outsider = await join(stranger.accessToken);
    const host = await join(world.agent.accessToken);
    outsider.send({ type: 'typing', conversationId: conversation.id });
    await outsider.until('error');
    expect(outsider.frames.at(-1)).toEqual({ type: 'error', code: ErrorCode.NOT_FOUND });
    await post(world.guest, 'Is there parking?');
    await host.until('message');
    await settle();
    expect(outsider.messages()).toEqual([]);
    expect(host.frames.some((frame) => frame.type === 'typing')).toBe(false);
  });

  it('a member removed from the organization receives nothing more on the socket they still hold (MSG-002)', async () => {
    const colleague = await person(harness, 'colleague@agency.test');
    const { membership } = await addMember(harness, world.agent, world.agency, colleague);
    const host = await join(colleague.accessToken);
    const guest = await join(world.guest.accessToken);
    await post(world.guest, 'Before.');
    await host.until('message');

    await harness.moduleRef
      .get(RemoveMembershipUseCase)
      .execute(await world.agent.subject(), world.agency, membership.id);
    await post(world.guest, 'After.');
    await guest.until('message', 2);
    await settle();
    expect(host.messages()).toEqual(['Before.']);
  });

  it('a revoked session receives nothing more, and its socket is closed', async () => {
    const second = await signIn(harness, world.guest.email);
    const revoked = await join(second.accessToken);
    const kept = await join(world.guest.accessToken);
    const subject = await world.guest.subject();
    const [session] = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM sessions WHERE user_id = $1 AND id <> $2 AND status = 'active'
        ORDER BY created_at DESC LIMIT 1`,
      [world.guest.userId, subject.sessionId],
    );
    await harness.moduleRef.get(RevokeSessionUseCase).execute(subject, session!.id);
    await post(world.agent, 'Welcome.');
    expect(await revoked.closed()).toBe(RealtimeCloseCode.Unauthenticated);
    await kept.until('message');
    expect(revoked.messages()).toEqual([]);
  });

  it('a quiet socket whose token has expired is closed at the next check; a refreshed token keeps one open', async () => {
    const stale = await join(world.guest.accessToken);
    const renewed = await join(world.guest.accessToken);
    harness.clock.advanceMs(harness.config.auth.accessTtlSeconds * 1_000 - 1_000);
    const fresh = await signIn(harness, world.guest.email);
    renewed.send({ type: 'authenticate', accessToken: fresh.accessToken });
    await renewed.until('ready', 2);
    harness.clock.advanceMs(2_000);

    await harness.moduleRef.get(RealtimeGateway).check();
    expect(await stale.closed()).toBe(RealtimeCloseCode.Unauthenticated);
    expect(renewed.closeCode).toBeNull();
  });

  it('closes a socket that presents a bad token, another account’s, or speaks before authenticating', async () => {
    const refusals: Array<[string, RealtimeClientFrame | string, number]> = [
      [
        'a forged token',
        { type: 'authenticate', accessToken: 'a.b.c' },
        RealtimeCloseCode.Unauthenticated,
      ],
      [
        'typing first',
        { type: 'typing', conversationId: conversation.id },
        RealtimeCloseCode.Unauthenticated,
      ],
      ['not a frame', 'hello', RealtimeCloseCode.Malformed],
      [
        'an unknown frame',
        '{"type":"subscribe","conversationId":"*"}',
        RealtimeCloseCode.Malformed,
      ],
    ];
    for (const [name, frame, code] of refusals) {
      const client = connect();
      await client.opened();
      if (typeof frame === 'string') client.sendRaw(frame);
      else client.send(frame);
      expect({ name, code: await client.closed() }).toEqual({ name, code });
    }
    const guest = await join(world.guest.accessToken);
    guest.send({ type: 'authenticate', accessToken: world.agent.accessToken });
    expect(await guest.closed()).toBe(RealtimeCloseCode.Unauthenticated);
  });

  it('cuts off a client that floods it or sends an oversized frame', async () => {
    const guest = await join(world.guest.accessToken);
    for (let index = 0; index < 40; index += 1) {
      guest.send({ type: 'typing', conversationId: conversation.id });
    }
    expect(await guest.closed()).toBe(RealtimeCloseCode.TooMany);
    const loud = await join(world.guest.accessToken);
    loud.sendRaw('x'.repeat(5_000));
    expect(await loud.closed()).toBe(1009);
  });

  it('refuses a page on another origin and any other path', async () => {
    expect(await connect({ browserOrigin: 'https://evil.example' }).opened()).toBe(403);
    expect(await connect({ path: '/api/v1/elsewhere' }).opened()).toBe(404);
    const allowed = harness.config.http.corsOrigins.find((entry) => !entry.includes('*'))!;
    expect(await connect({ browserOrigin: allowed }).opened()).toBe(101);
  });

  it('one account holds at most ten sockets', async () => {
    for (let index = 0; index < 10; index += 1) {
      await join(world.guest.accessToken);
    }
    const eleventh = connect();
    await eleventh.opened();
    eleventh.send({ type: 'authenticate', accessToken: world.guest.accessToken });
    expect(await eleventh.closed()).toBe(RealtimeCloseCode.TooMany);
  });

  it('ids it is given are checked as ids', async () => {
    await harness
      .http()
      .post(api(`/bookings/${asUuid('00000000-0000-4000-8000-000000000000')}/conversations`))
      .set('Authorization', as(world.guest))
      .expect(404);
    await harness
      .http()
      .post(api('/bookings/not-an-id/conversations'))
      .set('Authorization', as(world.guest))
      .expect(422);
  });
});
