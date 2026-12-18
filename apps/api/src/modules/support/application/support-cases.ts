import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  PlatformRole,
  asUuid,
  SupportCaseCategory,
  SupportCaseEntryKind,
  SupportCaseEvent,
  SupportCaseState,
  SupportCaseSubjectType,
  type CursorPage,
  type CursorPageQuery,
  type MySupportCasesQuery,
  type SupportCaseSubject,
  type SupportCasesQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  type SupportCaseResource,
  type UserSubject,
} from '@/modules/authorization/public';
import { BookingDirectory } from '@/modules/bookings/public';
import { AccountWarnings, StaffRoster } from '@/modules/identity/public';
import { SupportCaseEntryEntity } from '../infrastructure/support-case-entry.entity';
import { SupportCaseEntity } from '../infrastructure/support-case.entity';

/** Who may be given a case: the staff who work them. */
const SUPPORT_STAFF = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** A case, and whether the reader sees it as staff do. */
export interface SupportCaseRecord {
  readonly supportCase: SupportCaseEntity;
  readonly staffView: boolean;
}

/** An entry, and whether the reader sees it as staff do. */
export interface SupportCaseEntryRecord {
  readonly entry: SupportCaseEntryEntity;
  readonly staffView: boolean;
}

export interface OpenSupportCaseInput {
  readonly category: SupportCaseCategory;
  readonly subject?: SupportCaseSubject;
  readonly title: string;
  readonly message: string;
}

export interface SupportCaseChange {
  readonly state?: SupportCaseState;
  /** `null` takes the case back; absent leaves it as it is. */
  readonly assigneeId?: string | null;
}

const resourceOf = (supportCase: SupportCaseEntity): SupportCaseResource => ({
  type: 'support_case',
  requesterId: supportCase.requesterId,
});

/** Locks a case for a change to it or its history, so its entries and state move in one order. */
async function lockCase(manager: EntityManager, caseId: string): Promise<SupportCaseEntity | null> {
  return manager
    .getRepository(SupportCaseEntity)
    .findOne({ where: { id: caseId }, lock: { mode: 'pessimistic_write' } });
}

function entry(
  supportCase: SupportCaseEntity,
  author: UserSubject,
  fields: Pick<SupportCaseEntryEntity, 'kind' | 'body' | 'event' | 'details' | 'createdAt'>,
): SupportCaseEntryEntity {
  return {
    id: randomUUID(),
    caseId: supportCase.id,
    authorId: author.userId,
    fromStaff: author.userId !== supportCase.requesterId,
    ...fields,
  };
}

/**
 * `POST /support-cases`. ADM-024.
 *
 * Anyone signed in opens a case about something of theirs, with its first
 * message, in one transaction. A subject that is not the requester's reads
 * as absent, so a case cannot be used to learn whether someone else's
 * reservation or warning exists. An appeal names its warning (ADM-022), and
 * a warning has one open appeal at a time: the database's
 * `support_cases_one_open_appeal`.
 */
