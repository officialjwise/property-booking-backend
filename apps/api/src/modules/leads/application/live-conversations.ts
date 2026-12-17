import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  asIsoDateTime,
  type RealtimeServerFrame,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { PostgresChannel } from '@/infrastructure/database/postgres-channel';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { LiveSessions } from '@/modules/identity/public';
import { activeMembersAmong } from '@/modules/organizations/public';
import type {
  ConversationEntity,
  ConversationMessageEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { conversationResource, loadConversation, sideOf } from './conversation.use-cases';
import {
  CONVERSATION_CHANNEL,
  parseConversationSignal,
  signalConversation,
  type ConversationSignal,
} from './conversation-signals';
import { participantScope } from './lead-support';

/** A connected person, as whatever holds the socket presents them. */
export interface LiveConnection {
  readonly userId: string;
  /** The newest access token the connection presented. Never logged. */
  readonly accessToken: string;
  send(frame: RealtimeServerFrame): void;
  /** The session behind the connection is no longer good. */
  endSession(): void;
}

/** A message as participants read it; the same shape the HTTP route serves. */
export type MessagePresenter = (
  message: ConversationMessageEntity,
) => Extract<RealtimeServerFrame, { type: 'message' }>['message'];

/**
 * Live chat between nodes (ADR-0011, MSG-004).
 *
 * A node that stores a message notifies every node inside the same
 * transaction, with ids alone. Each node then reads the message and decides,
 * for each connection it holds, from the database as it stands: the session
 * is authenticated again and the conversation's policy asked again. A member
 * removed, a session revoked or an account suspended a moment ago receives
 * nothing, whatever was true when the socket opened.
 */
@Injectable()
export class LiveConversations implements OnModuleDestroy {
  private readonly logger = new Logger(LiveConversations.name);
  private readonly connections = new Map<string, Set<LiveConnection>>();
  /** The work under way for each conversation, so its messages go out in order. */
  private readonly delivering = new Map<string, Promise<void>>();
  private channel: PostgresChannel | null = null;
  private present: MessagePresenter | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly sessions: LiveSessions,
  ) {}

  /** Begins listening. Called once, by a node that serves sockets. */
  async start(present: MessagePresenter): Promise<void> {
    this.present = present;
    this.channel = new PostgresChannel({
      channel: CONVERSATION_CHANNEL,
      applicationName: 'pmtp-conversation-channel',
      database: this.config.database,
      onPayload: (payload) => this.heard(payload),
      onListening: () => this.resync(),
    });
    await this.channel.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.stop();
    await Promise.all(this.delivering.values());
  }

  connectionsOf(userId: string): number {
    return this.connections.get(userId)?.size ?? 0;
  }

  /** Returns how to leave. */
  join(connection: LiveConnection): () => void {
    let set = this.connections.get(connection.userId);
    if (!set) {
      set = new Set();
      this.connections.set(connection.userId, set);
    }
    set.add(connection);
    return () => {
      const current = this.connections.get(connection.userId);
      current?.delete(connection);
      if (current?.size === 0) {
        this.connections.delete(connection.userId);
      }
    };
  }

  /** Tells the others in a conversation that `subject` is writing. Stores nothing. */
  async typing(subject: UserSubject, conversationId: string): Promise<void> {
    const manager = this.dataSource.manager;
    const { conversation } = await loadConversation(
      manager,
      this.authorization,
      subject,
      conversationId,
      Action.ConversationMessage,
    );
    await signalConversation(manager, {
      kind: 'typing',
      conversationId: conversation.id,
      userId: subject.userId,
    });
  }

  private heard(payload: string): void {
    const signal = parseConversationSignal(payload);
    if (!signal || this.connections.size === 0) {
      return;
    }
    const before = this.delivering.get(signal.conversationId) ?? Promise.resolve();
    const work = before
      .then(() => this.deliver(signal))
      .catch((error: unknown) => {
        // The clients will see the gap in the sequence, or be told to look.
        this.logger.warn(
          `Live delivery failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        this.resync();
      })
      .finally(() => {
        if (this.delivering.get(signal.conversationId) === work) {
          this.delivering.delete(signal.conversationId);
        }
      });
    this.delivering.set(signal.conversationId, work);
  }

  private async deliver(signal: ConversationSignal): Promise<void> {
    const manager = this.dataSource.manager;
    const conversation = await LeadTables.conversations.findOne(manager, participantScope(), {
      id: signal.conversationId,
    });
    if (!conversation) {
      return;
    }
    const frame = await this.frameOf(signal, conversation);
    if (!frame) {
      return;
    }
    const online = [...this.connections.keys()];
    const members = await activeMembersAmong(manager, conversation.organizationId, online);
    const candidates = online.filter(
      (userId) => userId === conversation.seekerUserId || members.has(userId),
    );
    for (const userId of candidates) {
      if (signal.kind === 'typing' && signal.userId === userId) {
        continue;
      }
      for (const connection of [...(this.connections.get(userId) ?? [])]) {
        const subject = await this.authenticated(connection);
        if (
          subject &&
          this.authorization.can(
            subject,
            Action.ConversationRead,
            conversationResource(conversation),
          )
        ) {
          connection.send(frame);
        }
      }
    }
  }

  private async frameOf(
    signal: ConversationSignal,
    conversation: ConversationEntity,
  ): Promise<RealtimeServerFrame | null> {
    if (signal.kind === 'typing') {
      return {
        type: 'typing',
        conversationId: conversation.id as Uuid,
        side: sideOf(signal.userId, conversation),
      };
    }
    const message = await LeadTables.messages.findOne(
      this.dataSource.manager,
      participantScope(conversation.organizationId),
      { id: signal.messageId, conversationId: conversation.id },
    );
    return message && this.present ? { type: 'message', message: this.present(message) } : null;
  }

  /** The connection's session as it stands now; ends the connection when it is over. */
  private async authenticated(connection: LiveConnection): Promise<UserSubject | null> {
    try {
      return (await this.sessions.open(connection.accessToken)).subject;
    } catch (error) {
      if (error instanceof AppError) {
        connection.endSession();
        return null;
      }
      throw error;
    }
  }

  private resync(): void {
    for (const set of this.connections.values()) {
      for (const connection of set) {
        connection.send({ type: 'resync' });
      }
    }
  }
}

export function readyFrame(expiresAt: Date): RealtimeServerFrame {
  return { type: 'ready', expiresAt: asIsoDateTime(expiresAt) };
}
