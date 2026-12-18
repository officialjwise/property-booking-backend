import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  EnquiryChannel,
  ErrorCode,
  LeadEventType,
  LeadRoutingMode,
  LeadStatus,
  PlatformRole,
  type CursorPage,
  type CursorPageQuery,
  type LeadLostReason,
  type LeadStatisticsView,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { AccountDirectory } from '@/modules/identity/public';
import { ListingDirectory } from '@/modules/listings/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { PlatformSettings } from '@/modules/settings/public';
import { canMoveLead, isOpenLead } from '../domain/lead-rules';
import type {
  EnquiryEntity,
  LeadEntity,
  LeadEventEntity,
  LeadSettingsEntity,
} from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { LeadWorkers, leadResource, participantScope, recordLeadEvent } from './lead-support';

export const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

export interface LeadRecord {
  readonly lead: LeadEntity;
  readonly conversationId: string;
  readonly listingTitle: string;
  readonly seekerDisplayName: string | null;
}

/** Puts names on leads: the listing's title, and the name the person chose to show. */
@Injectable()
export class LeadNames {
  constructor(
    private readonly listings: ListingDirectory,
    private readonly accounts: AccountDirectory,
  ) {}

  async describe(manager: EntityManager, leads: readonly LeadEntity[]): Promise<LeadRecord[]> {
    const titles = await this.listings.titlesOf(
      manager,
      leads.map((lead) => lead.listingId),
    );
    const names = await this.accounts.displayNamesOf(
      manager,
      leads.map((lead) => lead.seekerUserId),
    );
    const records: LeadRecord[] = [];
    for (const lead of leads) {
      const conversation = await LeadTables.conversations.findOne(
        manager,
        participantScope(lead.organizationId),
        { leadId: lead.id },
      );
      records.push({
        lead,
        conversationId: conversation!.id,
        listingTitle: titles.get(lead.listingId) ?? '',
        seekerDisplayName: names.get(lead.seekerUserId) ?? null,
      });
    }
    return records;
  }

  async one(manager: EntityManager, lead: LeadEntity): Promise<LeadRecord> {
    const [record] = await this.describe(manager, [lead]);
    return record!;
  }

  titlesOf(manager: EntityManager, listingIds: readonly string[]) {
    return this.listings.titlesOf(manager, listingIds);
  }
}

/** Loads a lead for a member, re-reading the actor's memberships first. */
async function loadLead(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  leadId: string,
  action: typeof Action.LeadRead | typeof Action.LeadUpdate | typeof Action.LeadAssign,
  lock = false,
): Promise<{ lead: LeadEntity; actor: UserSubject }> {
  const lead = await LeadTables.leads.findOne(
    manager,
    participantScope(),
    { id: leadId },
    lock ? { lock: 'pessimistic_write' } : {},
  );
  if (!lead) {
    throw notFound('Lead');
  }
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, leadResource(lead));
  return { lead, actor };
}

/** `GET /organizations/{organizationId}/leads`, newest first, by status if asked. LEAD-006. */
@Injectable()
export class ListLeadsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly names: LeadNames,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery & { readonly status?: LeadStatus; readonly assigneeUserId?: string },
  ): Promise<CursorPage<LeadRecord>> {
    this.authorization.ensure(subject, Action.LeadList, {
      type: 'organization',
      id: organizationId,
    });
    return this.dataSource.transaction(async (manager) => {
      const builder = LeadTables.leads.createQueryBuilder(
        manager,
        scopeOf(subject, STAFF_READERS).narrowTo(organizationId),
        'lead',
      );
      if (query.status) {
        builder.andWhere('lead.status = :status', { status: query.status });
      }
      if (query.assigneeUserId) {
        builder.andWhere('lead.assigneeUserId = :assignee', { assignee: query.assigneeUserId });
      }
      const rows = await keysetPage(builder, 'lead', 'createdAt', query).getMany();
      const page = toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => row,
      );
      return { items: await this.names.describe(manager, page.items), pageInfo: page.pageInfo };
    });
  }
}

