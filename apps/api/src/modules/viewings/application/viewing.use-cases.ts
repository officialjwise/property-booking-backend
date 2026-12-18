import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  NotificationKind,
  PlatformRole,
  ViewingSide,
  ViewingStatus,
  type CursorPage,
  type CursorPageQuery,
  type MyViewingsQuery,
  type ViewingCancellationReason,
  type ViewingOutcome,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runWithConflictRetry } from '@/common/database/transaction';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { LeadDirectory } from '@/modules/leads/public';
import { ListingDirectory, type ListingFacts } from '@/modules/listings/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import {
  confirmingSide,
  isLiveViewing,
  isOpenViewing,
  mayComplete,
  mayPropose,
} from '../domain/viewing-lifecycle';
import type { ViewingAssignmentEntity, ViewingEntity } from '../infrastructure/viewing.entities';
import { ViewingNotifications } from './viewing-notifications';
import { ViewingTables } from '../infrastructure/viewing-tables';
import {
  Attendance,
  ViewingSlots,
  ViewingTaskHooks,
  attendeeUnavailable,
  isAttendeeOverlap,
  organizationScope,
  participantScope,
  seesOrganizationSide,
  sideOf,
  viewingResource,
} from './viewing-support';
import { ViewingSettingsReader } from './viewing-settings.use-cases';

export const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** A viewing as one reader sees it. */
export interface ViewingRecord {
  readonly viewing: ViewingEntity;
  readonly listingTitle: string;
  /** Whether the reader sees the organization's own arrangements, such as the safety note. */
  readonly organizationSide: boolean;
}

/** Puts the listing's title on viewings. */
@Injectable()
export class ViewingNames {
  constructor(private readonly listings: ListingDirectory) {}

  async describe(
    manager: EntityManager,
    viewings: readonly ViewingEntity[],
    reader: UserSubject,
  ): Promise<ViewingRecord[]> {
    const titles = await this.listings.titlesOf(
      manager,
      viewings.map((viewing) => viewing.listingId),
    );
    return viewings.map((viewing) => ({
      viewing,
      listingTitle: titles.get(viewing.listingId) ?? '',
      organizationSide: seesOrganizationSide(reader, viewing),
    }));
  }

  async one(
    manager: EntityManager,
    viewing: ViewingEntity,
    reader: UserSubject,
  ): Promise<ViewingRecord> {
    const [record] = await this.describe(manager, [viewing], reader);
    return record!;
  }
}

/** Loads a viewing the subject may act on, re-reading memberships first. */
async function loadViewing(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  viewingId: string,
  action: Action,
  lock = false,
): Promise<{ viewing: ViewingEntity; actor: UserSubject }> {
  const viewing = await ViewingTables.viewings.findOne(
    manager,
    participantScope(),
    { id: viewingId },
    lock ? { lock: 'pessimistic_write' } : {},
  );
  if (!viewing) {
    throw notFound('Viewing');
  }
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, viewingResource(viewing));
  return { viewing, actor };
}

async function reload(manager: EntityManager, viewing: ViewingEntity): Promise<ViewingEntity> {
  const fresh = await ViewingTables.viewings.findOne(
    manager,
    organizationScope(viewing.organizationId),
    { id: viewing.id },
  );
  return fresh!;
}

function stateInvalid(message: string): AppError {
  return new AppError(ErrorCode.VIEWING_STATE_INVALID, message);
}

