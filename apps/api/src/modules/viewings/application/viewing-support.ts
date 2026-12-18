import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  ViewingAttendeeRole,
  ViewingSide,
  type ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import { IsNull, QueryFailedError, type EntityManager } from 'typeorm';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { OrganizationScope, type UserSubject } from '@/modules/authorization/public';
import { LeadWorkers, MemberCondition, ineligible } from '@/modules/leads/public';
import { activeMembersAmong } from '@/modules/organizations/public';
import { PropertyDirectory } from '@/modules/properties/public';
import { SLOT_PROBLEM_MESSAGES, periodOf, resolveSlot, type Slot } from '../domain/viewing-slot';
import type { ViewingAssignmentEntity, ViewingEntity } from '../infrastructure/viewing.entities';
import { ViewingTables } from '../infrastructure/viewing-tables';

/**
 * The scope a party who is not a member reaches an organization's viewing
 * with: the person viewing. The row is read by its id and the policy then
 * decides on the people named in it, never on membership.
 */
export function participantScope(organizationId?: string): OrganizationScope {
  return organizationId === undefined
    ? OrganizationScope.forSystem('participant-access')
    : OrganizationScope.forSystem('participant-access', [organizationId]);
}

/** Writes made on the organization's behalf once the use-case has authorized them. */
export function organizationScope(organizationId: string): OrganizationScope {
  return OrganizationScope.forSystem('event-reaction', [organizationId]);
}

export function attendeesOf(
  viewing: Pick<ViewingEntity, 'assigneeUserId' | 'secondAttendeeUserId'>,
): string[] {
  return [viewing.assigneeUserId, viewing.secondAttendeeUserId].filter(
    (userId): userId is string => userId !== null,
  );
}

export function viewingResource(viewing: ViewingEntity) {
  return {
    type: 'viewing' as const,
    organizationId: viewing.organizationId,
    seekerUserId: viewing.seekerUserId,
    attendeeUserIds: attendeesOf(viewing),
  };
}

/** Which side of the viewing the subject speaks for. */
export function sideOf(subject: UserSubject, viewing: ViewingEntity): ViewingSide {
  return subject.userId === viewing.seekerUserId ? ViewingSide.Seeker : ViewingSide.Organization;
}

/** Whether the subject sees the organization's own arrangements, such as the safety note. */
export function seesOrganizationSide(subject: UserSubject, viewing: ViewingEntity): boolean {
  return subject.memberships.some(
    (membership) => membership.organizationId === viewing.organizationId,
  );
}

/**
 * A viewing's slot on the property's clock (TRK-005). The zone is the
 * property's own, never the server's or the caller's. A slot must start in
 * the future.
 */
@Injectable()
export class ViewingSlots {
  constructor(private readonly properties: PropertyDirectory) {}

  async resolve(
    manager: EntityManager,
    propertyId: string,
    localStart: string,
    durationMinutes: number,
    now: Date,
  ): Promise<Slot> {
    const property = await this.properties.describe(manager, propertyId);
    const slot = resolveSlot(localStart, property?.timeZone ?? '', durationMinutes);
    if ('problem' in slot) {
      throw validationFailed([
        {
          field: slot.problem === 'duration_out_of_range' ? 'durationMinutes' : 'localStart',
          rule: slot.problem,
          message: SLOT_PROBLEM_MESSAGES[slot.problem],
        },
      ]);
    }
    if (slot.startsAt.getTime() <= now.getTime()) {
      throw validationFailed([
        { field: 'localStart', rule: 'future', message: 'must be in the future' },
      ]);
    }
    return slot;
  }
}

/** A change to a viewing a live tracking session depends on. */
export interface ViewingTaskChange {
  readonly viewingId: string;
  readonly organizationId: string;
  readonly at: Date;
}

export type ViewingTaskHook = (manager: EntityManager, change: ViewingTaskChange) => Promise<void>;

/**
 * Told, inside the transaction that changed it, whenever a viewing's status,
 * slot or attendees change. Live tracking registers here, so a session ends
 * in the same commit as the task it was bounded by (INV-C2, INV-C4).
 */
@Injectable()
export class ViewingTaskHooks {
  private readonly hooks: ViewingTaskHook[] = [];

  onChange(hook: ViewingTaskHook): void {
    this.hooks.push(hook);
  }

  async changed(manager: EntityManager, change: ViewingTaskChange): Promise<void> {
    for (const hook of this.hooks) {
      await hook(manager, change);
    }
  }
}

/** What live tracking may know of a viewing: the task a session is bounded by. */
export interface ViewingTaskFacts {
  readonly id: string;
  readonly organizationId: string;
  readonly listingId: string;
  readonly propertyId: string;
  readonly seekerUserId: string;
  readonly status: ViewingStatus;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly assigneeUserId: string | null;
  readonly secondAttendeeUserId: string | null;
}

