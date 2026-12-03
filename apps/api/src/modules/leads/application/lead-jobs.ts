import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  LeadEventType,
  LeadStatus,
  OrganizationNoticeKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  OrganizationEvent,
  OrganizationNoticeWriter,
  type MemberRemovedPayload,
} from '@/modules/organizations/public';
import {
  OutboxHandlerRegistry,
  OutboxService,
  type OutboxEventEntity,
} from '@/modules/outbox/public';
import { OPEN_LEAD_STATUSES } from '../domain/lead-rules';
import { LeadTables } from '../infrastructure/lead-tables';
import { recordLeadEvent } from './lead-support';
import { lapseOffers } from './offer.use-cases';

export const LEAD_AGGREGATE = 'lead';
export const LeadEvent = {
  /** LEAD-012: a lead passed its first-response target unanswered. Ids only. */
  FirstResponseOverdue: 'lead.first_response_overdue',
} as const;

export interface FirstResponseOverduePayload {
  readonly leadId: string;
  readonly organizationId: string;
  readonly listingId: string;
  readonly dueAt: string;
}

/** How often the sweep looks; how often it runs is `LEAD_SWEEP_SECONDS`. */
const LEAD_JOB_TICK_MS = 5_000;
const BATCH = 200;

/**
 * LEAD-012 and LEAD-016. Every run, recorded:
 *
 * - an open lead past its first-response target with no response is
 *   escalated once, in the same transaction as the event that tells the
 *   organization's administrators;
 * - an open offer past its expiry is recorded as lapsed (a read already
 *   shows it lapsed: the sweep only writes down what is true).
 */
@Injectable()
export class LeadSweepJob {
  private running = false;
  private lastStartedAt = Number.NEGATIVE_INFINITY;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly outbox: OutboxService,
  ) {}

  @Interval('lead-sweep', LEAD_JOB_TICK_MS)
  async tick(): Promise<void> {
    if (
      this.config.role === 'api' ||
      this.running ||
      this.clock.nowMs() - this.lastStartedAt < this.config.leads.sweepSeconds * 1000
    ) {
      return;
    }
    this.running = true;
    this.lastStartedAt = this.clock.nowMs();
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('lead-sweep', () =>
      this.dataSource.transaction(async (manager) => {
        const now = this.clock.now();
        const scope = OrganizationScope.forSystem('scheduled-sweep');
        const overdue = await LeadTables.leads
          .createQueryBuilder(manager, scope, 'lead')
          .andWhere('lead.firstRespondedAt IS NULL')
          .andWhere('lead.escalatedAt IS NULL')
          .andWhere('lead.firstResponseDueAt <= :now', { now })
          .andWhere('lead.status IN (:...open)', { open: OPEN_LEAD_STATUSES })
          .orderBy('lead.firstResponseDueAt', 'ASC')
          .limit(BATCH)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        for (const lead of overdue) {
          await LeadTables.leads.update(manager, scope, { id: lead.id }, { escalatedAt: now });
          await recordLeadEvent(manager, lead, {
            type: LeadEventType.Escalated,
            actorUserId: null,
            at: now,
          });
          await this.outbox.publish(
            {
              aggregateType: LEAD_AGGREGATE,
              aggregateId: lead.id,
              eventType: LeadEvent.FirstResponseOverdue,
              payload: {
                leadId: lead.id,
                organizationId: lead.organizationId,
                listingId: lead.listingId,
                dueAt: lead.firstResponseDueAt.toISOString(),
              } satisfies FirstResponseOverduePayload,
            },
            manager,
          );
        }
        const lapsed = await lapseOffers(manager, now);
        return { examined: overdue.length + lapsed, affected: overdue.length + lapsed };
      }),
    );
  }
}

/**
 * LEAD-012: the escalation reaches the organization's administrators as a
 * notice, once per escalation however often the event is delivered.
 */
@Injectable()
export class LeadEscalationNoticeHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    this.registry.register(LeadEvent.FirstResponseOverdue, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as FirstResponseOverduePayload;
    await this.dataSource.transaction(async (manager) => {
      await this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: OrganizationNoticeKind.LeadFirstResponseOverdue,
        reason: 'A lead passed its first-response target without a response.',
        reference: { type: 'lead', id: payload.leadId },
        details: { listingId: payload.listingId, dueAt: payload.dueAt },
        sourceEventId: event.id,
      });
    });
  }
}

/**
 * ORG-012, LEAD-010: a member removed from an organization works none of
 * its leads. Each open lead they held loses its assignee and says so in its
 * history, so it waits, visibly, for someone new; one that was only assigned
 * goes back to new. Delivered at least once: a second delivery finds nothing
 * left to change.
 */
@Injectable()
export class LeadMemberRemovalHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(OrganizationEvent.MemberRemoved, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as MemberRemovedPayload;
    await this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const scope = OrganizationScope.forSystem('event-reaction', [payload.organizationId]);
      const held = await LeadTables.leads.find(manager, scope, {
        where: { assigneeUserId: payload.userId, status: In([...OPEN_LEAD_STATUSES]) },
        lock: 'pessimistic_write',
      });
      for (const lead of held) {
        const status = lead.status === LeadStatus.Assigned ? LeadStatus.New : lead.status;
        await LeadTables.leads.update(
          manager,
          scope,
          { id: lead.id },
          { assigneeUserId: null, status, updatedAt: now, version: lead.version + 1 },
        );
        await recordLeadEvent(manager, lead, {
          type: LeadEventType.Unassigned,
          fromStatus: lead.status,
          toStatus: status,
          assigneeUserId: payload.userId,
          actorUserId: null,
          at: now,
        });
      }
    });
  }
}
