import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  NotificationKind,
  NotificationSubjectType,
  OrganizationRole,
  ViewingSide,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notify } from '@/modules/notifications/public';
import { activeMembersOf } from '@/modules/organizations/public';
import {
  OutboxHandlerRegistry,
  OutboxService,
  type OutboxEventEntity,
} from '@/modules/outbox/public';
import type { ViewingEntity } from '../infrastructure/viewing.entities';

/** One per person told. In-app only. */
const VIEWING_NOTICE = 'viewing.notice';

type ViewingNotice =
  | typeof NotificationKind.ViewingRequested
  | typeof NotificationKind.ViewingProposed
  | typeof NotificationKind.ViewingConfirmed
  | typeof NotificationKind.ViewingCancelled;

/** The members who may arrange a viewing. */
const ARRANGING: readonly OrganizationRole[] = [
  OrganizationRole.Administrator,
  OrganizationRole.Agent,
];

/**
 * Tells the other side of each change to a viewing, in the app (MSG-013):
 * the person, or whoever attends for the organization. With nobody assigned
 * yet, everyone who may arrange it is told. Queued in the transaction that
 * made the change (MSG-016). It says when, never where (MSG-018).
 */
@Injectable()
export class ViewingNotifications implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly outbox: OutboxService,
    private readonly registry: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(VIEWING_NOTICE, (event) => this.handle(event));
  }

  async announce(
    manager: EntityManager,
    viewing: ViewingEntity,
    change: {
      readonly kind: ViewingNotice;
      readonly by: ViewingSide;
      readonly actorUserId: string;
      readonly reason?: string;
    },
  ): Promise<void> {
    const recipients =
      change.by === ViewingSide.Seeker
        ? await this.attending(manager, viewing)
        : [viewing.seekerUserId];
    await this.outbox.publishAll(
      recipients
        .filter((userId) => userId !== change.actorUserId)
        .map((userId) => ({
          aggregateType: 'user',
          aggregateId: userId,
          eventType: VIEWING_NOTICE,
          payload: {
            kind: change.kind,
            viewingId: viewing.id,
            organizationId: viewing.organizationId,
            details: {
              startsAt: viewing.startsAt.toISOString(),
              ...(change.reason === undefined ? {} : { reason: change.reason }),
            },
          },
        })),
      manager,
    );
  }

  private async attending(
    manager: EntityManager,
    viewing: ViewingEntity,
  ): Promise<readonly string[]> {
    const named = [viewing.assigneeUserId, viewing.secondAttendeeUserId].filter(
      (userId): userId is string => userId !== null,
    );
    if (named.length > 0) {
      return named;
    }
    return (await activeMembersOf(manager, viewing.organizationId))
      .filter((member) => ARRANGING.includes(member.role))
      .map((member) => member.userId);
  }

  private async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as {
      kind: ViewingNotice;
      viewingId: string;
      organizationId: string;
      details: Record<string, string>;
    };
    await notify(this.dataSource.manager, {
      userId: event.aggregateId,
      kind: payload.kind,
      subject: { type: NotificationSubjectType.Viewing, id: payload.viewingId },
      organizationId: payload.organizationId,
      details: payload.details,
      sourceEventId: event.id,
      at: this.clock.now(),
    });
  }
}