@Injectable()
export class OpenSupportCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly bookings: BookingDirectory,
    private readonly warnings: AccountWarnings,
  ) {}

  execute(subject: UserSubject, input: OpenSupportCaseInput): Promise<SupportCaseRecord> {
    this.authorization.ensure(subject, Action.SupportCaseOpen, {
      type: 'user',
      id: subject.userId,
    });
    const about: SupportCaseSubject = input.subject ?? {
      type: SupportCaseSubjectType.Account,
      id: asUuid(subject.userId),
    };
    const isAppeal = input.category === SupportCaseCategory.Appeal;
    if (isAppeal !== (about.type === SupportCaseSubjectType.Warning)) {
      throw validationFailed([
        {
          field: 'subject',
          rule: 'appealNamesWarning',
          message: 'An appeal names the warning it appeals, and only an appeal names a warning.',
        },
      ]);
    }
    return this.dataSource.transaction(async (manager) => {
      await this.ensureOwnSubject(manager, subject, about);
      const cases = manager.getRepository(SupportCaseEntity);
      if (isAppeal) {
        const open = await cases
          .createQueryBuilder('c')
          .where('c.category = :appeal AND c.subjectId = :warningId AND c.state <> :resolved', {
            appeal: SupportCaseCategory.Appeal,
            warningId: about.id,
            resolved: SupportCaseState.Resolved,
          })
          .getCount();
        if (open > 0) {
          throw appealAlreadyOpen();
        }
      }
      const now = this.clock.now();
      const supportCase: SupportCaseEntity = {
        id: randomUUID(),
        requesterId: subject.userId,
        category: input.category,
        subjectType: about.type,
        subjectId: about.id,
        title: input.title,
        state: SupportCaseState.Open,
        assigneeId: null,
        createdAt: now,
        lastActivityAt: now,
        resolvedAt: null,
      };
      // The count above sees no appeal still uncommitted: two opened at once
      // both pass it, and the database refuses the second.
      await cases.insert(supportCase).catch((error: unknown) => {
        throw isOpenAppealViolation(error) ? appealAlreadyOpen() : error;
      });
      await manager.getRepository(SupportCaseEntryEntity).insert(
        entry(supportCase, subject, {
          kind: SupportCaseEntryKind.Message,
          body: input.message,
          event: null,
          details: {},
          createdAt: now,
        }),
      );
      return { supportCase, staffView: false };
    });
  }

  /** The subject is the requester's own, or it does not exist as far as they are told. */
  private async ensureOwnSubject(
    manager: EntityManager,
    subject: UserSubject,
    about: SupportCaseSubject,
  ): Promise<void> {
    const memberOf = (organizationId: string) =>
      subject.memberships.some((membership) => membership.organizationId === organizationId);
    switch (about.type) {
      case SupportCaseSubjectType.Account:
        if (about.id !== subject.userId) {
          throw notFound('Account');
        }
        return;
      case SupportCaseSubjectType.Organization:
        if (!memberOf(about.id)) {
          throw notFound('Organization');
        }
        return;
      case SupportCaseSubjectType.Booking: {
        const booking = await this.bookings.facts(manager, about.id);
        const own =
          booking !== null &&
          (booking.guestUserId === subject.userId ||
            memberOf(booking.organizationId) ||
            memberOf(booking.hostOrganizationId));
        if (!own) {
          throw notFound('Booking');
        }
        return;
      }
      case SupportCaseSubjectType.Warning:
        if ((await this.warnings.ownerOf(manager, about.id)) !== subject.userId) {
          throw notFound('Warning');
        }
        return;
    }
  }
}

/** `GET /support-cases/{caseId}`. ADM-024. The requester's own, or any case to support staff. */
@Injectable()
export class GetSupportCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<SupportCaseRecord> {
    const supportCase = await this.dataSource
      .getRepository(SupportCaseEntity)
      .findOneBy({ id: caseId });
    if (!supportCase) {
      throw notFound('Support case');
    }
    this.authorization.ensure(subject, Action.SupportCaseRead, resourceOf(supportCase));
    return {
      supportCase,
      staffView: this.authorization.can(subject, Action.SupportCaseNote, resourceOf(supportCase)),
    };
  }
}

/** `GET /me/support-cases`. ADM-024. The requester's own cases, newest first. */
@Injectable()
export class ListMySupportCasesUseCase {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async execute(
    subject: UserSubject,
    query: MySupportCasesQuery,
  ): Promise<CursorPage<SupportCaseRecord>> {
    const builder = this.dataSource
      .getRepository(SupportCaseEntity)
      .createQueryBuilder('c')
      .where('c.requesterId = :requesterId', { requesterId: subject.userId });
    if (query.state) {
      builder.andWhere('c.state = :state', { state: query.state });
    }
    const rows = await keysetPage(builder, 'c', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => ({ supportCase: row, staffView: false }),
    );
  }
}

