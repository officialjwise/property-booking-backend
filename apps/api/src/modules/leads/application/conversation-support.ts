import { randomUUID } from 'node:crypto';
import { ConversationSide, LeadEventType } from '@officialjwise/property-booking-contracts';
import { IsNull, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import type {
  ConversationEntity,
  ConversationMessageEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { signalConversation } from './conversation-signals';
import { recordLeadEvent } from './lead-support';

/**
 * Adds a message to a conversation (MSG-003, MSG-004), numbered next in it,
 * and tells every node serving live chat once the transaction commits. The
 * author's own read position moves to it, so nobody's own words count as
 * unread. The organization's first message on a lead is its first response,
 * which stops the escalation clock (LEAD-012); a conversation about a booking
 * has no lead and no such clock.
 */
export async function appendMessage(
  manager: EntityManager,
  conversation: ConversationEntity,
  message: {
    readonly authorUserId: string;
    readonly side: ConversationSide;
    readonly body: string;
    readonly contactDetected: boolean;
    readonly at: Date;
  },
): Promise<ConversationMessageEntity> {
  const scope = OrganizationScope.forSystem('event-reaction', [conversation.organizationId]);
  // Messages to one conversation are written one at a time, in one order:
  // the count read under this lock is the sequence of the latest message.
  const locked = await LeadTables.conversations.findOne(
    manager,
    scope,
    { id: conversation.id },
    { lock: 'pessimistic_write' },
  );
  const saved = await LeadTables.messages.insert(manager, scope, {
    id: randomUUID(),
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
    sequence: locked!.messageCount + 1,
    authorUserId: message.authorUserId,
    side: message.side,
    body: message.body,
    contactDetected: message.contactDetected,
    sentAt: message.at,
  });
  await LeadTables.conversations.update(
    manager,
    scope,
    { id: conversation.id },
    { messageCount: saved.sequence, lastMessageAt: message.at },
  );
  await markRead(manager, conversation, message.authorUserId, saved);
  if (message.side === ConversationSide.Organization && conversation.leadId !== null) {
    const responded = await LeadTables.leads.update(
      manager,
      scope,
      { id: conversation.leadId, firstRespondedAt: IsNull() },
      { firstRespondedAt: message.at },
    );
    if (responded > 0) {
      await recordLeadEvent(
        manager,
        { id: conversation.leadId, organizationId: conversation.organizationId },
        { type: LeadEventType.FirstResponse, actorUserId: message.authorUserId, at: message.at },
      );
    }
  }
  await signalConversation(manager, {
    kind: 'message',
    conversationId: conversation.id,
    messageId: saved.id,
  });
  return saved;
}

/** Moves a person's read position forward to `message`, never back (MSG-005). */
export async function markRead(
  manager: EntityManager,
  conversation: ConversationEntity,
  userId: string,
  message: ConversationMessageEntity,
): Promise<void> {
  const scope = OrganizationScope.forSystem('event-reaction', [conversation.organizationId]);
  const marker = await LeadTables.readMarkers.findOne(
    manager,
    scope,
    { conversationId: conversation.id, userId },
    { lock: 'pessimistic_write' },
  );
  const position = {
    lastReadMessageId: message.id,
    lastReadSequence: message.sequence,
    lastReadSentAt: message.sentAt,
    updatedAt: message.sentAt,
  };
  if (!marker) {
    await LeadTables.readMarkers.insert(manager, scope, {
      conversationId: conversation.id,
      userId,
      organizationId: conversation.organizationId,
      ...position,
    });
  } else if (marker.lastReadSequence < message.sequence) {
    await LeadTables.readMarkers.update(
      manager,
      scope,
      { conversationId: conversation.id, userId },
      position,
    );
  }
}

/**
 * How many of the other side's messages `userId` has not read, by
 * conversation (MSG-005). A conversation with none is absent.
 */
export async function unreadCounts(
  manager: EntityManager,
  conversations: readonly ConversationEntity[],
  userId: string,
): Promise<ReadonlyMap<string, number>> {
  if (conversations.length === 0) {
    return new Map();
  }
  const scope = OrganizationScope.forSystem('participant-access', [
    ...new Set(conversations.map((conversation) => conversation.organizationId)),
  ]);
  const rows = await LeadTables.messages
    .createQueryBuilder(manager, scope, 'message')
    .select('message.conversationId', 'conversation_id')
    .addSelect('count(*)::int', 'unread')
    .andWhere('message.conversationId IN (:...ids)', {
      ids: conversations.map((conversation) => conversation.id),
    })
    .andWhere(
      `message.side <> (SELECT CASE WHEN c.seeker_user_id = :reader THEN 'seeker' ELSE 'organization' END
                          FROM conversations c WHERE c.id = message.conversation_id)`,
      { reader: userId },
    )
    .andWhere(
      `message.sequence > coalesce((SELECT r.last_read_sequence FROM conversation_read_markers r
                                     WHERE r.conversation_id = message.conversation_id
                                       AND r.user_id = :reader), 0)`,
    )
    .groupBy('message.conversationId')
    .getRawMany<{ conversation_id: string; unread: number }>();
  return new Map(rows.map((row) => [row.conversation_id, row.unread]));
}

/** Each conversation's latest message, by conversation; one with none is absent. */
export async function latestMessages(
  manager: EntityManager,
  conversations: readonly ConversationEntity[],
): Promise<ReadonlyMap<string, ConversationMessageEntity>> {
  if (conversations.length === 0) {
    return new Map();
  }
  const scope = OrganizationScope.forSystem('participant-access', [
    ...new Set(conversations.map((conversation) => conversation.organizationId)),
  ]);
  const rows = await LeadTables.messages
    .createQueryBuilder(manager, scope, 'message')
    .andWhere('message.conversationId IN (:...ids)', {
      ids: conversations.map((conversation) => conversation.id),
    })
    .andWhere(
      `message.sequence = (SELECT max(latest.sequence) FROM conversation_messages latest
                            WHERE latest.conversation_id = message.conversation_id)`,
    )
    .getMany();
  return new Map(rows.map((row) => [row.conversationId, row]));
}