async function publishedListing(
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

/** One open viewing per enquiry; the database's unique index is the backstop. */
async function ensureNoOpenViewing(manager: EntityManager, organizationId: string, leadId: string) {
  const open = await ViewingTables.viewings.find(manager, organizationScope(organizationId), {
    where: { leadId },
  });
  if (open.some((viewing) => isOpenViewing(viewing.status))) {
    throw stateInvalid(
      'There is already an open viewing for this enquiry: propose a new time on it instead.',
    );
  }
}

/** How many times a calendar write runs, counting the first. */
export const CALENDAR_ATTEMPTS = 5;

/**
 * A transaction that writes attendees' calendars (TRK-003). Two that insert
 * clashing assignments at the same instant can each find the other's row in
 * the exclusion constraint and wait on it, and the engine breaks the tie by
 * aborting one with a deadlock. That one runs again, and then meets the
 * winner's row and is refused as a clash, or finds it gone and succeeds.
 *
 * The deadlocks these transactions meet are that wait ("while checking
 * exclusion constraint"), and only a clash waits there: one that loses all
 * five attempts was racing another request for the same person's time, and
 * is refused as that clash (`ATTENDEE_UNAVAILABLE`). The requester never
 * sees the deadlock itself. Each deadlock costs the
 * engine's `deadlock_timeout` (a second) before it is broken, which is why
 * the budget is five and not the stay path's ten.
 */
function calendarTransaction<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
): Promise<T> {
  return runWithConflictRetry(dataSource, work, {
    maxAttempts: CALENDAR_ATTEMPTS,
    refusal: attendeeUnavailable,
  });
}

/** Runs work that may trip an attendee's calendar, naming the clash for what it is. */
async function mappingCalendarClash<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isAttendeeOverlap(error)) {
      throw attendeeUnavailable();
    }
    throw error;
  }
}

/**
 * `POST /viewing-requests`. TRK-001, TRK-002, TRK-005. The person who has
 * enquired about a published listing asks to see it at a time on the
 * property's clock. The organization confirms it or proposes another. A
 * viewing is an appointment and sets nothing aside (TRK-004).
 */
@Injectable()
export class RequestViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly leads: LeadDirectory,
    private readonly slots: ViewingSlots,
    private readonly names: ViewingNames,
    private readonly notifications: ViewingNotifications,
  ) {}

  async execute(
    subject: UserSubject,
    input: { listingId: string; localStart: string; durationMinutes: number },
  ): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await publishedListing(manager, this.listings, input.listingId);
      this.authorization.ensure(subject, Action.ViewingRequest, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      const now = this.clock.now();
      const lead = await this.leads.openLeadOf(manager, subject.userId, listing.id, true);
      if (!lead) {
        throw new AppError(
          ErrorCode.ENQUIRY_REQUIRED,
          'Send an enquiry about this listing first: a viewing is arranged in its conversation.',
        );
      }
      const slot = await this.slots.resolve(
        manager,
        listing.propertyId,
        input.localStart,
        input.durationMinutes,
        now,
      );
      await ensureNoOpenViewing(manager, listing.organizationId, lead.id);
      const viewing = await ViewingTables.viewings.insert(
        manager,
        organizationScope(listing.organizationId),
        {
          id: randomUUID(),
          organizationId: listing.organizationId,
          listingId: listing.id,
          propertyId: listing.propertyId,
          leadId: lead.id,
          conversationId: lead.conversationId,
          seekerUserId: subject.userId,
          status: ViewingStatus.Requested,
          timeZone: slot.timeZone,
          localStart: slot.localStart,
          durationMinutes: slot.durationMinutes,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          accompanied: true,
          safetyNote: null,
          assigneeUserId: null,
          secondAttendeeUserId: null,
          cancellationReason: null,
          cancellationNote: null,
          cancelledSide: null,
          cancelledBy: null,
          cancelledAt: null,
          outcome: null,
          completedAt: null,
          createdBy: subject.userId,
          createdAt: now,
          updatedAt: now,
          version: 1,
        },
      );
      await this.notifications.announce(manager, viewing, {
        kind: NotificationKind.ViewingRequested,
        by: ViewingSide.Seeker,
        actorUserId: subject.userId,
      });
      return this.names.one(manager, viewing, subject);
    });
  }
}

/**
 * `POST /leads/{leadId}/viewings`. TRK-001, TRK-003, TRK-005 to TRK-010. The
 * organization proposes a time for the person to confirm, optionally naming
 * who attends. Anyone named must be eligible and free at that time.
 */