/** `GET /admin/support-cases`. ADM-024. Every case, oldest first: the queue. Support staff. */
@Injectable()
export class ListSupportCasesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: SupportCasesQuery,
  ): Promise<CursorPage<SupportCaseRecord>> {
    this.authorization.ensure(subject, Action.SupportCaseQueueRead, { type: 'platform_setting' });
    const builder = this.dataSource.getRepository(SupportCaseEntity).createQueryBuilder('c');
    if (query.state) {
      builder.andWhere('c.state = :state', { state: query.state });
    }
    if (query.category) {
      builder.andWhere('c.category = :category', { category: query.category });
    }
    if (query.unassigned) {
      builder.andWhere('c.assigneeId IS NULL');
    } else if (query.assigneeId) {
      builder.andWhere('c.assigneeId = :assigneeId', { assigneeId: query.assigneeId });
    }
    if (query.requesterId) {
      builder.andWhere('c.requesterId = :requesterId', { requesterId: query.requesterId });
    }
    if (query.subjectType) {
      builder.andWhere('c.subjectType = :subjectType', { subjectType: query.subjectType });
    }
    if (query.subjectId) {
      builder.andWhere('c.subjectId = :subjectId', { subjectId: query.subjectId });
    }
    const rows = await keysetPage(builder, 'c', 'createdAt', query, 'ASC').getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => ({ supportCase: row, staffView: true }),
    );
  }
}

/**
 * `PATCH /admin/support-cases/{caseId}`. ADM-024.
 *
 * Support staff move a case and give it to someone who works cases, never on
 * their own case. Each change is an event in the case's history and a line
 * in the audit trail.
 */
@Injectable()
export class UpdateSupportCaseUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly staff: StaffRoster,
  ) {}

  execute(
    subject: UserSubject,
    caseId: string,
    change: SupportCaseChange,
  ): Promise<SupportCaseRecord> {
    return this.dataSource.transaction(async (manager) => {
      const supportCase = await lockCase(manager, caseId);
      if (!supportCase) {
        throw notFound('Support case');
      }
      this.authorization.ensure(subject, Action.SupportCaseManage, resourceOf(supportCase));

      const now = this.clock.now();
      const updated: SupportCaseEntity = { ...supportCase };
      const entries: SupportCaseEntryEntity[] = [];
      if (change.state !== undefined && change.state !== supportCase.state) {
        updated.state = change.state;
        updated.resolvedAt = change.state === SupportCaseState.Resolved ? now : null;
        entries.push(
          entry(supportCase, subject, {
            kind: SupportCaseEntryKind.Event,
            body: null,
            event: SupportCaseEvent.StateChanged,
            details: { state: change.state },
            createdAt: now,
          }),
        );
      }
      if (change.assigneeId !== undefined && change.assigneeId !== supportCase.assigneeId) {
        if (change.assigneeId !== null) {
          await this.ensureAssignable(manager, supportCase, change.assigneeId);
        }
        updated.assigneeId = change.assigneeId;
        entries.push(
          entry(supportCase, subject, {
            kind: SupportCaseEntryKind.Event,
            body: null,
            event:
              change.assigneeId === null ? SupportCaseEvent.Unassigned : SupportCaseEvent.Assigned,
            details: change.assigneeId === null ? {} : { assigneeId: change.assigneeId },
            createdAt: now,
          }),
        );
      }
      if (entries.length === 0) {
        return { supportCase, staffView: true };
      }
      updated.lastActivityAt = now;
      await manager.getRepository(SupportCaseEntity).update(
        { id: supportCase.id },
        {
          state: updated.state,
          resolvedAt: updated.resolvedAt,
          assigneeId: updated.assigneeId,
          lastActivityAt: now,
        },
      );
      await manager.getRepository(SupportCaseEntryEntity).insert(entries);
      await this.audit.record(
        {
          action: AuditAction.SupportCaseUpdated,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'support_case',
          targetId: supportCase.id,
          metadata: {
            ...(updated.state !== supportCase.state && {
              from: supportCase.state,
              state: updated.state,
            }),
            ...(updated.assigneeId !== supportCase.assigneeId && {
              assigneeId: updated.assigneeId,
            }),
          },
        },
        manager,
      );
      return { supportCase: updated, staffView: true };
    });
  }

  private async ensureAssignable(
    manager: EntityManager,
    supportCase: SupportCaseEntity,
    assigneeId: string,
  ): Promise<void> {
    const assignable =
      assigneeId !== supportCase.requesterId &&
      (await this.staff.holdsRole(manager, assigneeId, SUPPORT_STAFF));
    if (!assignable) {
      throw validationFailed([
        {
          field: 'assigneeId',
          rule: 'supportStaff',
          message:
            'assigneeId is an active administrator or support agent, and not the case’s requester.',
        },
      ]);
    }
  }
}