/** `GET /leads/{leadId}`. */
@Injectable()
export class GetLeadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly names: LeadNames,
  ) {}

  async execute(subject: UserSubject, leadId: string): Promise<LeadRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { lead } = await loadLead(
        manager,
        this.authorization,
        subject,
        leadId,
        Action.LeadRead,
      );
      return this.names.one(manager, lead);
    });
  }
}

/**
 * `PATCH /leads/{leadId}`. LEAD-007, LEAD-008. Moves a lead along its
 * lifecycle by hand, against the version the caller last saw. `lost` needs a
 * reason; `assigned` is reached only by assigning someone. Marking a lead
 * contacted is a first response (LEAD-012). Every move is recorded.
 */
@Injectable()
export class UpdateLeadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly names: LeadNames,
  ) {}

  async execute(
    subject: UserSubject,
    leadId: string,
    input: { status: LeadStatus; lostReason: LeadLostReason | null; version: number },
  ): Promise<LeadRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { lead, actor } = await loadLead(
        manager,
        this.authorization,
        subject,
        leadId,
        Action.LeadUpdate,
        true,
      );
      if (lead.version !== input.version) {
        throw new AppError(ErrorCode.STALE_VERSION, 'The lead changed since you last read it.');
      }
      if (!canMoveLead(lead.status, input.status)) {
        throw new AppError(
          ErrorCode.LEAD_STATE_INVALID,
          `A lead cannot move from ${lead.status} to ${input.status}.`,
        );
      }
      if (input.status === LeadStatus.Lost && !input.lostReason) {
        throw validationFailed([
          { field: 'lostReason', rule: 'required', message: 'is required when a lead is lost' },
        ]);
      }
      if (input.status !== LeadStatus.Lost && input.lostReason) {
        throw validationFailed([
          { field: 'lostReason', rule: 'onlyWhenLost', message: 'is given only for a lost lead' },
        ]);
      }
      const now = this.clock.now();
      const scope = OrganizationScope.forSystem('event-reaction', [lead.organizationId]);
      const firstResponse =
        lead.firstRespondedAt === null && input.status === LeadStatus.Contacted ? now : null;
      await LeadTables.leads.update(
        manager,
        scope,
        { id: lead.id },
        {
          status: input.status,
          lostReason: input.status === LeadStatus.Lost ? input.lostReason : lead.lostReason,
          ...(firstResponse ? { firstRespondedAt: firstResponse } : {}),
          updatedAt: now,
          version: lead.version + 1,
        },
      );
      await recordLeadEvent(manager, lead, {
        type: LeadEventType.StatusChanged,
        fromStatus: lead.status,
        toStatus: input.status,
        lostReason: input.status === LeadStatus.Lost ? input.lostReason : null,
        actorUserId: actor.userId,
        at: now,
      });
      if (firstResponse) {
        await recordLeadEvent(manager, lead, {
          type: LeadEventType.FirstResponse,
          actorUserId: actor.userId,
          at: now,
        });
      }
      await this.audit.record(
        {
          action: AuditAction.LeadStatusChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: lead.organizationId,
          targetType: 'lead',
          targetId: lead.id,
          metadata: { from: lead.status, to: input.status },
        },
        manager,
      );
      const updated = await LeadTables.leads.findOne(manager, scope, { id: lead.id });
      return this.names.one(manager, updated!);
    });
  }
}

/**
 * `PUT /leads/{leadId}/assignment`. LEAD-009 to LEAD-011. Gives an open lead
 * to an eligible member: active, in an active account, in a role that works
 * leads, and licensed where the market requires it. A new lead becomes
 * `assigned`; a lead further along keeps its stage.
 */