@Injectable()
export class CreateViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly leads: LeadDirectory,
    private readonly slots: ViewingSlots,
    private readonly attendance: Attendance,
    private readonly names: ViewingNames,
    private readonly notifications: ViewingNotifications,
  ) {}

  async execute(
    subject: UserSubject,
    leadId: string,
    input: {
      localStart: string;
      durationMinutes: number;
      assigneeUserId: string | null;
      secondAttendeeUserId: string | null;
      accompanied: boolean;
      safetyNote: string | null;
    },
  ): Promise<ViewingRecord> {
    return mappingCalendarClash(() =>
      calendarTransaction(this.dataSource, async (manager) => {
        const lead = await this.leads.facts(manager, leadId, true);
        if (!lead) {
          throw notFound('Lead');
        }
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.ViewingCreate, {
          type: 'lead',
          organizationId: lead.organizationId,
          seekerUserId: lead.seekerUserId,
        });
        if (!lead.open) {
          throw new AppError(ErrorCode.LEAD_STATE_INVALID, 'The lead is closed.');
        }
        validAttendees(input.assigneeUserId, input.secondAttendeeUserId);
        const now = this.clock.now();
        const listing = await publishedListing(manager, this.listings, lead.listingId);
        const slot = await this.slots.resolve(
          manager,
          listing.propertyId,
          input.localStart,
          input.durationMinutes,
          now,
        );
        await ensureNoOpenViewing(manager, lead.organizationId, lead.id);
        if (input.assigneeUserId !== null) {
          await this.attendance.ensureEligible(
            manager,
            lead.organizationId,
            input.assigneeUserId,
            input.secondAttendeeUserId,
            now,
          );
        }
        const viewing = await ViewingTables.viewings.insert(
          manager,
          organizationScope(lead.organizationId),
          {
            id: randomUUID(),
            organizationId: lead.organizationId,
            listingId: listing.id,
            propertyId: listing.propertyId,
            leadId: lead.id,
            conversationId: lead.conversationId,
            seekerUserId: lead.seekerUserId,
            status: ViewingStatus.Proposed,
            timeZone: slot.timeZone,
            localStart: slot.localStart,
            durationMinutes: slot.durationMinutes,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            accompanied: input.accompanied,
            safetyNote: input.safetyNote,
            assigneeUserId: input.assigneeUserId,
            secondAttendeeUserId: input.secondAttendeeUserId,
            cancellationReason: null,
            cancellationNote: null,
            cancelledSide: null,
            cancelledBy: null,
            cancelledAt: null,
            outcome: null,
            completedAt: null,
            createdBy: actor.userId,
            createdAt: now,
            updatedAt: now,
            version: 1,
          },
        );
        if (input.assigneeUserId !== null) {
          await this.attendance.replace(manager, viewing, input, actor.userId, now);
          await this.recordAssignment(manager, actor, viewing);
        }
        await this.notifications.announce(manager, viewing, {
          kind: NotificationKind.ViewingProposed,
          by: ViewingSide.Organization,
          actorUserId: actor.userId,
        });
        return this.names.one(manager, viewing, actor);
      }),
    );
  }

  private recordAssignment(
    manager: EntityManager,
    actor: UserSubject,
    viewing: ViewingEntity,
  ): Promise<void> {
    return this.audit.record(
      {
        action: AuditAction.ViewingAssigned,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: viewing.organizationId,
        targetType: 'viewing',
        targetId: viewing.id,
        metadata: {
          assigneeUserId: viewing.assigneeUserId,
          secondAttendeeUserId: viewing.secondAttendeeUserId,
        },
      },
      manager,
    );
  }
}

function validAttendees(assigneeUserId: string | null, secondAttendeeUserId: string | null): void {
  if (secondAttendeeUserId !== null && assigneeUserId === null) {
    throw validationFailed([
      {
        field: 'secondAttendeeUserId',
        rule: 'needsAssignee',
        message: 'a second attendee goes with an assignee',
      },
    ]);
  }
  if (secondAttendeeUserId !== null && secondAttendeeUserId === assigneeUserId) {
    throw validationFailed([
      {
        field: 'secondAttendeeUserId',
        rule: 'distinct',
        message: 'must be someone other than the assignee',
      },
    ]);
  }
}

/** `GET /viewings/{viewingId}`. The person viewing, and the organization's members. */
@Injectable()
export class GetViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly names: ViewingNames,
  ) {}

  async execute(subject: UserSubject, viewingId: string): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing, actor } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingRead,
      );
      return this.names.one(manager, viewing, actor);
    });
  }
}

