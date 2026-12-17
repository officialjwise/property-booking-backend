import type { Duplex } from 'node:stream';
import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  ErrorCode,
  REALTIME_PATH,
  RealtimeCloseCode,
  type RealtimeServerFrame,
} from '@officialjwise/property-booking-contracts';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { parseCorsOrigin, type CorsOrigin } from '@/config/cors-origins';
import { LiveSessions } from '@/modules/identity/public';
import {
  LiveConversations,
  readyFrame,
  type LiveConnection,
} from '../application/live-conversations';
import { parseClientFrame } from '../domain/realtime-frames';
import { presentMessage } from './presenters';

/** Long enough for a slow phone; short enough that a silent socket costs little. */
const AUTHENTICATION_TIMEOUT_MS = 10_000;
/** How often a socket is pinged and its session checked again. */
const HEARTBEAT_MS = 30_000;
/** An access token is under a kilobyte; nothing else a client sends is larger. */
const MAX_FRAME_BYTES = 4_096;
const MAX_CONNECTIONS_PER_ACCOUNT = 10;
const MAX_UNAUTHENTICATED = 500;
/** At most this many frames from one socket in one window. */
const FRAME_LIMIT = 30;
const FRAME_WINDOW_MS = 10_000;
/** One signal of typing in a conversation per socket in this time; the rest are dropped. */
const TYPING_INTERVAL_MS = 2_000;
/** A client that cannot keep up is cut off rather than buffered for without end. */
const MAX_BUFFERED_BYTES = 1_048_576;
const CLOSE_GRACE_MS = 1_000;
const GOING_AWAY = 1001;

type UpgradeRequest = Parameters<WebSocketServer['handleUpgrade']>[0];

/** The one thing asked of the HTTP server the API already runs. */
interface UpgradeSource {
  on(
    event: 'upgrade',
    listener: (request: UpgradeRequest, socket: Duplex, head: Buffer) => void,
  ): unknown;
}

/**
 * The WebSocket at `/api/v1/realtime` (ADR-0011): holds sockets and nothing
 * else. What is delivered, and to whom, is `LiveConversations`'s decision.
 *
 * The token arrives in the first frame, never in the URL, where a proxy would
 * log it. No cookie authenticates a socket, so a page on another site has
 * nothing to ride on; the browser's origin is still held to `CORS_ORIGINS`,
 * as it is for every request.
 */
@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly origins: readonly CorsOrigin[];
  private readonly sockets = new Set<RealtimeSocket>();
  private server: WebSocketServer | null = null;
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly host: HttpAdapterHost,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: LiveSessions,
    private readonly live: LiveConversations,
  ) {
    this.origins = config.http.corsOrigins.map(parseCorsOrigin);
  }

  async onApplicationBootstrap(): Promise<void> {
    const http = this.host.httpAdapter?.getHttpServer() as UpgradeSource | undefined;
    // A worker serves nobody, and a module graph built without HTTP has no server.
    if (this.config.role === 'worker' || !http) {
      return;
    }
    this.server = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_FRAME_BYTES,
      perMessageDeflate: false,
      clientTracking: false,
    });
    http.on('upgrade', (request: UpgradeRequest, socket: Duplex, head: Buffer) =>
      this.upgrade(request, socket, head),
    );
    this.heartbeat = setInterval(() => void this.check(), HEARTBEAT_MS);
    this.heartbeat.unref();
    await this.live.start(presentMessage);
  }

  /** Closes every socket before the HTTP server waits for its connections to end. */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
    }
    await Promise.all([...this.sockets].map((socket) => socket.shutDown()));
  }

  /** Pings every socket, drops the silent ones and ends those whose session is over. */
  async check(): Promise<void> {
    for (const socket of [...this.sockets]) {
      await socket.check();
    }
  }

  private upgrade(request: UpgradeRequest, socket: Duplex, head: Buffer): void {
    // Nothing listens for errors on the raw socket until it becomes a WebSocket.
    const ignore = (): void => undefined;
    socket.on('error', ignore);
    if (request.url?.split('?')[0] !== REALTIME_PATH) {
      refuse(socket, 404, 'Not Found');
      return;
    }
    if (!this.allows(request.headers.origin)) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    const waiting = [...this.sockets].filter((held) => !held.authenticated).length;
    if (waiting >= MAX_UNAUTHENTICATED) {
      refuse(socket, 503, 'Service Unavailable');
      return;
    }
    this.server!.handleUpgrade(request, socket, head, (ws) => {
      socket.off('error', ignore);
      const held: RealtimeSocket = new RealtimeSocket(
        ws,
        this.sessions,
        this.live,
        this.clock,
        this.logger,
        () => this.sockets.delete(held),
      );
      this.sockets.add(held);
    });
  }

  /** A browser always names its origin; a client that is not one names none. */
  private allows(origin: string | undefined): boolean {
    return (
      origin === undefined ||
      this.origins.some((allowed) =>
        typeof allowed === 'string' ? allowed === origin : allowed.test(origin),
      )
    );
  }
}