@Injectable()
export class AssignLeadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly workers: LeadWorkers,
    private readonly names: LeadNames,
  ) {}

  async execute(subject: UserSubject, leadId: string, userId: string): Promise<LeadRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { lead, actor } = await loadLead(
        manager,
        this.authorization,
        subject,
        leadId,
        Action.LeadAssign,
        true,
      );
      if (!isOpenLead(lead.status)) {
        throw new AppError(ErrorCode.LEAD_STATE_INVALID, 'A closed lead is not assigned.');
      }
      const now = this.clock.now();
      await lockOrganization(
        manager,
        OrganizationScope.forSystem('eligibility-evaluation', [lead.organizationId]),
        lead.organizationId,
      );
      await this.workers.ensureEligible(manager, lead.organizationId, userId, now);
      const scope = OrganizationScope.forSystem('event-reaction', [lead.organizationId]);
      const status = lead.status === LeadStatus.New ? LeadStatus.Assigned : lead.status;
      await LeadTables.leads.update(
        manager,
        scope,
        { id: lead.id },
        { assigneeUserId: userId, status, updatedAt: now, version: lead.version + 1 },
      );
      await recordLeadEvent(manager, lead, {
        type: LeadEventType.Assigned,
        fromStatus: lead.status,
        toStatus: status,
        assigneeUserId: userId,
        actorUserId: actor.userId,
        at: now,
      });
      await this.audit.record(
        {
          action: AuditAction.LeadAssigned,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: lead.organizationId,
          targetType: 'lead',
          targetId: lead.id,
          metadata: { assigneeUserId: userId },
        },
        manager,
      );
      const updated = await LeadTables.leads.findOne(manager, scope, { id: lead.id });
      return this.names.one(manager, updated!);
    });
  }
}

/** `GET /leads/{leadId}/events`: the lead's history, oldest first (LEAD-008). */
@Injectable()
export class ListLeadEventsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    leadId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<LeadEventEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const { lead } = await loadLead(
        manager,
        this.authorization,
        subject,
        leadId,
        Action.LeadRead,
      );
      const rows = await keysetPage(
        LeadTables.events
          .createQueryBuilder(manager, participantScope(lead.organizationId), 'event')
          .andWhere('event.leadId = :leadId', { leadId: lead.id }),
        'event',
        'occurredAt',
        query,
        'ASC',
      ).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.occurredAt, id: row.id }),
        (row) => row,
      );
    });
  }
}

/** `GET /leads/{leadId}/enquiries`: every enquiry the lead holds, oldest first (LEAD-003, LEAD-004). */
@Injectable()
export class ListLeadEnquiriesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    leadId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<EnquiryEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const { lead } = await loadLead(
        manager,
        this.authorization,
        subject,
        leadId,
        Action.LeadRead,
      );
      const rows = await keysetPage(
        LeadTables.enquiries
          .createQueryBuilder(manager, participantScope(lead.organizationId), 'enquiry')
          .andWhere('enquiry.leadId = :leadId', { leadId: lead.id }),
        'enquiry',
        'createdAt',
        query,
        'ASC',
      ).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => row,
      );
    });
  }
}

export interface LeadSettings {
  readonly organizationId: string;
  readonly routingMode: LeadRoutingMode;
  readonly firstResponseMinutes: number;
  readonly updatedAt: Date | null;
}