/**
 * `GET /organizations/{organizationId}/viewings` and `GET /me/viewings`, in
 * the order they happen. TRK-011.
 */
@Injectable()
export class ListViewingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly names: ViewingNames,
  ) {}

  async forOrganization(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery & {
      readonly status?: ViewingStatus;
      readonly attendeeUserId?: string;
      readonly from?: Date;
      readonly to?: Date;
    },
  ): Promise<CursorPage<ViewingRecord>> {
    this.authorization.ensure(subject, Action.ViewingList, {
      type: 'organization',
      id: organizationId,
    });
    return this.dataSource.transaction(async (manager) => {
      const builder = ViewingTables.viewings.createQueryBuilder(
        manager,
        scopeOf(subject, STAFF_READERS).narrowTo(organizationId),
        'viewing',
      );
      if (query.status) {
        builder.andWhere('viewing.status = :status', { status: query.status });
      }
      if (query.attendeeUserId) {
        builder.andWhere(
          '(viewing.assigneeUserId = :attendee OR viewing.secondAttendeeUserId = :attendee)',
          { attendee: query.attendeeUserId },
        );
      }
      if (query.from) {
        builder.andWhere('viewing.endsAt > :from', { from: query.from });
      }
      if (query.to) {
        builder.andWhere('viewing.startsAt < :to', { to: query.to });
      }
      return this.page(manager, builder, query, subject);
    });
  }

  async mine(subject: UserSubject, query: MyViewingsQuery): Promise<CursorPage<ViewingRecord>> {
    this.authorization.ensure(subject, Action.ViewingListOwn, { type: 'user', id: subject.userId });
    return this.dataSource.transaction(async (manager) => {
      const builder = ViewingTables.viewings
        .createQueryBuilder(manager, participantScope(), 'viewing')
        .andWhere('viewing.seekerUserId = :seeker', { seeker: subject.userId });
      if (query.status !== undefined) {
        builder.andWhere('viewing.status IN (:...statuses)', { statuses: query.status });
      }
      return this.page(manager, builder, query, subject);
    });
  }

  private async page(
    manager: EntityManager,
    builder: ReturnType<typeof ViewingTables.viewings.createQueryBuilder>,
    query: CursorPageQuery,
    reader: UserSubject,
  ): Promise<CursorPage<ViewingRecord>> {
    const rows = await keysetPage(builder, 'viewing', 'startsAt', query, 'ASC').getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.startsAt, id: row.id }),
      (row) => row,
    );
    return {
      items: await this.names.describe(manager, page.items, reader),
      pageInfo: page.pageInfo,
    };
  }
}

/** `PATCH /viewings/{viewingId}`: the organization's own arrangements (TRK-007). */
@Injectable()
export class UpdateViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly names: ViewingNames,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    input: { accompanied?: boolean; safetyNote?: string | null },
  ): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing, actor } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingUpdate,
        true,
      );
      if (!isOpenViewing(viewing.status)) {
        throw stateInvalid(`The viewing is ${viewing.status}.`);
      }
      await ViewingTables.viewings.update(
        manager,
        organizationScope(viewing.organizationId),
        { id: viewing.id },
        {
          ...(input.accompanied === undefined ? {} : { accompanied: input.accompanied }),
          ...(input.safetyNote === undefined ? {} : { safetyNote: input.safetyNote }),
          updatedAt: this.clock.now(),
          version: viewing.version + 1,
        },
      );
      return this.names.one(manager, await reload(manager, viewing), actor);
    });
  }
}

/**
 * `POST /viewings/{viewingId}/proposals`. TRK-002, TRK-005. Either side
 * suggests a different time; the other confirms it. A confirmed viewing
 * moved this way needs confirming again, and its attendees' calendars move
 * with it. Live tracking on the old time ends (INV-C4).
 */
