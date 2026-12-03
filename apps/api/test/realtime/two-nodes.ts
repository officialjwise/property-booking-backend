import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { API_BASE_PATH, HealthStatus } from '@officialjwise/property-booking-contracts';

/**
 * Two instances of the built application, each its own operating-system
 * process, sharing the test database and Redis exactly as two containers
 * behind a load balancer share them.
 *
 * Processes rather than two Nest applications inside the test process,
 * because a shared heap would let in-memory state pass between the "nodes"
 * and a test could pass that production fails. Here, anything that reaches
 * one node from the other went through Postgres or Redis. And `dist/main.js`
 * rather than the sources, so what is tested is the artifact that ships.
 */
const API_DIRECTORY = resolve(__dirname, '../..');
const MAIN = resolve(API_DIRECTORY, 'dist/main.js');
const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

export interface AppNode {
  readonly name: string;
  /** `http://127.0.0.1:<port>`, without the API base path. */
  readonly origin: string;
  /** An absolute URL for a path under the API base path, such as `/me`. */
  url(path: string): string;
  /** Everything the process has written to stdout and stderr so far. */
  output(): string;
  stop(): Promise<void>;
}

export interface TwoNodes {
  readonly a: AppNode;
  readonly b: AppNode;
  stop(): Promise<void>;
}

/**
 * Starts two nodes and resolves once both answer `/health/ready` with every
 * dependency healthy. `env` is applied on top of the test environment this
 * process already runs with, to both nodes.
 */
export async function startTwoNodes(env: Readonly<Record<string, string>> = {}): Promise<TwoNodes> {
  if (!existsSync(MAIN)) {
    throw new Error(`${MAIN} does not exist. Build first: pnpm --filter @pmtp/api build`);
  }
  const [a, b] = await Promise.all([startNode('a', env), startNode('b', env)]);
  return {
    a,
    b,
    stop: async () => {
      await Promise.all([a.stop(), b.stop()]);
    },
  };
}

async function startNode(name: string, env: Readonly<Record<string, string>>): Promise<AppNode> {
  const port = await freePort();
  const child = spawn(process.execPath, [MAIN], {
    cwd: API_DIRECTORY,
    env: { ...process.env, ...env, PORT: String(port), APP_ROLE: 'api' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks: string[] = [];
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => chunks.push(chunk));
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => chunks.push(chunk));

  // A test process that dies must not leave servers holding ports behind it.
  const killOnExit = (): void => {
    child.kill('SIGKILL');
  };
  process.once('exit', killOnExit);

  const origin = `http://127.0.0.1:${port}`;
  const node: AppNode = {
    name,
    origin,
    url: (path) => `${origin}${API_BASE_PATH}${path}`,
    output: () => chunks.join(''),
    stop: async () => {
      process.removeListener('exit', killOnExit);
      await stopProcess(child);
    },
  };

  try {
    await waitUntilReady(node, child);
  } catch (error) {
    await node.stop();
    throw error;
  }
  return node;
}

async function waitUntilReady(node: AppNode, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let last = 'no answer yet';
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Node ${node.name} exited (${child.exitCode ?? child.signalCode}) before it was ready:\n${node.output()}`,
      );
    }
    try {
      const response = await fetch(node.url('/health/ready'));
      const body = (await response.json()) as { status?: string };
      if (response.status === 200 && body.status === HealthStatus.Ok) {
        return;
      }
      last = `${response.status} ${JSON.stringify(body)}`;
    } catch (error) {
      last = String(error);
    }
    await new Promise((resolvePause) => setTimeout(resolvePause, 200));
  }
  throw new Error(
    `Node ${node.name} was not ready within ${READY_TIMEOUT_MS} ms (${last}):\n${node.output()}`,
  );
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

/** A port nothing is listening on, chosen by the operating system. */
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Could not determine a free port'));
        return;
      }
      server.close(() => resolvePort(address.port));
    });
  });
}
