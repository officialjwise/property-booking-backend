import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ConversationContext,
  NotificationKind,
  ContactTextPolicy,
  ConversationSide,
  type ContactTextCheck,
  type ConversationMessagesQuery,
  type CursorPage,
  type ConversationsQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { BookingDirectory } from '@/modules/bookings/public';
import { AccountDirectory } from '@/modules/identity/public';
import { ListingDirectory } from '@/modules/listings/public';
import { readNotificationsAbout } from '@/modules/notifications/public';
import { OrganizationQueries, withCurrentMemberships } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { decodeSequenceCursor, encodeSequenceCursor } from '../domain/sequence-cursor';
import type {
  ConversationEntity,
  ConversationMessageEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { CONVERSATION_MESSAGE_SENT } from './conversation-notifications';
import { appendMessage, latestMessages, markRead, unreadCounts } from './conversation-support';
import { ContactPolicies, participantScope } from './lead-support';

export interface ConversationRecord {
  readonly conversation: ConversationEntity;
  readonly listingTitle: string;
  readonly side: ConversationSide;
  readonly counterpartName: string | null;
  readonly unreadCount: number;
  readonly latest: ConversationMessageEntity | null;
}

export function conversationResource(
  conversation: Pick<ConversationEntity, 'organizationId' | 'seekerUserId'>,
) {
  return {
    type: 'conversation' as const,
    organizationId: conversation.organizationId,
    seekerUserId: conversation.seekerUserId,
  };
}

/** Which side of the conversation the person speaks for. */
export function sideOf(
  userId: string,
  conversation: Pick<ConversationEntity, 'seekerUserId'>,
): ConversationSide {
  return userId === conversation.seekerUserId
    ? ConversationSide.Seeker
    : ConversationSide.Organization;
}

export async function loadConversation(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  conversationId: string,
  action: typeof Action.ConversationRead | typeof Action.ConversationMessage,
): Promise<{ conversation: ConversationEntity; actor: UserSubject }> {
  const conversation = await LeadTables.conversations.findOne(manager, participantScope(), {
    id: conversationId,
  });
  if (!conversation) {
    throw notFound('Conversation');
  }
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, conversationResource(conversation));
  return { conversation, actor };
}

/** Conversations as one participant sees them: the other side's name, the latest words, what is unread. */
@Injectable()
export class ConversationReader {
  constructor(
    private readonly listings: ListingDirectory,
    private readonly organizations: OrganizationQueries,
    private readonly accounts: AccountDirectory,
  ) {}

  /** The caller has already been authorized for every one of `conversations`. */
  async records(
    manager: EntityManager,
    conversations: readonly ConversationEntity[],
    readerId: string,
  ): Promise<ConversationRecord[]> {
    const titles = await this.listings.titlesOf(
      manager,
      conversations.map((conversation) => conversation.listingId),
    );
    const unread = await unreadCounts(manager, conversations, readerId);
    const latest = await latestMessages(manager, conversations);
    const seekers = await this.accounts.displayNamesOf(
      manager,
      conversations
        .filter((conversation) => conversation.seekerUserId !== readerId)
        .map((conversation) => conversation.seekerUserId),
    );
    const organizations = new Map<string, string | null>();
    for (const conversation of conversations) {
      if (
        conversation.seekerUserId === readerId &&
        !organizations.has(conversation.organizationId)
      ) {
        const standing = await this.organizations.standingOf(manager, conversation.organizationId);
        organizations.set(conversation.organizationId, standing?.displayName ?? null);
      }
    }
    return conversations.map((conversation) => {
      const side = sideOf(readerId, conversation);
      return {
        conversation,
        listingTitle: titles.get(conversation.listingId) ?? '',
        side,
        counterpartName:
          (side === ConversationSide.Seeker
            ? organizations.get(conversation.organizationId)
            : seekers.get(conversation.seekerUserId)) ?? null,
        unreadCount: unread.get(conversation.id) ?? 0,
        latest: latest.get(conversation.id) ?? null,
      };
    });
  }

  async record(
    manager: EntityManager,
    conversation: ConversationEntity,
    readerId: string,
  ): Promise<ConversationRecord> {
    const [record] = await this.records(manager, [conversation], readerId);
    return record!;
  }
}

/** `GET /conversations/{conversationId}`. MSG-001, MSG-002, MSG-005. */
@Injectable()
export class GetConversationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly reader: ConversationReader,
  ) {}

  async execute(subject: UserSubject, conversationId: string): Promise<ConversationRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { conversation, actor } = await loadConversation(
        manager,
        this.authorization,
        subject,
        conversationId,
        Action.ConversationRead,
      );
      return this.reader.record(manager, conversation, actor.userId);
    });
  }
}

/**
 * `POST /bookings/{bookingId}/conversations`. MSG-001, MSG-002.
 *
 * The conversation about a booking, opened by whichever side asks first:
 * the guest, or a member who keeps the calendar of the organization that
 * listed the stay. A booking has one, so asking again answers with it. Its
 * two sides come from the booking and nobody can be added. Opening sends
 * nothing: until somebody writes, it is in nobody's inbox.
 */
