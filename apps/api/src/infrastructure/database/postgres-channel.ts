import { Logger } from '@nestjs/common';
import { Client, type Notification } from 'pg';
import type { AppConfig } from '@/config/app-config';

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15_000;

export interface PostgresChannelOptions {
  readonly channel: string;
  /** Names the connection in `pg_stat_activity`. */
  readonly applicationName: string;
  readonly database: AppConfig['database'];
  readonly onPayload: (payload: string) => void;
  /** Called on each connection made: anything sent while not listening was missed. */
  readonly onListening: () => void;
}

/**
 * One connection listening on one Postgres notification channel, remade with
 * backoff when it drops. Notifications are wake-up calls, not a queue: what
 * was sent while nothing listened is gone, and `onListening` says so.
 *
 * Live tracking keeps a broker of its own (ADR-0009), whose behaviour INV-C's
 * evidence was recorded against.
 */
export class PostgresChannel {
  private readonly logger = new Logger(PostgresChannel.name);
  private client: Client | null = null;
  private stopping = false;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: PostgresChannelOptions) {}

  async start(): Promise<void> {
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    const { channel, database } = this.options;
    const client = new Client({
      connectionString: database.url,
      ssl: database.ssl ? { rejectUnauthorized: true } : undefined,
      application_name: this.options.applicationName,
    });
    client.on('notification', (message: Notification) => {
      if (message.channel === channel && message.payload) {
        this.options.onPayload(message.payload);
      }
    });
    client.on('error', (error) => {
      this.logger.warn(`Listening on ${channel} failed: ${error.message}`);
      this.dropped(client);
    });
    client.on('end', () => this.dropped(client));
    try {
      await client.connect();
      // A channel name is an identifier, so it cannot be a parameter. It is a constant.
      await client.query(`LISTEN ${client.escapeIdentifier(channel)}`);
    } catch (error) {
      this.logger.warn(
        `Could not listen on ${channel}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      await client.end().catch(() => undefined);
      this.scheduleReconnect();
      return;
    }
    if (this.stopping) {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.options.onListening();
  }

  private dropped(client: Client): void {
    if (this.client !== client) {
      return;
    }
    this.client = null;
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
}