@Injectable()
export class ProposeViewingTimeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly slots: ViewingSlots,
    private readonly attendance: Attendance,
    private readonly hooks: ViewingTaskHooks,
    private readonly names: ViewingNames,
    private readonly notifications: ViewingNotifications,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    input: { localStart?: string; durationMinutes?: number },
  ): Promise<ViewingRecord> {
    return mappingCalendarClash(() =>
      calendarTransaction(this.dataSource, async (manager) => {
        const { viewing, actor } = await loadViewing(
          manager,
          this.authorization,
          subject,
          viewingId,
          Action.ViewingPropose,
          true,
        );
        if (!mayPropose(viewing.status)) {
          throw stateInvalid(`A ${viewing.status} viewing cannot be moved.`);
        }
        const now = this.clock.now();
        const slot = await this.slots.resolve(
          manager,
          viewing.propertyId,
          input.localStart ?? viewing.localStart,
          input.durationMinutes ?? viewing.durationMinutes,
          now,
        );
        // Whoever suggests the time, the other side confirms it.
        const status =
          sideOf(actor, viewing) === ViewingSide.Seeker
            ? ViewingStatus.Requested
            : ViewingStatus.Proposed;
        await ViewingTables.viewings.update(
          manager,
          organizationScope(viewing.organizationId),
          { id: viewing.id },
          {
            status,
            timeZone: slot.timeZone,
            localStart: slot.localStart,
            durationMinutes: slot.durationMinutes,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            updatedAt: now,
            version: viewing.version + 1,
          },
        );
        await this.attendance.moveTo(manager, viewing, slot);
        await this.hooks.changed(manager, {
          viewingId: viewing.id,
          organizationId: viewing.organizationId,
          at: now,
        });
        const moved = await reload(manager, viewing);
        await this.notifications.announce(manager, moved, {
          kind:
            status === ViewingStatus.Requested
              ? NotificationKind.ViewingRequested
              : NotificationKind.ViewingProposed,
          by: sideOf(actor, viewing),
          actorUserId: actor.userId,
        });
        return this.names.one(manager, moved, actor);
      }),
    );
  }
}

/**
 * `POST /viewings/{viewingId}/confirmations`. TRK-002, TRK-006, TRK-007. The
 * side that did not suggest the time agrees to it: the organization a
 * requested time, the person a proposed one. Someone eligible must be
 * assigned to attend, and a second attendee where the organization requires
 * two. Confirming moves the lead along and releases the precise address to
 * the person (PROP-037).
 */
/** A confirmed viewing as a fact, for analytics and referral attribution. */
export const ViewingFactEvent = {
  Confirmed: 'viewing.confirmed',
} as const;

@Injectable()
export class ConfirmViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly attendance: Attendance,
    private readonly settings: ViewingSettingsReader,
    private readonly leads: LeadDirectory,
    private readonly hooks: ViewingTaskHooks,
    private readonly names: ViewingNames,
    private readonly outbox: OutboxService,
    private readonly notifications: ViewingNotifications,
  ) {}

  async execute(subject: UserSubject, viewingId: string): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing, actor } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingConfirm,
        true,
      );
      const confirmer = confirmingSide(viewing.status);
      if (confirmer === null) {
        throw stateInvalid(`A ${viewing.status} viewing is not awaiting confirmation.`);
      }
      if (sideOf(actor, viewing) !== confirmer) {
        throw stateInvalid('A time is confirmed by the side that did not suggest it.');
      }
      const now = this.clock.now();
      if (viewing.startsAt.getTime() <= now.getTime()) {
        throw stateInvalid('That time has passed: propose another.');
      }
      if (viewing.assigneeUserId === null) {
        throw stateInvalid('Nobody is assigned to attend yet.');
      }
      const { requireTwoPersonAttendance } = await this.settings.of(
        manager,
        viewing.organizationId,
      );
      if (requireTwoPersonAttendance && viewing.secondAttendeeUserId === null) {
        throw stateInvalid('This organization requires a second attendee at every viewing.');
      }
      // Eligibility is of now, not of when they were named.
      await this.attendance.ensureEligible(
        manager,
        viewing.organizationId,
        viewing.assigneeUserId,
        viewing.secondAttendeeUserId,
        now,
      );
      await ViewingTables.viewings.update(
        manager,
        organizationScope(viewing.organizationId),
        { id: viewing.id },
        { status: ViewingStatus.Confirmed, updatedAt: now, version: viewing.version + 1 },
      );
      await this.leads.advance(manager, viewing.leadId, 'viewing_confirmed', actor.userId, now);
      await this.hooks.changed(manager, {
        viewingId: viewing.id,
        organizationId: viewing.organizationId,
        at: now,
      });
      // The confirmation as a fact, for analytics and referral attribution
      // (ANL-002, PRT-019): the seeker's, whichever side agreed last.
      const lead = await this.leads.facts(manager, viewing.leadId);
      await this.outbox.publish(
        {
          aggregateType: 'viewing',
          aggregateId: viewing.id,
          eventType: ViewingFactEvent.Confirmed,
          payload: {
            viewingId: viewing.id,
            leadId: viewing.leadId,
            listingId: viewing.listingId,
            organizationId: viewing.organizationId,
            seekerUserId: viewing.seekerUserId,
            intent: lead!.intent,
            at: now.toISOString(),
          },
        },
        manager,
      );
      const confirmed = await reload(manager, viewing);
      await this.notifications.announce(manager, confirmed, {
        kind: NotificationKind.ViewingConfirmed,
        by: confirmer,
        actorUserId: actor.userId,
      });
      return this.names.one(manager, confirmed, actor);
    });
  }
}