@Injectable()
export class OpenBookingConversationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly bookings: BookingDirectory,
    private readonly reader: ConversationReader,
  ) {}

  async execute(subject: UserSubject, bookingId: string): Promise<ConversationRecord> {
    return this.dataSource.transaction(async (manager) => {
      const booking = await this.bookings.facts(manager, bookingId);
      if (!booking) {
        throw notFound('Booking');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.BookingConversationOpen, {
        type: 'booking',
        organizationId: booking.organizationId,
        hostOrganizationId: booking.hostOrganizationId,
        guestUserId: booking.guestUserId,
      });
      // Both sides asking at once queue here, and the second finds the first's.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `booking-conversation:${booking.id}`,
      ]);
      const scope = OrganizationScope.forSystem('event-reaction', [booking.organizationId]);
      const conversation =
        (await LeadTables.conversations.findOne(manager, scope, { bookingId: booking.id })) ??
        (await LeadTables.conversations.insert(manager, scope, {
          id: randomUUID(),
          organizationId: booking.organizationId,
          leadId: null,
          bookingId: booking.id,
          listingId: booking.listingId,
          seekerUserId: booking.guestUserId,
          messageCount: 0,
          lastMessageAt: null,
          createdAt: this.clock.now(),
        }));
      return this.reader.record(manager, conversation, actor.userId);
    });
  }
}

/**
 * A conversation `conversation` holding a message from the other side that
 * `:unreadReader` has not read: `unreadCounts`'s rule, as a condition, so the
 * `unread` filter and the count a row shows always agree.
 */
export const UNREAD_BY_READER = `EXISTS (
  SELECT 1 FROM conversation_messages unread_message
   WHERE unread_message.conversation_id = conversation.id
     AND unread_message.side <> CASE WHEN conversation.seeker_user_id = :unreadReader
                                     THEN 'seeker' ELSE 'organization' END
     AND unread_message.sequence > coalesce((
           SELECT marker.last_read_sequence FROM conversation_read_markers marker
            WHERE marker.conversation_id = conversation.id AND marker.user_id = :unreadReader), 0))`;

/** One page of an inbox: conversations somebody has written in, latest message first. */
async function inboxPage(
  manager: EntityManager,
  reader: ConversationReader,
  scope: OrganizationScope,
  readerId: string,
  query: ConversationsQuery,
  seekerUserId: string | null,
): Promise<CursorPage<ConversationRecord>> {
  const builder = LeadTables.conversations
    .createQueryBuilder(manager, scope, 'conversation')
    .andWhere('conversation.lastMessageAt IS NOT NULL');
  if (seekerUserId !== null) {
    builder.andWhere('conversation.seekerUserId = :seeker', { seeker: seekerUserId });
  }
  if (query.unread !== undefined) {
    builder.andWhere(`${query.unread ? '' : 'NOT '}${UNREAD_BY_READER}`, {
      unreadReader: readerId,
    });
  }
  if (query.context !== undefined) {
    builder.andWhere(
      query.context === ConversationContext.Booking
        ? 'conversation.bookingId IS NOT NULL'
        : 'conversation.leadId IS NOT NULL',
    );
  }
  if (query.listingId !== undefined) {
    builder.andWhere('conversation.listingId = :listingId', { listingId: query.listingId });
  }
  const rows = await keysetPage(builder, 'conversation', 'lastMessageAt', query).getMany();
  const page = toCursorPage(
    rows,
    pageLimit(query),
    (row) => ({ at: row.lastMessageAt!, id: row.id }),
    (row) => row,
  );
  return {
    items: await reader.records(manager, page.items, readerId),
    pageInfo: page.pageInfo,
  };
}

/** `GET /me/conversations`: the person's own side of each conversation (MSG-001). */
@Injectable()
export class ListMyConversationsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly reader: ConversationReader,
  ) {}

  async execute(
    subject: UserSubject,
    query: ConversationsQuery,
  ): Promise<CursorPage<ConversationRecord>> {
    this.authorization.ensure(subject, Action.ConversationListOwn, {
      type: 'user',
      id: subject.userId,
    });
    return this.dataSource.transaction((manager) =>
      inboxPage(manager, this.reader, participantScope(), subject.userId, query, subject.userId),
    );
  }
}

/**
 * `GET /organizations/{organizationId}/conversations`: the organization's
 * inbox, for its members and nobody else (MSG-002, MSG-010). Each member's
 * unread counts are their own (MSG-005).
 */
@Injectable()
export class ListOrganizationConversationsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly reader: ConversationReader,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: ConversationsQuery,
  ): Promise<CursorPage<ConversationRecord>> {
    return this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ConversationList, {
        type: 'organization',
        id: organizationId,
      });
      return inboxPage(
        manager,
        this.reader,
        participantScope(organizationId),
        actor.userId,
        query,
        null,
      );
    });
  }
}

