import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Client, type Notification } from 'pg';
import type { EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';

/** The one channel every node listens on. */
export const TRACKING_CHANNEL = 'pmtp_tracking';

/**
 * What happened to a session, and nothing else: no position, no account, no
 * reason. A listener re-reads the session and decides for itself (TRK-025).
 */
export type TrackingSignal = 'sample' | 'changed' | 'ended' | 'resync';

type Listener = (signal: TrackingSignal) => void;

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15_000;

/**
 * Carries "something changed on session X" between nodes (ADR-0009).
 *
 * A node that records a sample or ends a session calls `signal()` inside the
 * transaction that did it; Postgres delivers the notification to every
 * listening node only once that transaction commits, so no node hears of a
 * change that rolled back, and none hears of it before it is visible. The
 * payload is the session id and a word: a position never travels this way,
 * and a node that hears of one re-reads and re-authorizes against the
 * database before it sends anything to anyone.
 *
 * Postgres rather than Redis because the database is already the one thing
 * every node shares and the source of truth the stream re-reads; Redis is
 * never a source of truth here. A dropped connection is reconnected with
 * backoff, and every open stream is told to re-read on reconnect, so a
 * notification missed meanwhile costs a moment's delay, never a stale or
 * unauthorized delivery. Streams also re-read on a heartbeat.
 */
@Injectable()
export class TrackingBroker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrackingBroker.name);
  private readonly listeners = new Map<string, Set<Listener>>();
  private client: Client | null = null;
  private stopping = false;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async onModuleInit(): Promise<void> {
    // Only a node that serves streams listens; a worker only signals.
    if (!this.config.features.liveTracking || this.config.role === 'worker') {
      return;
    }
    await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  /** Whether this node is listening now. */
  get listening(): boolean {
    return this.client !== null;
  }

  /**
   * Tells every node that the session changed, once the caller's
   * transaction commits. Nothing but the id and the word is sent.
   */
  async signal(manager: EntityManager, sessionId: string, signal: TrackingSignal): Promise<void> {
    await manager.query(`SELECT pg_notify($1, $2)`, [
      TRACKING_CHANNEL,
      JSON.stringify({ sessionId, signal }),
    ]);
  }

  /** Calls `listener` whenever the session changes. Returns how to stop. */
  subscribe(sessionId: string, listener: Listener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(sessionId);
      current?.delete(listener);
      if (current?.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  private async connect(): Promise<void> {
    const client = new Client({
      connectionString: this.config.database.url,
      ssl: this.config.database.ssl ? { rejectUnauthorized: true } : undefined,
      application_name: 'pmtp-tracking-broker',
    });
    client.on('notification', (message) => this.deliver(message));
    client.on('error', (error) => {
      this.logger.warn(`Tracking broker connection failed: ${error.message}`);
      this.dropped(client);
    });
    client.on('end', () => this.dropped(client));
    try {
      await client.connect();
      await client.query(`LISTEN ${TRACKING_CHANNEL}`);
    } catch (error) {
      this.logger.warn(
        `Tracking broker could not listen: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      await client.end().catch(() => undefined);
      this.scheduleReconnect();
      return;
    }
    this.client = client;
    this.reconnectDelay = RECONNECT_MIN_MS;
    // Anything missed while not listening is re-read now.
    this.broadcast('resync');
  }

  private dropped(client: Client): void {
    if (this.client !== client) {
      return;
    }
    this.client = null;
    client.removeAllListeners('notification');
    void client.end().catch(() => undefined);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) {
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private deliver(message: Notification): void {
    if (message.channel !== TRACKING_CHANNEL || !message.payload) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.payload);
    } catch {
      return;
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('sessionId' in parsed) ||
      !('signal' in parsed) ||
      typeof parsed.sessionId !== 'string' ||
      !isSignal(parsed.signal)
    ) {
      return;
    }
    const signal = parsed.signal;
    for (const listener of this.listeners.get(parsed.sessionId) ?? []) {
      listener(signal);
    }
  }

  private broadcast(signal: TrackingSignal): void {
    for (const set of this.listeners.values()) {
      for (const listener of set) {
        listener(signal);
      }
    }
  }
}

function isSignal(value: unknown): value is TrackingSignal {
  return value === 'sample' || value === 'changed' || value === 'ended' || value === 'resync';
}
