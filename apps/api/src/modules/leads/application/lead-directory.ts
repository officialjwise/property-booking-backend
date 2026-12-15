import { Injectable } from '@nestjs/common';
import {
  LeadEventType,
  type LeadStatus,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { In, Not, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { advancedBy, isOpenLead } from '../domain/lead-rules';
import { LeadTables } from '../infrastructure/lead-tables';
import { participantScope, recordLeadEvent } from './lead-support';

/** What another module may know of a lead. No message, no enquiry text. */
export interface LeadFacts {
  readonly id: string;
  readonly organizationId: string;
  readonly listingId: string;
  readonly seekerUserId: string;
  readonly intent: ListingIntent;
  readonly status: LeadStatus;
  readonly open: boolean;
  readonly assigneeUserId: string | null;
  readonly conversationId: string;
}

/**
 * Leads as viewings see them: a viewing is arranged inside a lead's
 * conversation, and confirming one moves the lead along.
 */
@Injectable()
export class LeadDirectory {
  /** A lead by id, for a module that authorizes on the facts it returns. */
  async facts(manager: EntityManager, leadId: string, lock = false): Promise<LeadFacts | null> {
    const lead = await LeadTables.leads.findOne(
      manager,
      participantScope(),
      { id: leadId },
      lock ? { lock: 'pessimistic_write' } : {},
    );
    if (!lead) {
      return null;
    }
    const conversation = await LeadTables.conversations.findOne(
      manager,
      participantScope(lead.organizationId),
      { leadId: lead.id },
    );
    return conversation
      ? {
          id: lead.id,
          organizationId: lead.organizationId,
          listingId: lead.listingId,
          seekerUserId: lead.seekerUserId,
          intent: lead.intent,
          status: lead.status,
          open: isOpenLead(lead.status),
          assigneeUserId: lead.assigneeUserId,
          conversationId: conversation.id,
        }
      : null;
  }

  /** The person's open lead on the listing, if they have one (LEAD-004). */
  async openLeadOf(
    manager: EntityManager,
    seekerUserId: string,
    listingId: string,
    lock = false,
  ): Promise<LeadFacts | null> {
    const lead = await LeadTables.leads.findOne(
      manager,
      participantScope(),
      { seekerUserId, listingId, status: Not(In(['won', 'lost', 'archived'])) },
      lock ? { lock: 'pessimistic_write' } : {},
    );
    return lead ? this.facts(manager, lead.id) : null;
  }

  /**
   * Moves a lead forward as work happens: a confirmed viewing, an offer.
   * Only forward, never out of a closed lead; recorded as a status change.
   */
  async advance(
    manager: EntityManager,
    leadId: string,
    activity: 'viewing_confirmed' | 'offer_made',
    actorUserId: string | null,
    at: Date,
  ): Promise<void> {
    const lead = await LeadTables.leads.findOne(
      manager,
      participantScope(),
      { id: leadId },
      { lock: 'pessimistic_write' },
    );
    if (!lead) {
      return;
    }
    const target = advancedBy(lead.status, activity);
    if (target === null) {
      return;
    }
    const scope = OrganizationScope.forSystem('event-reaction', [lead.organizationId]);
    await LeadTables.leads.update(
      manager,
      scope,
      { id: lead.id },
      { status: target, updatedAt: at, version: lead.version + 1 },
    );
    await recordLeadEvent(manager, lead, {
      type: LeadEventType.StatusChanged,
      fromStatus: lead.status,
      toStatus: target,
      actorUserId,
      at,
    });
  }
}