/**
 * `POST /viewings/{viewingId}/cancellations`. TRK-002. Either side, with a
 * reason, before it is over. The attendees' calendars are freed and any
 * live tracking ends in the same commit (INV-C4).
 */
@Injectable()
export class CancelViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly attendance: Attendance,
    private readonly hooks: ViewingTaskHooks,
    private readonly names: ViewingNames,
    private readonly notifications: ViewingNotifications,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    input: { reason: ViewingCancellationReason; note: string | null },
  ): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing, actor } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingCancel,
        true,
      );
      if (!isOpenViewing(viewing.status)) {
        throw stateInvalid(`The viewing is already ${viewing.status}.`);
      }
      const now = this.clock.now();
      const side = sideOf(actor, viewing);
      await ViewingTables.viewings.update(
        manager,
        organizationScope(viewing.organizationId),
        { id: viewing.id },
        {
          status: ViewingStatus.Cancelled,
          cancellationReason: input.reason,
          cancellationNote: input.note,
          cancelledSide: side,
          cancelledBy: actor.userId,
          cancelledAt: now,
          updatedAt: now,
          version: viewing.version + 1,
        },
      );
      await this.attendance.endAll(manager, viewing, now);
      await this.audit.record(
        {
          action: AuditAction.ViewingCancelled,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: viewing.organizationId,
          targetType: 'viewing',
          targetId: viewing.id,
          metadata: { reason: input.reason, side },
        },
        manager,
      );
      await this.hooks.changed(manager, {
        viewingId: viewing.id,
        organizationId: viewing.organizationId,
        at: now,
      });
      const cancelled = await reload(manager, viewing);
      await this.notifications.announce(manager, cancelled, {
        kind: NotificationKind.ViewingCancelled,
        by: side,
        actorUserId: actor.userId,
        reason: input.reason,
      });
      return this.names.one(manager, cancelled, actor);
    });
  }
}

/**
 * `POST /viewings/{viewingId}/completions`. TRK-002. The organization
 * records how a viewing that has begun ended: completed, or the person did
 * not come. Calendars are freed and live tracking ends (INV-C4).
 */
