import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ConversationSide,
  ErrorCode,
  LeadEventType,
  LeadRoutingMode,
  LeadStatus,
  type ContactTextCheck,
  type CursorPage,
  type MyEnquiriesQuery,
  type EnquiryChannel,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import { ListingDirectory, type ListingFacts } from '@/modules/listings/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { PlatformSettings } from '@/modules/settings/public';
import { ENQUIRY_INTENTS, isOpenLead } from '../domain/lead-rules';
import type {
  EnquiryEntity,
  LeadEntity,
  LeadSettingsEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { appendMessage } from './conversation-support';
import { ContactPolicies, LeadWorkers, participantScope, recordLeadEvent } from './lead-support';

export interface CreateEnquiryInput {
  readonly listingId: string;
  readonly message: string;
  readonly channel: EnquiryChannel;
  readonly referralCode: string | null;
}

export interface EnquiryRecord {
  readonly enquiry: EnquiryEntity;
  readonly conversationId: string;
  readonly contactCheck: ContactTextCheck;
  readonly joinedEarlierEnquiry: boolean;
}

/** A listing anyone may ask about now, or the refusal a caller outside it gets. */
export async function publicListing(
  manager: EntityManager,
  listings: ListingDirectory,
  listingId: string,
): Promise<ListingFacts> {
  const listing = await listings.facts(manager, listingId);
  if (!listing || !(await listings.isPublic(manager, listingId))) {
    throw new AppError(ErrorCode.LISTING_NOT_PUBLISHED, 'No such published listing.');
  }
  return listing;
}

/**
 * `POST /enquiries`. LEAD-001 to LEAD-005, LEAD-009, LEAD-025.
 *
 * A person asks about a published listing for sale or rent. The account
 * must have a verified address, so supply-side contact is never opened to an
 * anonymous sender (LEAD-002). The enquiry records the listing revision it
 * was about, the channel and any referral (LEAD-003).
 *
 * One enquiry opens one lead and its conversation; a repeat by the same
 * person on the same listing joins the open lead, or the closed one if it is
 * still within the repeat window, rather than opening another (LEAD-004).
 * Repeats are serialised per person and listing, and the database allows one
 * open lead per pair, so two at once cannot open two.
 *
 * An enquiry sets nothing aside and promises nothing (LEAD-005).
 */
/** An enquiry as a fact, for analytics and referral attribution. */
export const LeadFactEvent = {
  EnquiryReceived: 'lead.enquiry_received',
} as const;

@Injectable()
export class CreateEnquiryUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly organizations: OrganizationQueries,
    private readonly accounts: AccountDirectory,
    private readonly contact: ContactPolicies,
    private readonly workers: LeadWorkers,
    private readonly outbox: OutboxService,
    private readonly settings: PlatformSettings,
  ) {}

  execute(subject: UserSubject, input: CreateEnquiryInput): Promise<EnquiryRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await publicListing(manager, this.listings, input.listingId);
      this.authorization.ensure(subject, Action.EnquiryCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (!ENQUIRY_INTENTS.includes(listing.intent)) {
        throw validationFailed([
          {
            field: 'listingId',
            rule: 'enquiryIntent',
            message: 'A short stay is asked for by booking it, not by enquiry',
          },
        ]);
      }
      if ((await this.accounts.verifiedEmailOf(manager, subject.userId)) === null) {
        throw new AppError(
          ErrorCode.ACCOUNT_NOT_VERIFIED,
          'Verify your email address before sending an enquiry.',
        );
      }
      const now = this.clock.now();
      const standing = await this.organizations.standingOf(manager, listing.organizationId);
      const { stored, check } = this.contact.apply(input.message, standing?.countryCode ?? null);

      // Repeats by one person on one listing queue here, in one order.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `lead:${subject.userId}:${listing.id}`,
      ]);
      const scope = OrganizationScope.forSystem('event-reaction', [listing.organizationId]);
      const [latest] = await LeadTables.leads.find(
        manager,
        participantScope(listing.organizationId),
        {
          where: { seekerUserId: subject.userId, listingId: listing.id },
          order: { lastEnquiredAt: 'DESC', id: 'DESC' },
          take: 1,
          lock: 'pessimistic_write',
        },
      );
      const windowStart = now.getTime() - this.config.leads.repeatWindowDays * 86_400_000;
      const joins =
        latest !== undefined &&
        (isOpenLead(latest.status) || latest.lastEnquiredAt.getTime() >= windowStart);

      const lead = joins
        ? await this.join(manager, scope, latest, now)
        : await this.open(manager, scope, subject, listing, input, now);
      const enquiry = await LeadTables.enquiries.insert(manager, scope, {
        id: randomUUID(),
        organizationId: listing.organizationId,
        leadId: lead.id,
        listingId: listing.id,
        listingVersion: listing.contentVersion,
        seekerUserId: subject.userId,
        channel: input.channel,
        referralCode: input.referralCode,
        message: stored,
        contactDetected: check.detected,
        createdAt: now,
      });
      // The enquiry as a fact, once: what analytics counts and referral
      // attribution credits (ANL-002, PRT-019). In this transaction, so an
      // enquiry that rolls back was never announced.
      await this.outbox.publish(
        {
          aggregateType: 'lead',
          aggregateId: lead.id,
          eventType: LeadFactEvent.EnquiryReceived,
          payload: {
            enquiryId: enquiry.id,
            leadId: lead.id,
            listingId: listing.id,
            organizationId: listing.organizationId,
            seekerUserId: subject.userId,
            intent: listing.intent,
            newLead: !joins,
            at: now.toISOString(),
          },
        },
        manager,
      );
      const conversation = await LeadTables.conversations.findOne(manager, scope, {
        leadId: lead.id,
      });
      // The enquiry opens, or continues, the conversation the organization answers in.
      await appendMessage(manager, conversation!, {
        authorUserId: subject.userId,
        side: ConversationSide.Seeker,
        body: stored,
        contactDetected: check.detected,
        at: now,
      });
      return {
        enquiry,
        conversationId: conversation!.id,
        contactCheck: check,
        joinedEarlierEnquiry: joins,
      };
    });
  }

  private async join(
    manager: EntityManager,
    scope: OrganizationScope,
    lead: LeadEntity,
    now: Date,
  ): Promise<LeadEntity> {
    await LeadTables.leads.update(
      manager,
      scope,
      { id: lead.id },
      { enquiryCount: lead.enquiryCount + 1, lastEnquiredAt: now, updatedAt: now },
    );
    await recordLeadEvent(manager, lead, {
      type: LeadEventType.EnquiryAdded,
      actorUserId: lead.seekerUserId,
      at: now,
    });
    return lead;
  }

  private async open(
    manager: EntityManager,
    scope: OrganizationScope,
    subject: UserSubject,
    listing: ListingFacts,
    input: CreateEnquiryInput,
    now: Date,
  ): Promise<LeadEntity> {
    // The scope is the listing's organization alone, and its settings row is keyed by it.
    const settings = await LeadTables.settings.findOne(
      manager,
      scope,
      {},
      { lock: 'pessimistic_write' },
    );
    const assignee = await this.route(manager, scope, listing, settings, now);
    // LEAD-012: the organization's own time, or the platform's in force now (ADM-028).
    const firstResponseMinutes =
      settings?.firstResponseMinutes ??
      (await this.settings.wholeNumber('leads.first_response_minutes', manager));
    const lead = await LeadTables.leads.insert(manager, scope, {
      id: randomUUID(),
      organizationId: listing.organizationId,
      listingId: listing.id,
      seekerUserId: subject.userId,
      intent: listing.intent,
      status: assignee ? LeadStatus.Assigned : LeadStatus.New,
      lostReason: null,
      assigneeUserId: assignee,
      channel: input.channel,
      referralCode: input.referralCode,
      enquiryCount: 1,
      firstEnquiredAt: now,
      lastEnquiredAt: now,
      firstResponseDueAt: new Date(now.getTime() + firstResponseMinutes * 60_000),
      firstRespondedAt: null,
      escalatedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    await LeadTables.conversations.insert(manager, scope, {
      id: randomUUID(),
      organizationId: listing.organizationId,
      leadId: lead.id,
      bookingId: null,
      listingId: listing.id,
      seekerUserId: subject.userId,
      messageCount: 0,
      lastMessageAt: null,
      createdAt: now,
    });
    await recordLeadEvent(manager, lead, {
      type: LeadEventType.Created,
      toStatus: LeadStatus.New,
      actorUserId: subject.userId,
      at: now,
    });
    if (assignee) {
      await recordLeadEvent(manager, lead, {
        type: LeadEventType.Assigned,
        fromStatus: LeadStatus.New,
        toStatus: LeadStatus.Assigned,
        assigneeUserId: assignee,
        actorUserId: null,
        at: now,
      });
    }
    return lead;
  }

  /**
   * LEAD-009 to LEAD-011: who a new lead goes to. Manual routing leaves it
   * for an administrator to assign; listing-agent routing gives it to the
   * agent the publication relies on; round robin to the next eligible member
   * after the last one given a lead. Only an eligible member is ever chosen,
   * and when nobody is, the lead waits unassigned rather than going to
   * someone who may not take it.
   */
  private async route(
    manager: EntityManager,
    scope: OrganizationScope,
    listing: ListingFacts,
    settings: LeadSettingsEntity | null,
    now: Date,
  ): Promise<string | null> {
    const mode = settings?.routingMode ?? LeadRoutingMode.Manual;
    if (mode === LeadRoutingMode.ListingAgent) {
      const agent = listing.agentUserId;
      return agent &&
        (await this.workers.unmetConditions(manager, listing.organizationId, agent, now)).length ===
          0
        ? agent
        : null;
    }
    if (mode === LeadRoutingMode.RoundRobin && settings) {
      const eligible = await this.workers.eligible(manager, listing.organizationId, now);
      if (eligible.length === 0) {
        return null;
      }
      const last = settings.roundRobinLastUserId
        ? eligible.indexOf(settings.roundRobinLastUserId)
        : -1;
      const next = eligible[(last + 1) % eligible.length]!;
      await LeadTables.settings.update(manager, scope, {}, { roundRobinLastUserId: next });
      return next;
    }
    return null;
  }
}

/** `GET /me/enquiries`. The asking person's own side: never the organization's working. */
@Injectable()
export class ListMyEnquiriesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
  ) {}

  execute(
    subject: UserSubject,
    query: MyEnquiriesQuery,
  ): Promise<CursorPage<{ lead: LeadEntity; conversationId: string; listingTitle: string }>> {
    this.authorization.ensure(subject, Action.EnquiryListOwn, { type: 'user', id: subject.userId });
    return this.dataSource.transaction(async (manager) => {
      const builder = LeadTables.leads
        .createQueryBuilder(manager, participantScope(), 'lead')
        .andWhere('lead.seekerUserId = :seeker', { seeker: subject.userId });
      if (query.listingId !== undefined) {
        builder.andWhere('lead.listingId = :listingId', { listingId: query.listingId });
      }
      const rows = await keysetPage(builder, 'lead', 'lastEnquiredAt', query).getMany();
      const page = toCursorPage(
        rows,
        pageLimit(query),
        (lead) => ({ at: lead.lastEnquiredAt, id: lead.id }),
        (lead) => lead,
      );
      const titles = await this.listings.titlesOf(
        manager,
        page.items.map((lead) => lead.listingId),
      );
      const items: Array<{ lead: LeadEntity; conversationId: string; listingTitle: string }> = [];
      for (const lead of page.items) {
        const conversation = await LeadTables.conversations.findOne(
          manager,
          participantScope(lead.organizationId),
          { leadId: lead.id },
        );
        if (conversation) {
          items.push({
            lead,
            conversationId: conversation.id,
            listingTitle: titles.get(lead.listingId) ?? '',
          });
        }
      }
      return { items, pageInfo: page.pageInfo };
    });
  }
}
