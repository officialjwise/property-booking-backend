import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ConversationSide,
  type ContactTextCheck,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { OrganizationQueries, withCurrentMemberships } from '@/modules/organizations/public';
import type {
  ConversationEntity,
  ConversationMessageEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { appendMessage, markRead, unreadCount } from './conversation-support';
import { ContactPolicies, participantScope } from './lead-support';

export interface ConversationRecord {
  readonly conversation: ConversationEntity;
  readonly listingTitle: string;
  readonly side: ConversationSide;
  readonly unreadCount: number;
}

function resourceOf(conversation: ConversationEntity) {
  return {
    type: 'conversation' as const,
    organizationId: conversation.organizationId,
    seekerUserId: conversation.seekerUserId,
  };
}

/** Which side of the conversation the subject speaks for. */
export function sideOf(subject: UserSubject, conversation: ConversationEntity): ConversationSide {
  return subject.userId === conversation.seekerUserId
    ? ConversationSide.Seeker
    : ConversationSide.Organization;
}

async function loadConversation(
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
  authorization.ensure(actor, action, resourceOf(conversation));
  return { conversation, actor };
}

/** `GET /conversations/{conversationId}`. MSG-001, MSG-002, MSG-005. */
@Injectable()
export class GetConversationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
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
      const side = sideOf(actor, conversation);
      const titles = await this.listings.titlesOf(manager, [conversation.listingId]);
      return {
        conversation,
        listingTitle: titles.get(conversation.listingId) ?? '',
        side,
        unreadCount: await unreadCount(manager, conversation, actor.userId, side),
      };
    });
  }
}

/** `GET /me/conversations`: the person's own side of each conversation (MSG-001). */
@Injectable()
export class ListMyConversationsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<ConversationRecord>> {
    this.authorization.ensure(subject, Action.ConversationListOwn, {
      type: 'user',
      id: subject.userId,
    });
    return this.dataSource.transaction(async (manager) => {
      const rows = await keysetPage(
        LeadTables.conversations
          .createQueryBuilder(manager, participantScope(), 'conversation')
          .andWhere('conversation.seekerUserId = :seeker', { seeker: subject.userId }),
        'conversation',
        'createdAt',
        query,
      ).getMany();
      const page = toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => row,
      );
      const titles = await this.listings.titlesOf(
        manager,
        page.items.map((conversation) => conversation.listingId),
      );
      const items: ConversationRecord[] = [];
      for (const conversation of page.items) {
        items.push({
          conversation,
          listingTitle: titles.get(conversation.listingId) ?? '',
          side: ConversationSide.Seeker,
          unreadCount: await unreadCount(
            manager,
            conversation,
            subject.userId,
            ConversationSide.Seeker,
          ),
        });
      }
      return { items, pageInfo: page.pageInfo };
    });
  }
}

/** `GET /conversations/{conversationId}/messages`, oldest first (MSG-004). */
@Injectable()
export class ListConversationMessagesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    conversationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<ConversationMessageEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const { conversation } = await loadConversation(
        manager,
        this.authorization,
        subject,
        conversationId,
        Action.ConversationRead,
      );
      const rows = await keysetPage(
        LeadTables.messages
          .createQueryBuilder(manager, participantScope(conversation.organizationId), 'message')
          .andWhere('message.conversationId = :conversationId', {
            conversationId: conversation.id,
          }),
        'message',
        'sentAt',
        query,
        'ASC',
      ).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.sentAt, id: row.id }),
        (row) => row,
      );
    });
  }
}

/**
 * `POST /conversations/{conversationId}/messages`. MSG-003, MSG-006 to
 * MSG-008. Either side, in person. Plain text only; contact details written
 * into it are masked, warned about or allowed by the market's policy
 * (LEAD-025). A sent message is never edited or deleted.
 */
@Injectable()
export class SendMessageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly organizations: OrganizationQueries,
    private readonly contact: ContactPolicies,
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
      const standing = await this.organizations.standingOf(manager, conversation.organizationId);
      const { stored, check } = this.contact.apply(body, standing?.countryCode ?? null);
      const message = await appendMessage(manager, conversation, {
        authorUserId: actor.userId,
        side: sideOf(actor, conversation),
        body: stored,
        contactDetected: check.detected,
        at: this.clock.now(),
      });
      return { message, contactCheck: check };
    });
  }
}

/** `POST /conversations/{conversationId}/read-markers` (MSG-005). */
@Injectable()
export class MarkConversationReadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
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
      const side = sideOf(actor, conversation);
      const titles = await this.listings.titlesOf(manager, [conversation.listingId]);
      return {
        conversation,
        listingTitle: titles.get(conversation.listingId) ?? '',
        side,
        unreadCount: await unreadCount(manager, conversation, actor.userId, side),
      };
    });
  }
}
