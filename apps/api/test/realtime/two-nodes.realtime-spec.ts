import {
  HealthStatus,
  type AuthTokensResponse,
  type ReadinessResponse,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { createActiveUser, PASSWORD } from '../support/identity-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { startTwoNodes, type TwoNodes } from './two-nodes';

/**
 * The harness every realtime test stands on: two processes of the built
 * application sharing one database and one Redis. If this fails, nothing a
 * realtime test says about "the other node" can be believed.
 */
describe('two application nodes sharing Postgres and Redis', () => {
  let harness: ApplicationHarness;
  let nodes: TwoNodes;

  beforeAll(async () => {
    // The nodes run on the system clock, so fixtures made here must be
    // current by it: the harness's fixed clock starts at the real time.
    harness = await bootApplication(new Date().toISOString());
    await truncateAll(harness.dataSource);
    nodes = await startTwoNodes();
  });

  afterAll(async () => {
    await nodes?.stop();
    await harness?.close();
  });

  it('runs the built artifact twice, each reporting its database and Redis healthy', async () => {
    for (const node of [nodes.a, nodes.b]) {
      const response = await fetch(node.url('/health/ready'));
      expect(response.status).toBe(200);
      const body = (await response.json()) as ReadinessResponse;
      expect(body.status).toBe(HealthStatus.Ok);
      expect(body.dependencies.map((dependency) => dependency.status)).not.toContain(
        HealthStatus.Down,
      );
    }
  });

  it('serves a session made on one node from the other, and honours a sign-out at once', async () => {
    const email = 'two.nodes@example.test';
    await createActiveUser(harness, email);

    const signIn = await fetch(nodes.a.url('/auth/sessions'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signIn.status).toBe(201);
    const { accessToken } = (await signIn.json()) as AuthTokensResponse;
    const authorization = { authorization: `Bearer ${accessToken}` };

    expect((await fetch(nodes.b.url('/me'), { headers: authorization })).status).toBe(200);

    const signOut = await fetch(nodes.a.url('/me/sessions/current'), {
      method: 'DELETE',
      headers: authorization,
    });
    expect(signOut.status).toBe(204);

    expect((await fetch(nodes.b.url('/me'), { headers: authorization })).status).toBe(401);
  });
});
