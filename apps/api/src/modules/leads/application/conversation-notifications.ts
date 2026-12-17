import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ConversationSide,
  NotificationKind,
  NotificationSubjectType,
  OrganizationRole,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import { notify } from '@/modules/notifications/public';
import { activeMembersOf } from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { LeadTables } from '../infrastructure/lead-tables';
import { LeadFactEvent } from './enquiry.use-cases';

/** `{ conversationId, organizationId, messageId }`: somebody wrote. Never what they wrote. */
export const CONVERSATION_MESSAGE_SENT = 'conversation.message_sent';

/** The members who may answer a lead or a guest. */
const ANSWERING: readonly OrganizationRole[] = [
  OrganizationRole.Administrator,
  OrganizationRole.Agent,
];

/**
 * Tells people of enquiries and messages in the app (MSG-013). A lead's
 * assignee answers for the organization; without one, or about a booking,
 * everyone who may answer is told.
 */
@Injectable()
export class ConversationNotifications implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.registerFirst(LeadFactEvent.EnquiryReceived, (event) => this.enquiry(event));
    this.registry.registerFirst(CONVERSATION_MESSAGE_SENT, (event) => this.message(event));
  }

  private async enquiry(event: OutboxEventEntity): Promise<void> {
    const organizationId = String(event.payload['organizationId']);
    const leadId = String(event.payload['leadId']);
    await this.dataSource.transaction(async (manager) => {
      const conversation = await LeadTables.conversations.findOne(
        manager,
        OrganizationScope.forSystem('event-reaction', [organizationId]),
        { leadId },
      );
      for (const userId of await this.answering(manager, organizationId, leadId)) {
        await notify(manager, {
          userId,
          kind: NotificationKind.EnquiryReceived,
          subject: { type: NotificationSubjectType.Lead, id: leadId },
          organizationId,
          details: {
            listingId: String(event.payload['listingId']),
            ...(conversation ? { conversationId: conversation.id } : {}),
          },
          sourceEventId: event.id,
          at: this.clock.now(),
        });
      }
    });
  }

  private async message(event: OutboxEventEntity): Promise<void> {
    const organizationId = String(event.payload['organizationId']);
    const scope = OrganizationScope.forSystem('event-reaction', [organizationId]);
    await this.dataSource.transaction(async (manager) => {
      const message = await LeadTables.messages.findOne(manager, scope, {
        id: String(event.payload['messageId']),
      });
      const conversation = await LeadTables.conversations.findOne(manager, scope, {
        id: String(event.payload['conversationId']),
      });
      if (!message || !conversation) {
        return;
      }
      const recipients =
        message.side === ConversationSide.Organization
          ? [conversation.seekerUserId]
          : await this.answering(manager, organizationId, conversation.leadId);
      for (const userId of recipients) {
        const marker = await LeadTables.readMarkers.findOne(manager, scope, {
          conversationId: conversation.id,
          userId,
        });
        // Read already, in a chat open on their screen: there is nothing to tell.
        if (marker && marker.lastReadSequence >= message.sequence) {
          continue;
        }
        await notify(manager, {
          userId,
          kind: NotificationKind.MessageReceived,
          subject: { type: NotificationSubjectType.Conversation, id: conversation.id },
          organizationId,
          sourceEventId: event.id,
          at: this.clock.now(),
        });
      }
    });
  }

  private async answering(
    manager: EntityManager,
    organizationId: string,
    leadId: string | null,
  ): Promise<readonly string[]> {
    const members = (await activeMembersOf(manager, organizationId))
      .filter((member) => ANSWERING.includes(member.role))
      .map((member) => member.userId);
    const lead =
      leadId === null
        ? null
        : await LeadTables.leads.findOne(
            manager,
            OrganizationScope.forSystem('event-reaction', [organizationId]),
            { id: leadId },
          );
    return lead?.assigneeUserId && members.includes(lead.assigneeUserId)
      ? [lead.assigneeUserId]
      : members;
  }
}
