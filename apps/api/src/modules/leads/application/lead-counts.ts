import { Injectable } from '@nestjs/common';
import { LeadStatus, OfferSide } from '@officialjwise/property-booking-contracts';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { scopeOf } from '@/modules/organizations/public';
import { OPEN_OFFER_STATUSES } from '../domain/lead-rules';
import type { OfferEntity } from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { UNREAD_BY_READER } from './conversation.use-cases';
import { participantScope } from './lead-support';
import { STAFF_READERS as LEAD_STAFF_READERS } from './lead.use-cases';
import { STAFF_READERS as OFFER_STAFF_READERS } from './offer.use-cases';

/**
 * What waits on someone in the leads module, for a dashboard's badges. Each
 * count is the rows its list shows, under the permission its list needs, and
 * by the rule the rows themselves show: unread as a conversation's unread
 * count reads it, an offer open as `offerStatusAt` reads it.
 */
@Injectable()
export class LeadCounts {
  constructor(private readonly authorization: AuthorizationService) {}

  /** Conversations in the organization's inbox with a message the caller has not read. */
  async unreadConversationsOfOrganization(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
  ): Promise<number | null> {
    if (
      !this.authorization.can(actor, Action.ConversationList, {
        type: 'organization',
        id: organizationId,
      })
    ) {
      return null;
    }
    return LeadTables.conversations
      .createQueryBuilder(manager, participantScope(organizationId), 'conversation')
      .andWhere('conversation.lastMessageAt IS NOT NULL')
      .andWhere(UNREAD_BY_READER, { unreadReader: actor.userId })
      .getCount();
  }

  /** The person's own conversations with a message they have not read. */
  async unreadConversationsOf(manager: EntityManager, subject: UserSubject): Promise<number> {
    this.authorization.ensure(subject, Action.ConversationListOwn, {
      type: 'user',
      id: subject.userId,
    });
    return LeadTables.conversations
      .createQueryBuilder(manager, participantScope(), 'conversation')
      .andWhere('conversation.lastMessageAt IS NOT NULL')
      .andWhere('conversation.seekerUserId = :seeker', { seeker: subject.userId })
      .andWhere(UNREAD_BY_READER, { unreadReader: subject.userId })
      .getCount();
  }

  /** Leads still `new`: nobody has taken them up. */
  async newLeads(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
  ): Promise<number | null> {
    if (
      !this.authorization.can(actor, Action.LeadList, { type: 'organization', id: organizationId })
    ) {
      return null;
    }
    return LeadTables.leads
      .createQueryBuilder(
        manager,
        scopeOf(actor, LEAD_STAFF_READERS).narrowTo(organizationId),
        'lead',
      )
      .andWhere('lead.status = :status', { status: LeadStatus.New })
      .getCount();
  }

  /** Open offers a seeker made, which the organization answers (LEAD-017). */
  async offersToAnswerOfOrganization(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
    now: Date,
  ): Promise<number | null> {
    if (
      !this.authorization.can(actor, Action.OfferList, { type: 'organization', id: organizationId })
    ) {
      return null;
    }
    const scope = (
      actor.memberships.some((membership) => membership.organizationId === organizationId)
        ? OrganizationScope.ofSubject(actor)
        : OrganizationScope.platformWide(actor, OFFER_STAFF_READERS)
    ).narrowTo(organizationId);
    return openOffersMadeBy(
      LeadTables.offers.createQueryBuilder(manager, scope, 'offer'),
      OfferSide.Offeror,
      now,
    ).getCount();
  }

  /** Open offers the organization made or countered, which the person answers. */
  async offersToAnswerOf(manager: EntityManager, subject: UserSubject, now: Date): Promise<number> {
    this.authorization.ensure(subject, Action.OfferListOwn, { type: 'user', id: subject.userId });
    return openOffersMadeBy(
      LeadTables.offers
        .createQueryBuilder(manager, participantScope(), 'offer')
        .andWhere('offer.offerorUserId = :offeror', { offeror: subject.userId }),
      OfferSide.Organization,
      now,
    ).getCount();
  }
}

/** Offers still open at `now`, made by `side`, so the other side answers them. */
function openOffersMadeBy(
  builder: SelectQueryBuilder<OfferEntity>,
  side: OfferSide,
  now: Date,
): SelectQueryBuilder<OfferEntity> {
  return builder
    .andWhere('offer.status IN (:...openStatuses)', { openStatuses: [...OPEN_OFFER_STATUSES] })
    .andWhere('offer.expiresAt > :now', { now })
    .andWhere('offer.madeBy = :side', { side });
}