function settingsOf(
  organizationId: string,
  row: LeadSettingsEntity | null,
  defaultMinutes: number,
): LeadSettings {
  return {
    organizationId,
    routingMode: row?.routingMode ?? LeadRoutingMode.Manual,
    firstResponseMinutes: row?.firstResponseMinutes ?? defaultMinutes,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** `GET /organizations/{organizationId}/lead-settings` (LEAD-009, LEAD-012). */
@Injectable()
export class GetLeadSettingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<LeadSettings> {
    this.authorization.ensure(subject, Action.LeadSettingsRead, {
      type: 'organization',
      id: organizationId,
    });
    return this.dataSource.transaction(async (manager) => {
      // The row is keyed by the organization, which the narrowed scope names.
      const row = await LeadTables.settings.findOne(
        manager,
        scopeOf(subject, STAFF_READERS).narrowTo(organizationId),
        {},
      );
      return settingsOf(
        organizationId,
        row,
        await this.settings.wholeNumber('leads.first_response_minutes', manager),
      );
    });
  }
}

/** `PUT /organizations/{organizationId}/lead-settings`. An administrator, in person. */
@Injectable()
export class UpdateLeadSettingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: { routingMode: LeadRoutingMode; firstResponseMinutes: number },
  ): Promise<LeadSettings> {
    return this.dataSource.transaction(async (manager) => {
      const scope = OrganizationScope.ofSubject(subject);
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.LeadSettingsUpdate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      const now = this.clock.now();
      const narrowed = scope.narrowTo(organizationId);
      const existing = await LeadTables.settings.findOne(manager, narrowed, {});
      if (existing) {
        await LeadTables.settings.update(
          manager,
          narrowed,
          {},
          { ...input, updatedAt: now, updatedBy: actor.userId },
        );
      } else {
        await LeadTables.settings.insert(manager, narrowed, {
          organizationId,
          ...input,
          roundRobinLastUserId: null,
          updatedAt: now,
          updatedBy: actor.userId,
        });
      }
      await this.audit.record(
        {
          action: AuditAction.LeadSettingsChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'organization',
          targetId: organizationId,
          metadata: {
            routingMode: input.routingMode,
            firstResponseMinutes: input.firstResponseMinutes,
          },
        },
        manager,
      );
      const row = await LeadTables.settings.findOne(manager, narrowed, {});
      return settingsOf(
        organizationId,
        row,
        await this.settings.wholeNumber('leads.first_response_minutes', manager),
      );
    });
  }
}

/**
 * `GET /organizations/{organizationId}/lead-statistics`. LEAD-013, LEAD-014.
 * Leads and enquiries only, each figure counting one kind of thing: nothing
 * here counts a booking, a payment or a viewing, and no figure adds one kind
 * to another (ANL-008).
 */
@Injectable()
export class GetLeadStatisticsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    range: { from: Date; to: Date },
  ): Promise<Omit<LeadStatisticsView, 'from' | 'to' | 'organizationId'>> {
    this.authorization.ensure(subject, Action.LeadStatisticsRead, {
      type: 'organization',
      id: organizationId,
    });
    if (range.to.getTime() <= range.from.getTime()) {
      throw validationFailed([{ field: 'to', rule: 'afterFrom', message: 'must be after from' }]);
    }
    return this.dataSource.transaction(async (manager) => {
      const scope = scopeOf(subject, STAFF_READERS).narrowTo(organizationId);
      const leads = await LeadTables.leads
        .createQueryBuilder(manager, scope, 'lead')
        .andWhere('lead.createdAt >= :from AND lead.createdAt < :to', range)
        .getMany();
      const enquiries = await LeadTables.enquiries
        .createQueryBuilder(manager, scope, 'enquiry')
        .andWhere('enquiry.createdAt >= :from AND enquiry.createdAt < :to', range)
        .getCount();
      const byStatus = Object.fromEntries(
        Object.values(LeadStatus).map((status) => [
          status,
          leads.filter((lead) => lead.status === status).length,
        ]),
      ) as Record<LeadStatus, number>;
      const byChannel = Object.fromEntries(
        Object.values(EnquiryChannel).map((channel) => [
          channel,
          leads.filter((lead) => lead.channel === channel).length,
        ]),
      ) as Record<EnquiryChannel, number>;
      const responded = leads.filter((lead) => lead.firstRespondedAt !== null);
      const minutes = responded
        .map((lead) =>
          Math.round((lead.firstRespondedAt!.getTime() - lead.createdAt.getTime()) / 60_000),
        )
        .sort((a, b) => a - b);
      const middle = Math.floor(minutes.length / 2);
      return {
        leads: { created: leads.length, byStatus, byChannel },
        enquiries: { received: enquiries },
        firstResponse: {
          responded: responded.length,
          withinTarget: responded.filter(
            (lead) => lead.firstRespondedAt!.getTime() <= lead.firstResponseDueAt.getTime(),
          ).length,
          escalated: leads.filter((lead) => lead.escalatedAt !== null).length,
          medianMinutes:
            minutes.length === 0
              ? null
              : minutes.length % 2 === 1
                ? minutes[middle]!
                : Math.round((minutes[middle - 1]! + minutes[middle]!) / 2),
        },
      };
    });
  }
}