/**
 * `GET /conversations/{conversationId}/messages`, in the order the server
 * gave them (MSG-004): oldest first, or latest first to open a chat where
 * it left off. `afterSequence` resumes from the last message a client has.
 */
@Injectable()
export class ListConversationMessagesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    conversationId: string,
    query: ConversationMessagesQuery,
  ): Promise<CursorPage<ConversationMessageEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const { conversation } = await loadConversation(
        manager,
        this.authorization,
        subject,
        conversationId,
        Action.ConversationRead,
      );
      const limit = pageLimit(query);
      const descending = query.order === 'desc';
      const builder = LeadTables.messages
        .createQueryBuilder(manager, participantScope(conversation.organizationId), 'message')
        .andWhere('message.conversationId = :conversationId', { conversationId: conversation.id });
      if (query.afterSequence !== undefined) {
        builder.andWhere('message.sequence > :after', { after: query.afterSequence });
      }
      if (query.cursor !== undefined) {
        builder.andWhere(`message.sequence ${descending ? '<' : '>'} :position`, {
          position: decodeSequenceCursor(query.cursor),
        });
      }
      const rows = await builder
        .orderBy('message.sequence', descending ? 'DESC' : 'ASC')
        .limit(limit + 1)
        .getMany();
      const items = rows.slice(0, limit);
      const last = items[items.length - 1];
      const hasNextPage = rows.length > limit;
      return {
        items,
        pageInfo: {
          nextCursor: hasNextPage && last ? encodeSequenceCursor(last.sequence) : null,
          hasNextPage,
          limit,
        },
      };
    });
  }
}

/**
 * `POST /conversations/{conversationId}/messages`. MSG-003, MSG-007. Either
 * side, in person. Plain text only; contact details written into it are
 * masked, warned about or allowed by the market's policy (LEAD-025), except
 * between the two sides of an agreed booking, who have a stay to arrange
 * (LEAD-026). A sent message is never edited or deleted.
 */
@Injectable()
export class SendMessageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly organizations: OrganizationQueries,
    private readonly contact: ContactPolicies,
    private readonly bookings: BookingDirectory,
    private readonly outbox: OutboxService,
  ) {}

  async execute(
    subject: UserSubject,
    conversationId: string,
    body: string,
  ): Promise<{ message: ConversationMessageEntity; contactCheck: ContactTextCheck }> {
    return this.dataSource.transaction(async (manager) => {
      const { conversation, actor } = await loadConversation(
        manager,
        this.authorization,
        subject,
        conversationId,
        Action.ConversationMessage,
      );
      const { stored, check } = (await this.arrangesStay(manager, conversation))
        ? this.contact.applyPolicy(body, ContactTextPolicy.Allow)
        : this.contact.apply(
            body,
            (await this.organizations.standingOf(manager, conversation.organizationId))
              ?.countryCode ?? null,
          );
      const now = this.clock.now();
      const message = await appendMessage(manager, conversation, {
        authorUserId: actor.userId,
        side: sideOf(actor.userId, conversation),
        body: stored,
        contactDetected: check.detected,
        at: now,
      });
      // Whoever answers has seen what they were told of.
      await readNotificationsAbout(
        manager,
        actor.userId,
        NotificationKind.MessageReceived,
        conversation.id,
        now,
      );
      await this.outbox.publish(
        {
          aggregateType: 'conversation',
          aggregateId: conversation.id,
          eventType: CONVERSATION_MESSAGE_SENT,
          payload: {
            conversationId: conversation.id,
            organizationId: conversation.organizationId,
            messageId: message.id,
          },
        },
        manager,
      );
      return { message, contactCheck: check };
    });
  }

  private async arrangesStay(
    manager: EntityManager,
    conversation: ConversationEntity,
  ): Promise<boolean> {
    if (conversation.bookingId === null) {
      return false;
    }
    return (await this.bookings.facts(manager, conversation.bookingId))?.agreed === true;
  }
}

/** `POST /conversations/{conversationId}/read-markers` (MSG-005). */
@Injectable()
export class MarkConversationReadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly reader: ConversationReader,
  ) {}

  async execute(
    subject: UserSubject,
    conversationId: string,
    lastReadMessageId: string,
  ): Promise<ConversationRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { conversation, actor } = await loadConversation(
        manager,
        this.authorization,
        subject,
        conversationId,
        Action.ConversationRead,
      );
      const message = await LeadTables.messages.findOne(
        manager,
        participantScope(conversation.organizationId),
        { id: lastReadMessageId, conversationId: conversation.id },
      );
      if (!message) {
        throw validationFailed([
          {
            field: 'lastReadMessageId',
            rule: 'inConversation',
            message: 'must be a message in this conversation',
          },
        ]);
      }
      await markRead(manager, conversation, actor.userId, message);
      if (message.sequence === conversation.messageCount) {
        await readNotificationsAbout(
          manager,
          actor.userId,
          NotificationKind.MessageReceived,
          conversation.id,
          this.clock.now(),
        );
      }
      return this.reader.record(manager, conversation, actor.userId);
    });
  }
}
