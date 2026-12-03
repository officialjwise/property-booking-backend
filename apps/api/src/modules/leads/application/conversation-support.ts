import { randomUUID } from 'node:crypto';
import { ConversationSide, LeadEventType } from '@officialjwise/property-booking-contracts';
import { IsNull, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import type {
  ConversationEntity,
  ConversationMessageEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { recordLeadEvent } from './lead-support';

/**
 * Adds a message to a conversation (MSG-003, MSG-004). The author's own
 * read position moves to it, so nobody's own words count as unread. The
 * organization's first message on a lead is its first response, which stops
 * the escalation clock (LEAD-012, MSG-008).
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
  // Messages to one conversation are written one at a time, in one order.
  await LeadTables.conversations.findOne(
    manager,
    scope,
    { id: conversation.id },
    { lock: 'pessimistic_write' },
  );
  const saved = await LeadTables.messages.insert(manager, scope, {
    id: randomUUID(),
    organizationId: conversation.organizationId,
    conversationId: conversation.id,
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
    { messageCount: () => 'message_count + 1', lastMessageAt: message.at },
  );
  await markRead(manager, conversation, message.authorUserId, saved);
  if (message.side === ConversationSide.Organization) {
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
  if (!marker) {
    await LeadTables.readMarkers.insert(manager, scope, {
      conversationId: conversation.id,
      userId,
      organizationId: conversation.organizationId,
      lastReadMessageId: message.id,
      lastReadSentAt: message.sentAt,
      updatedAt: message.sentAt,
    });
  } else if (marker.lastReadSentAt.getTime() <= message.sentAt.getTime()) {
    await LeadTables.readMarkers.update(
      manager,
      scope,
      { conversationId: conversation.id, userId },
      { lastReadMessageId: message.id, lastReadSentAt: message.sentAt, updatedAt: message.sentAt },
    );
  }
}

/** How many of the other side's messages `userId` has not read (MSG-005). */
export async function unreadCount(
  manager: EntityManager,
  conversation: ConversationEntity,
  userId: string,
  side: ConversationSide,
): Promise<number> {
  const scope = OrganizationScope.forSystem('participant-access', [conversation.organizationId]);
  const marker = await LeadTables.readMarkers.findOne(manager, scope, {
    conversationId: conversation.id,
    userId,
  });
  const builder = LeadTables.messages
    .createQueryBuilder(manager, scope, 'message')
    .andWhere('message.conversationId = :conversationId', { conversationId: conversation.id })
    .andWhere('message.side <> :side', { side });
  if (marker) {
    builder.andWhere('message.sentAt > :readTo', { readTo: marker.lastReadSentAt });
  }
  return builder.getCount();
}
