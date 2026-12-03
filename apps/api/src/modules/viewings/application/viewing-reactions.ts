import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ViewingCancellationReason,
  ViewingSide,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { OrganizationEvent, type MemberRemovedPayload } from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { OPEN_VIEWING_STATUSES, isLiveViewing } from '../domain/viewing-lifecycle';
import { ViewingTables } from '../infrastructure/viewing-tables';
import { Attendance, ViewingTaskHooks } from './viewing-support';

/**
 * TRK-010, ORG-012: a member removed from an organization attends none of
 * its viewings. As second attendee they are taken off. As the responsible
 * assignee of a viewing not yet agreed, the viewing waits for attendees
 * again. An agreed viewing always has someone responsible, so one they were
 * to attend is cancelled as the agent being unavailable, for the person to
 * ask again. Live tracking hears of each change in the same transaction, so
 * no position reaches the removed member, or comes from them, afterwards
 * (INV-C4, INV-C7). Delivered at least once: a second delivery finds nothing.
 */
@Injectable()
export class ViewingMemberRemovalHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
    private readonly attendance: Attendance,
    private readonly hooks: ViewingTaskHooks,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.registry.register(OrganizationEvent.MemberRemoved, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as MemberRemovedPayload;
    await this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const scope = OrganizationScope.forSystem('event-reaction', [payload.organizationId]);
      const open = In([...OPEN_VIEWING_STATUSES]);
      const attended = await ViewingTables.viewings.find(manager, scope, {
        where: [
          { assigneeUserId: payload.userId, status: open },
          { secondAttendeeUserId: payload.userId, status: open },
        ],
        lock: 'pessimistic_write',
      });
      for (const viewing of attended) {
        const version = viewing.version + 1;
        if (viewing.assigneeUserId !== payload.userId) {
          // Off as second attendee; the responsible assignee stays.
          await this.attendance.replace(
            manager,
            viewing,
            { assigneeUserId: viewing.assigneeUserId, secondAttendeeUserId: null },
            null,
            now,
          );
          await ViewingTables.viewings.update(
            manager,
            scope,
            { id: viewing.id },
            { secondAttendeeUserId: null, updatedAt: now, version },
          );
        } else if (isLiveViewing(viewing.status)) {
          await ViewingTables.viewings.update(
            manager,
            scope,
            { id: viewing.id },
            {
              status: ViewingStatus.Cancelled,
              cancellationReason: ViewingCancellationReason.AgentUnavailable,
              cancellationNote: 'The member attending has left the organization.',
              cancelledSide: ViewingSide.Organization,
              cancelledBy: null,
              cancelledAt: now,
              updatedAt: now,
              version,
            },
          );
          await this.attendance.endAll(manager, viewing, now);
          await this.audit.record(
            {
              action: AuditAction.ViewingCancelled,
              actorType: 'system',
              actorId: null,
              organizationId: viewing.organizationId,
              targetType: 'viewing',
              targetId: viewing.id,
              metadata: {
                reason: ViewingCancellationReason.AgentUnavailable,
                side: ViewingSide.Organization,
                cause: 'member_removed',
              },
            },
            manager,
          );
        } else {
          // Not yet agreed: it waits for someone to attend.
          await this.attendance.replace(
            manager,
            viewing,
            { assigneeUserId: null, secondAttendeeUserId: null },
            null,
            now,
          );
          await ViewingTables.viewings.update(
            manager,
            scope,
            { id: viewing.id },
            { assigneeUserId: null, secondAttendeeUserId: null, updatedAt: now, version },
          );
        }
        await this.hooks.changed(manager, {
          viewingId: viewing.id,
          organizationId: viewing.organizationId,
          at: now,
        });
      }
    });
  }
}