/** One socket: who is on it, until when, and what it may still send. */
class RealtimeSocket implements LiveConnection {
  userId = '';
  accessToken = '';
  private leave: (() => void) | null = null;
  private expiry: NodeJS.Timeout | null = null;
  private readonly deadline: NodeJS.Timeout;
  private alive = true;
  private frames = 0;
  private windowStartedAt = Date.now();
  private readonly typedAt = new Map<string, number>();
  /** Frames are handled one at a time, in the order they came. */
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly ws: WebSocket,
    private readonly sessions: LiveSessions,
    private readonly live: LiveConversations,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly onClosed: () => void,
  ) {
    this.deadline = setTimeout(
      () => this.close(RealtimeCloseCode.AuthenticationTimeout, 'authenticate first'),
      AUTHENTICATION_TIMEOUT_MS,
    );
    ws.on('message', (data, isBinary) => this.received(data, isBinary));
    ws.on('pong', () => {
      this.alive = true;
    });
    ws.on('close', () => this.closed());
    // A protocol violation, or a connection reset: ws closes the socket itself.
    ws.on('error', () => undefined);
  }

  get authenticated(): boolean {
    return this.leave !== null;
  }

  send(frame: RealtimeServerFrame): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.terminate();
      return;
    }
    this.ws.send(JSON.stringify(frame));
  }

  endSession(): void {
    this.close(RealtimeCloseCode.Unauthenticated, 'the session has ended');
  }

  async check(): Promise<void> {
    if (!this.alive) {
      this.ws.terminate();
      return;
    }
    this.alive = false;
    this.ws.ping();
    if (!this.authenticated) {
      return;
    }
    try {
      await this.sessions.open(this.accessToken);
    } catch (error) {
      // A database that is briefly away ends nobody's session.
      if (error instanceof AppError) {
        this.endSession();
      }
    }
  }

  async shutDown(): Promise<void> {
    const ended = new Promise<void>((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      this.ws.once('close', () => resolve());
    });
    this.close(GOING_AWAY, 'restarting');
    await ended;
  }

  private received(data: RawData, isBinary: boolean): void {
    const now = Date.now();
    if (now - this.windowStartedAt >= FRAME_WINDOW_MS) {
      this.windowStartedAt = now;
      this.frames = 0;
    }
    this.frames += 1;
    if (this.frames > FRAME_LIMIT) {
      this.close(RealtimeCloseCode.TooMany, 'too many frames');
      return;
    }
    // `ws` hands over one Buffer for each message unless told otherwise.
    const text = isBinary ? null : (data as Buffer).toString('utf8');
    this.work = this.work
      .then(() => this.handle(text))
      .catch((error: unknown) => {
        this.logger.warn(
          `A live chat frame failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        this.send({ type: 'error', code: ErrorCode.INTERNAL_ERROR });
      });
  }

  private async handle(text: string | null): Promise<void> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const frame = text === null ? null : parseClientFrame(text);
    if (!frame) {
      this.close(RealtimeCloseCode.Malformed, 'not a frame this server knows');
      return;
    }
    if (frame.type === 'authenticate') {
      await this.authenticate(frame.accessToken);
      return;
    }
    if (!this.authenticated) {
      this.close(RealtimeCloseCode.Unauthenticated, 'authenticate first');
      return;
    }
    await this.typing(frame.conversationId);
  }

  private async authenticate(accessToken: string): Promise<void> {
    let session: Awaited<ReturnType<LiveSessions['open']>>;
    try {
      session = await this.sessions.open(accessToken);
    } catch (error) {
      if (!(error instanceof AppError)) {
        throw error;
      }
      this.close(RealtimeCloseCode.Unauthenticated, 'the token was refused');
      return;
    }
    // The client may have gone while the token was checked.
    if (this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const { subject, expiresAt } = session;
    if (this.authenticated && subject.userId !== this.userId) {
      this.close(RealtimeCloseCode.Unauthenticated, 'a socket belongs to one account');
      return;
    }
    if (!this.authenticated) {
      if (this.live.connectionsOf(subject.userId) >= MAX_CONNECTIONS_PER_ACCOUNT) {
        this.close(RealtimeCloseCode.TooMany, 'too many sockets for this account');
        return;
      }
      this.userId = subject.userId;
      clearTimeout(this.deadline);
    }
    this.accessToken = accessToken;
    if (this.expiry) {
      clearTimeout(this.expiry);
    }
    this.expiry = setTimeout(
      () => this.endSession(),
      Math.max(0, expiresAt.getTime() - this.clock.nowMs()),
    );
    this.expiry.unref();
    this.leave ??= this.live.join(this);
    this.send(readyFrame(expiresAt));
  }

  private async typing(conversationId: string): Promise<void> {
    const now = Date.now();
    if (now - (this.typedAt.get(conversationId) ?? 0) < TYPING_INTERVAL_MS) {
      return;
    }
    // Only the recent entries matter, so the map never grows past one window's frames.
    for (const [id, at] of this.typedAt) {
      if (now - at >= TYPING_INTERVAL_MS) {
        this.typedAt.delete(id);
      }
    }
    this.typedAt.set(conversationId, now);
    try {
      const { subject } = await this.sessions.open(this.accessToken);
      await this.live.typing(subject, conversationId);
    } catch (error) {
      if (!(error instanceof AppError)) {
        throw error;
      }
      if (error.code === ErrorCode.UNAUTHENTICATED || error.code === ErrorCode.TOKEN_EXPIRED) {
        this.endSession();
        return;
      }
      this.send({ type: 'error', code: error.code });
    }
  }

  private close(code: number, reason: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    // Nothing more is delivered from this moment, whenever the client answers.
    this.leave?.();
    this.ws.close(code, reason);
    setTimeout(() => this.ws.terminate(), CLOSE_GRACE_MS).unref();
  }

  private closed(): void {
    clearTimeout(this.deadline);
    if (this.expiry) {
      clearTimeout(this.expiry);
    }
    this.leave?.();
    this.accessToken = '';
    this.onClosed();
  }
}

function refuse(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