@Injectable()
export class ViewingDirectory {
  /**
   * The viewing as live tracking must judge it now. An attendee who has left
   * the organization is not on it from the commit that removed them, before
   * the removal's event reaches the viewing itself (ORG-012, INV-C4): nothing
   * more is shown to them, and nothing they share is accepted.
   */
  async task(
    manager: EntityManager,
    viewingId: string,
    lock = false,
  ): Promise<ViewingTaskFacts | null> {
    const viewing = await ViewingTables.viewings.findOne(
      manager,
      participantScope(),
      { id: viewingId },
      lock ? { lock: 'pessimistic_write' } : {},
    );
    if (!viewing) {
      return null;
    }
    const attendees = [viewing.assigneeUserId, viewing.secondAttendeeUserId].filter(
      (userId): userId is string => userId !== null,
    );
    const members = await activeMembersAmong(manager, viewing.organizationId, attendees);
    const stillMember = (userId: string | null) =>
      userId !== null && members.has(userId) ? userId : null;
    return {
      id: viewing.id,
      organizationId: viewing.organizationId,
      listingId: viewing.listingId,
      propertyId: viewing.propertyId,
      seekerUserId: viewing.seekerUserId,
      status: viewing.status,
      startsAt: viewing.startsAt,
      endsAt: viewing.endsAt,
      assigneeUserId: stillMember(viewing.assigneeUserId),
      secondAttendeeUserId: stillMember(viewing.secondAttendeeUserId),
    };
  }

  /** Every viewing an attendee is on, for a module that ends what depends on them. */
  async attendedBy(manager: EntityManager, userId: string): Promise<string[]> {
    const rows = await ViewingTables.assignments.find(manager, participantScope(), {
      where: { userId, endedAt: IsNull() },
    });
    return [...new Set(rows.map((row) => row.viewingId))];
  }
}

/** The attendee overlap constraint, from whichever statement tripped it. */
export function isAttendeeOverlap(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError: unknown = error.driverError;
  return (
    typeof driverError === 'object' &&
    driverError !== null &&
    'code' in driverError &&
    'constraint' in driverError &&
    driverError.code === '23P01' &&
    driverError.constraint === 'viewing_assignments_no_overlap'
  );
}

export function attendeeUnavailable(): AppError {
  return new AppError(
    ErrorCode.ATTENDEE_UNAVAILABLE,
    'Someone named is already attending another viewing at that time.',
  );
}

/**
 * Who attends a viewing, and their calendars (TRK-003, TRK-009, TRK-010).
 *
 * A current assignment blocks its person's calendar for the slot; the
 * database refuses a second current assignment overlapping it
 * (`viewing_assignments_no_overlap`), so two viewings at once cannot both
 * hold the same person however the requests interleave. Every assignment
 * is kept: replacing one ends it, it is never deleted.
 */
@Injectable()
export class Attendance {
  constructor(private readonly workers: LeadWorkers) {}

  /**
   * Who may attend for the organization. The responsible assignee meets
   * every condition a lead's assignee does, licence included. A second
   * attendee is there for safety, so needs no practising licence, but is
   * still an active member who works leads, in an active account.
   */
  async ensureEligible(
    manager: EntityManager,
    organizationId: string,
    assigneeUserId: string,
    secondAttendeeUserId: string | null,
    at: Date,
  ): Promise<void> {
    const unmet = await this.workers.unmetConditions(manager, organizationId, assigneeUserId, at);
    if (secondAttendeeUserId !== null) {
      const second = await this.workers.unmetConditions(
        manager,
        organizationId,
        secondAttendeeUserId,
        at,
      );
      unmet.push(...second.filter((condition) => condition !== MemberCondition.LicenceValid));
    }
    if (unmet.length > 0) {
      throw ineligible(unmet);
    }
  }

  current(manager: EntityManager, viewing: ViewingEntity): Promise<ViewingAssignmentEntity[]> {
    return ViewingTables.assignments.find(manager, organizationScope(viewing.organizationId), {
      where: { viewingId: viewing.id, endedAt: IsNull() },
    });
  }

  /**
   * Makes the current attendees exactly these. Anyone no longer attending in
   * the same role has their assignment ended; anyone new is assigned for the
   * viewing's slot.
   */
  async replace(
    manager: EntityManager,
    viewing: ViewingEntity,
    attendees: { assigneeUserId: string | null; secondAttendeeUserId: string | null },
    actorUserId: string | null,
    at: Date,
  ): Promise<void> {
    const scope = organizationScope(viewing.organizationId);
    const wanted = new Map<ViewingAttendeeRole, string | null>([
      [ViewingAttendeeRole.Assignee, attendees.assigneeUserId],
      [ViewingAttendeeRole.SecondAttendee, attendees.secondAttendeeUserId],
    ]);
    const current = await this.current(manager, viewing);
    // End first, so a person moving from one role to the other is not
    // counted twice against their own calendar.
    for (const row of current) {
      if (wanted.get(row.role) !== row.userId) {
        await ViewingTables.assignments.update(manager, scope, { id: row.id }, { endedAt: at });
      }
    }
    for (const [role, userId] of wanted) {
      if (userId === null || current.some((row) => row.role === role && row.userId === userId)) {
        continue;
      }
      await ViewingTables.assignments.insert(manager, scope, {
        id: randomUUID(),
        organizationId: viewing.organizationId,
        viewingId: viewing.id,
        userId,
        role,
        period: periodOf(viewing),
        assignedAt: at,
        assignedBy: actorUserId,
        endedAt: null,
      });
    }
  }

  /** The current attendees' calendars move with the viewing's slot. */
  async moveTo(manager: EntityManager, viewing: ViewingEntity, slot: Slot): Promise<void> {
    await ViewingTables.assignments.update(
      manager,
      organizationScope(viewing.organizationId),
      { viewingId: viewing.id, endedAt: IsNull() },
      { period: periodOf(slot) },
    );
  }

  /** A viewing that is over frees its attendees' calendars; the history stays. */
  async endAll(manager: EntityManager, viewing: ViewingEntity, at: Date): Promise<void> {
    await ViewingTables.assignments.update(
      manager,
      organizationScope(viewing.organizationId),
      { viewingId: viewing.id, endedAt: IsNull() },
      { endedAt: at },
    );
  }
}
