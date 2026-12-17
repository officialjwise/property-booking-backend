import type { ConversationView } from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { chatAs, type ChatClient } from '../support/live-chat';
import type { Person } from '../support/organization-flows';
import { localDay, requestStay, stayWorld, type StayWorld } from '../support/stay-flows';
import { startTwoNodes, type AppNode, type TwoNodes } from './two-nodes';

const SECRET_WORDS = 'the-blue-gate-beside-the-chapel';

/**
 * MSG-004 on two processes of the built application: a socket held on one
 * node hears, through Postgres, of a message stored by the other, in order,
 * and neither process writes a word of it, or a token, to its output.
 */
describe('live chat across two nodes (ADR-0011, MSG-004)', () => {
  let harness: ApplicationHarness;
  let nodes: TwoNodes;
  let world: StayWorld;
  let conversationId: string;
  const clients: ChatClient[] = [];

  const join = async (node: AppNode, who: Person) => {
    const client = await chatAs(node.origin.replace('http', 'ws'), who.accessToken);
    clients.push(client);
    return client;
  };
  const post = async (node: AppNode, who: Person, path: string, body: object) => {
    const response = await fetch(node.url(path), {
      method: 'POST',
      headers: { authorization: `Bearer ${who.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    return response.json();
  };

  beforeAll(async () => {
    // The nodes run on the system clock, so the fixtures are made at the real time.
    harness = await bootApplication(new Date().toISOString());
    await truncateAll(harness.dataSource);
    world = await stayWorld(harness);
    const booking = await requestStay(
      harness,
      await world.guest.subject(),
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
    nodes = await startTwoNodes({ LOG_LEVEL: 'trace' });
    const opened = (await post(
      nodes.a,
      world.guest,
      `/bookings/${booking.booking.id}/conversations`,
      {},
    )) as ConversationView;
    conversationId = opened.id;
  });

  afterAll(async () => {
    for (const client of clients) {
      client.close();
    }
    await nodes?.stop();
    await harness?.close();
  });

  it('messages stored by either node reach the sockets on both, once each and in order', async () => {
    const guestOnA = await join(nodes.a, world.guest);
    const hostOnB = await join(nodes.b, world.agent);
    const bodies = Array.from({ length: 10 }, (_, index) => `${SECRET_WORDS} ${index}`);
    for (const [index, body] of bodies.entries()) {
      const even = index % 2 === 0;
      await post(
        even ? nodes.a : nodes.b,
        even ? world.guest : world.agent,
        `/conversations/${conversationId}/messages`,
        { body },
      );
    }
    await guestOnA.until('message', 10);
    await hostOnB.until('message', 10);
    expect(guestOnA.messages()).toEqual(bodies);
    expect(hostOnB.messages()).toEqual(bodies);
  });

  it('typing on one node shows on the other', async () => {
    const guestOnB = await join(nodes.b, world.guest);
    const hostOnA = await join(nodes.a, world.agent);
    guestOnB.sendRaw(JSON.stringify({ type: 'typing', conversationId }));
    await hostOnA.until('typing');
  });

  it('stopping a node closes its sockets at once, saying it is going away', async () => {
    const client = await join(nodes.a, world.guest);
    const started = Date.now();
    await nodes.a.stop();
    expect(await client.closed()).toBe(1001);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('neither node wrote a message or a token to its output', () => {
    const output = nodes.a.output() + nodes.b.output();
    // The logs did see the requests that carried them.
    expect(output).toContain(`/conversations/${conversationId}/messages`);
    expect(output).not.toContain(SECRET_WORDS);
    expect(output).not.toContain(world.guest.accessToken);
    expect(output).not.toContain(world.agent.accessToken);
  });
});