@Injectable()
export class CompleteViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly attendance: Attendance,
    private readonly hooks: ViewingTaskHooks,
    private readonly names: ViewingNames,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    outcome: ViewingOutcome,
  ): Promise<ViewingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing, actor } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingComplete,
        true,
      );
      if (!mayComplete(viewing.status)) {
        throw stateInvalid(`A ${viewing.status} viewing cannot be completed.`);
      }
      const now = this.clock.now();
      if (now.getTime() < viewing.startsAt.getTime()) {
        throw stateInvalid('The viewing has not started yet.');
      }
      await ViewingTables.viewings.update(
        manager,
        organizationScope(viewing.organizationId),
        { id: viewing.id },
        {
          status: outcome,
          outcome,
          completedAt: now,
          updatedAt: now,
          version: viewing.version + 1,
        },
      );
      await this.attendance.endAll(manager, viewing, now);
      await this.audit.record(
        {
          action: AuditAction.ViewingCompleted,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: viewing.organizationId,
          targetType: 'viewing',
          targetId: viewing.id,
          metadata: { outcome },
        },
        manager,
      );
      await this.hooks.changed(manager, {
        viewingId: viewing.id,
        organizationId: viewing.organizationId,
        at: now,
      });
      return this.names.one(manager, await reload(manager, viewing), actor);
    });
  }
}

/**
 * `PUT /viewings/{viewingId}/assignment`. TRK-003, TRK-009, TRK-010. Names who
 * attends, replacing whoever did. Each must be eligible now and free for
 * the slot; the database refuses a clash in anyone's calendar. Replacing
 * the assignee ends any live tracking they were sharing (INV-C5).
 */
@Injectable()
export class AssignViewingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly attendance: Attendance,
    private readonly settings: ViewingSettingsReader,
    private readonly hooks: ViewingTaskHooks,
    private readonly names: ViewingNames,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    input: { assigneeUserId: string; secondAttendeeUserId: string | null },
  ): Promise<ViewingRecord> {
    return mappingCalendarClash(() =>
      calendarTransaction(this.dataSource, async (manager) => {
        const { viewing, actor } = await loadViewing(
          manager,
          this.authorization,
          subject,
          viewingId,
          Action.ViewingAssign,
          true,
        );
        if (!isOpenViewing(viewing.status)) {
          throw stateInvalid(`The viewing is ${viewing.status}.`);
        }
        validAttendees(input.assigneeUserId, input.secondAttendeeUserId);
        const now = this.clock.now();
        if (isLiveViewing(viewing.status) && input.secondAttendeeUserId === null) {
          const { requireTwoPersonAttendance } = await this.settings.of(
            manager,
            viewing.organizationId,
          );
          if (requireTwoPersonAttendance) {
            throw stateInvalid('This organization requires a second attendee at every viewing.');
          }
        }
        await this.attendance.ensureEligible(
          manager,
          viewing.organizationId,
          input.assigneeUserId,
          input.secondAttendeeUserId,
          now,
        );
        await this.attendance.replace(manager, viewing, input, actor.userId, now);
        await ViewingTables.viewings.update(
          manager,
          organizationScope(viewing.organizationId),
          { id: viewing.id },
          {
            assigneeUserId: input.assigneeUserId,
            secondAttendeeUserId: input.secondAttendeeUserId,
            updatedAt: now,
            version: viewing.version + 1,
          },
        );
        await this.audit.record(
          {
            action: AuditAction.ViewingAssigned,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: viewing.organizationId,
            targetType: 'viewing',
            targetId: viewing.id,
            metadata: {
              assigneeUserId: input.assigneeUserId,
              secondAttendeeUserId: input.secondAttendeeUserId,
              previousAssigneeUserId: viewing.assigneeUserId,
            },
          },
          manager,
        );
        await this.hooks.changed(manager, {
          viewingId: viewing.id,
          organizationId: viewing.organizationId,
          at: now,
        });
        return this.names.one(manager, await reload(manager, viewing), actor);
      }),
    );
  }
}

/** `GET /viewings/{viewingId}/assignments`: everyone ever assigned, oldest first (TRK-009). */
@Injectable()
export class ListViewingAssignmentsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<ViewingAssignmentEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const { viewing } = await loadViewing(
        manager,
        this.authorization,
        subject,
        viewingId,
        Action.ViewingAssignmentList,
      );
      const rows = await keysetPage(
        ViewingTables.assignments
          .createQueryBuilder(manager, participantScope(viewing.organizationId), 'assignment')
          .andWhere('assignment.viewingId = :viewingId', { viewingId: viewing.id }),
        'assignment',
        'assignedAt',
        query,
        'ASC',
      ).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.assignedAt, id: row.id }),
        (row) => row,
      );
    });
  }
}
