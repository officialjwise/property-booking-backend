import {
  ErrorCode,
  asIsoDateTime,
  type TrackingStreamEvent,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person } from '../support/organization-flows';
import {
  COORDINATE_TRACES,
  confirmedViewing,
  eventually,
  liveSession,
  reading,
  viewingWorld,
  type ViewingWorld,
} from '../support/viewing-flows';
import { startTwoNodes, type AppNode, type TwoNodes } from './two-nodes';

interface Followed {
  readonly status: number;
  readonly events: TrackingStreamEvent[];
  readonly ended: () => boolean;
  close(): void;
}

/** Opens a session's event stream on one node, collecting what it sends. */
async function follow(node: AppNode, sessionId: string, token: string): Promise<Followed> {
  const controller = new AbortController();
  const response = await fetch(node.url(`/tracking-sessions/${sessionId}/stream`), {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  const events: TrackingStreamEvent[] = [];
  let ended = response.status !== 200 || response.body === null;
  if (!ended && response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          buffer += value;
          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (data) {
              events.push(JSON.parse(data.slice('data: '.length)) as TrackingStreamEvent);
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Closed by the test.
      }
      ended = true;
    })();
  }
  return { status: response.status, events, ended: () => ended, close: () => controller.abort() };
}

/**
 * TRK-028 and INV-C7 on two processes of the built application: a stream
 * held on one node hears, through Postgres, of what was done on the other,
 * re-decides there on the state as it stands, and stops dead when the
 * session ends. Nothing either process writes to its output holds a position
 * (INV-C10).
 */
describe('live tracking across two nodes (TRK-028, INV-C)', () => {
  let harness: ApplicationHarness;
  let nodes: TwoNodes;
  let world: ViewingWorld;
  let sessionId: string;
  const streams: Followed[] = [];

  const now = () => asIsoDateTime(new Date());
  const send = (node: AppNode, token: string, body: unknown, path: string) =>
    fetch(node.url(path), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const watch = async (node: AppNode, token: string) => {
    const stream = await follow(node, sessionId, token);
    streams.push(stream);
    return stream;
  };

  beforeAll(async () => {
    // The nodes run on the system clock, so the fixtures are made at the real time.
    harness = await bootApplication(new Date().toISOString());
    await truncateAll(harness.dataSource);
    world = await viewingWorld(harness);
    const viewing = await confirmedViewing(harness, world);
    sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
    // Logging as loud as it goes, so a position written anywhere would be seen.
    nodes = await startTwoNodes({ LOG_LEVEL: 'trace' });
  });

  afterAll(async () => {
    for (const stream of streams) {
      stream.close();
    }
    await nodes?.stop();
    await harness?.close();
  });

  it('a position sent to node a reaches a stream held on node b at once, through Postgres', async () => {
    const onB = await watch(nodes.b, world.seeker.accessToken);
    expect(onB.status).toBe(200);
    await eventually(() => onB.events.length > 0, 5_000, 'the opening event');
    expect(onB.events[0]).toEqual({ type: 'unavailable', reason: 'no_position_yet' });

    const sent = await send(
      nodes.a,
      world.agent.accessToken,
      reading(harness, 1, { recordedAt: now() }),
      `/tracking-sessions/${sessionId}/samples`,
    );
    expect(sent.status).toBe(201);
    // Well inside the fifteen-second heartbeat: this came by notification.
    await eventually(
      () => onB.events.some((event) => event.type === 'position'),
      3_000,
      'the position on node b',
    );
  });

  it('a stranger is refused the stream on either node, as if it did not exist (INV-C6)', async () => {
    const stranger = await person(harness, 'stranger@public.test');
    for (const node of [nodes.a, nodes.b]) {
      const refused = await follow(node, sessionId, stranger.accessToken);
      expect(refused.status).toBe(404);
    }
  });

  it('revoking on node a ends the stream on node b at once, and a reconnect to either node is told it ended (INV-C1, INV-C7)', async () => {
    const onB = await watch(nodes.b, world.seeker.accessToken);
    await eventually(
      () => onB.events.some((event) => event.type === 'position'),
      5_000,
      'the position',
    );
    const revoked = await send(
      nodes.a,
      world.agent.accessToken,
      {},
      `/tracking-sessions/${sessionId}/revocations`,
    );
    expect(revoked.status).toBe(201);
    await eventually(() => onB.ended(), 3_000, 'the stream on node b to close');
    expect(onB.events.at(-1)).toEqual({ type: 'terminated', cause: 'consent_revoked' });
    const positions = onB.events.filter((event) => event.type === 'position').length;

    const late = await send(
      nodes.b,
      world.agent.accessToken,
      reading(harness, 2, { recordedAt: now() }),
      `/tracking-sessions/${sessionId}/samples`,
    );
    expect(late.status).toBe(410);
    expect(((await late.json()) as { error: { code: string } }).error.code).toBe(
      ErrorCode.TRACKING_SESSION_TERMINATED,
    );
    for (const node of [nodes.a, nodes.b]) {
      const again = await watch(node, world.seeker.accessToken);
      await eventually(() => again.ended(), 3_000, `the reconnect to node ${node.name} to close`);
      expect(again.events).toEqual([{ type: 'terminated', cause: 'consent_revoked' }]);
    }
    expect(onB.events.filter((event) => event.type === 'position')).toHaveLength(positions);
  });

  it('INV-C10: neither node wrote a position to its output', () => {
    const output = nodes.a.output() + nodes.b.output();
    // The logs did see the requests that carried positions.
    expect(output).toContain(`/tracking-sessions/${sessionId}/samples`);
    for (const trace of COORDINATE_TRACES) {
      expect(output.includes(trace), `a node logged ${trace}`).toBe(false);
    }
  });
});