/**
 * `POST /support-cases/{caseId}/entries`. ADM-024.
 *
 * The requester or support staff write a message; staff may write a note
 * instead, which the requester never sees. A message from the requester on
 * a case waiting for them, or resolved, opens it again, and says so in its
 * details.
 */
@Injectable()
export class WriteSupportCaseEntryUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    caseId: string,
    body: string,
    internal: boolean,
  ): Promise<SupportCaseEntryRecord> {
    return this.dataSource.transaction(async (manager) => {
      const supportCase = await lockCase(manager, caseId);
      if (!supportCase) {
        throw notFound('Support case');
      }
      const resource = resourceOf(supportCase);
      this.authorization.ensure(subject, Action.SupportCaseReply, resource);
      if (internal) {
        this.authorization.ensure(subject, Action.SupportCaseNote, resource);
      }
      const now = this.clock.now();
      const byRequester = subject.userId === supportCase.requesterId;
      const reopens = byRequester && supportCase.state !== SupportCaseState.Open;
      const written = entry(supportCase, subject, {
        kind: internal ? SupportCaseEntryKind.Note : SupportCaseEntryKind.Message,
        body,
        event: null,
        details: reopens ? { state: SupportCaseState.Open } : {},
        createdAt: now,
      });
      await manager.getRepository(SupportCaseEntryEntity).insert(written);
      await manager
        .getRepository(SupportCaseEntity)
        .update(
          { id: supportCase.id },
          reopens
            ? { state: SupportCaseState.Open, resolvedAt: null, lastActivityAt: now }
            : { lastActivityAt: now },
        );
      return {
        entry: written,
        staffView: this.authorization.can(subject, Action.SupportCaseNote, resource),
      };
    });
  }
}

/**
 * `GET /support-cases/{caseId}/entries`. ADM-024. The case's history, oldest
 * first. The requester sees messages and changes of state, never a note or
 * who on staff has the case.
 */
@Injectable()
export class ListSupportCaseEntriesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    caseId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<SupportCaseEntryRecord>> {
    const supportCase = await this.dataSource
      .getRepository(SupportCaseEntity)
      .findOneBy({ id: caseId });
    if (!supportCase) {
      throw notFound('Support case');
    }
    const resource = resourceOf(supportCase);
    this.authorization.ensure(subject, Action.SupportCaseRead, resource);
    const staffView = this.authorization.can(subject, Action.SupportCaseNote, resource);

    const builder = this.dataSource
      .getRepository(SupportCaseEntryEntity)
      .createQueryBuilder('e')
      .where('e.caseId = :caseId', { caseId });
    if (!staffView) {
      builder.andWhere(`(e.kind = :message OR (e.kind = :event AND e.event = :stateChanged))`, {
        message: SupportCaseEntryKind.Message,
        event: SupportCaseEntryKind.Event,
        stateChanged: SupportCaseEvent.StateChanged,
      });
    }
    const rows = await keysetPage(builder, 'e', 'createdAt', query, 'ASC').getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => ({ entry: row, staffView }),
    );
  }
}

function appealAlreadyOpen() {
  return conflict('This warning already has an appeal open.');
}

function isOpenAppealViolation(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: string; constraint?: string } })
    .driverError;
  return (
    driverError?.code === '23505' && driverError.constraint === 'support_cases_one_open_appeal'
  );
}
