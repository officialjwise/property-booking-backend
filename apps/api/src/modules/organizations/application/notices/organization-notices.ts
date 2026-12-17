import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  NotificationKind,
  NotificationSubjectType,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { notify } from '@/modules/notifications/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import type { OrganizationNoticeEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { activeMembersOf } from '../shared/organization-access';
import { OrganizationEvent, type OrganizationStatusChangedPayload } from '../organization-events';

export interface NoticeInput {
  readonly organizationId: string;
  readonly kind: OrganizationNoticeKind;
  readonly reason: string;
  readonly reference: { readonly type: string; readonly id: string };
  /** Identifiers and statuses only. */
  readonly details?: Record<string, unknown>;
  /** The outbox event being handled. A second delivery of it writes nothing. */
  readonly sourceEventId: string;
}

/**
 * Tells an organization that its standing or authority changed, and why
 * (ORG-019). Written by outbox handlers, this module's and other modules',
 * so it is idempotent per source event: at-least-once delivery must never
 * mean a notice twice.
 */
@Injectable()
export class OrganizationNoticeWriter {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** Returns false when the notice was already recorded for this event. */
  async record(manager: EntityManager, input: NoticeInput): Promise<boolean> {
    const scope = OrganizationScope.forSystem('event-reaction', [input.organizationId]);
    const existing = await OrganizationTables.notices.count(manager, scope, {
      sourceEventId: input.sourceEventId,
    });
    if (existing > 0) {
      return false;
    }
    const now = this.clock.now();
    await OrganizationTables.notices.insert(manager, scope, {
      id: randomUUID(),
      organizationId: input.organizationId,
      kind: input.kind,
      reason: input.reason.slice(0, 500),
      referenceType: input.reference.type,
      referenceId: input.reference.id,
      details: input.details ?? {},
      sourceEventId: input.sourceEventId,
      createdAt: now,
    });
    // Its administrators are each told, in the app, that there is a notice to read.
    const administrators = (await activeMembersOf(manager, input.organizationId)).filter(
      (member) => member.role === OrganizationRole.Administrator,
    );
    for (const { userId } of administrators) {
      await notify(manager, {
        userId,
        kind: NotificationKind.OrganizationNotice,
        subject: { type: NotificationSubjectType.Organization, id: input.organizationId },
        organizationId: input.organizationId,
        details: { notice: input.kind },
        sourceEventId: input.sourceEventId,
        at: now,
      });
    }
    return true;
  }
}

/**
 * The organization is told when its own status changes: suspended,
 * reinstated, closed, or activated by its legal verification.
 */
@Injectable()
export class OrganizationStatusNoticeHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    this.registry.register(OrganizationEvent.StatusChanged, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as OrganizationStatusChangedPayload;
    await this.dataSource.transaction(async (manager) => {
      await this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: OrganizationNoticeKind.OrganizationStatusChanged,
        reason: payload.reason,
        reference: { type: 'organization', id: payload.organizationId },
        details: { from: payload.from, to: payload.to, leftActive: leftActive(payload) },
        sourceEventId: event.id,
      });
    });
  }
}

function leftActive(payload: OrganizationStatusChangedPayload): boolean {
  return payload.from === OrganizationStatus.Active && payload.to !== OrganizationStatus.Active;
}

/** `GET /organizations/{organizationId}/notices`. Members only, newest first. */
@Injectable()
export class ListOrganizationNoticesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<OrganizationNoticeEntity>> {
    this.authorization.ensure(subject, Action.OrganizationNoticesRead, {
      type: 'organization',
      id: organizationId,
    });
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    const rows = await keysetPage(
      OrganizationTables.notices.createQueryBuilder(this.dataSource.manager, scope, 'notice'),
      'notice',
      'createdAt',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
