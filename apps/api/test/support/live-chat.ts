import {
  REALTIME_PATH,
  type RealtimeClientFrame,
  type RealtimeServerFrame,
} from '@officialjwise/property-booking-contracts';
import { WebSocket } from 'ws';
import { eventually } from './viewing-flows';

/** A live chat client, collecting what the server sends it. */
export class ChatClient {
  readonly frames: RealtimeServerFrame[] = [];
  closeCode: number | null = null;
  private readonly ws: WebSocket;

  /** `origin` is `ws://host:port`. `browserOrigin` is what a browser would name itself as. */
  constructor(
    origin: string,
    options: { readonly path?: string; readonly browserOrigin?: string } = {},
  ) {
    this.ws = new WebSocket(`${origin}${options.path ?? REALTIME_PATH}`, {
      ...(options.browserOrigin === undefined ? {} : { origin: options.browserOrigin }),
    });
    this.ws.on('message', (data) =>
      this.frames.push(JSON.parse((data as Buffer).toString('utf8')) as RealtimeServerFrame),
    );
    this.ws.on('close', (code) => {
      this.closeCode = code;
    });
    // A refused upgrade is an error event, then a close; `opened` reports it.
    this.ws.on('error', () => undefined);
  }

  /** The status a refused upgrade was answered with, or 101 once open. */
  opened(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve(101));
      this.ws.once('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0);
        this.ws.terminate();
      });
      this.ws.once('close', () => reject(new Error('The socket closed before it opened')));
    });
  }

  send(frame: RealtimeClientFrame): void {
    this.ws.send(JSON.stringify(frame));
  }

  sendRaw(data: string | Buffer): void {
    this.ws.send(data);
  }

  messages(): string[] {
    return this.frames.flatMap((frame) => (frame.type === 'message' ? [frame.message.body] : []));
  }

  async until(type: RealtimeServerFrame['type'], count = 1): Promise<void> {
    await eventually(
      () => this.frames.filter((frame) => frame.type === type).length >= count,
      5_000,
      `${count} ${type} frame(s)`,
    );
  }

  async closed(): Promise<number> {
    await eventually(() => this.closeCode !== null, 5_000, 'the socket to close');
    return this.closeCode!;
  }

  close(): void {
    this.ws.terminate();
  }
}

/** Opens a socket and authenticates it. */
export async function chatAs(origin: string, accessToken: string): Promise<ChatClient> {
  const client = new ChatClient(origin);
  await client.opened();
  client.send({ type: 'authenticate', accessToken });
  await client.until('ready');
  return client;
}
