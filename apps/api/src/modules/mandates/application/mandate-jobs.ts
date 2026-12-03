import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  MandateStatus,
  OrganizationNoticeKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import {
  OutboxHandlerRegistry,
  OutboxService,
  type OutboxEventEntity,
} from '@/modules/outbox/public';
import { MandateTables } from '../infrastructure/mandate-tables';
import { MandateEvent, type MandateEndedPayload } from './mandate-events';
import { endMandate, loadMandate } from './mandate.use-cases';

/**
 * How often the mandate expiry sweep runs. With the relay's two-second poll,
 * this bounds how late a mandate's expiry is announced: within a minute of
 * its end, plus delivery. Authority itself never waits for it.
 */
export const MANDATE_EXPIRY_INTERVAL_MS = 60_000;
const BATCH = 200;

/**
 * ORG-019, INV-D2. Accepted mandates past the end of their period are
 * expired and announced (`mandate.expired`, written in the same transaction
 * as the change). Every run is recorded, so a sweep that stopped is visible
 * rather than leaving a stale mandate in force: and in any case the authority
 * query reads the period at the instant asked.
 */
@Injectable()
export class MandateExpiryJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  @Interval('mandate-expiry', MANDATE_EXPIRY_INTERVAL_MS)
  async tick(): Promise<void> {
    if (this.config.role === 'api' || this.running) {
      return;
    }
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('mandate-expiry', () =>
      this.dataSource.transaction(async (manager) => {
        const scope = OrganizationScope.forSystem('scheduled-sweep');
        const now = this.clock.now();
        const live = await MandateTables.mandates
          .createQueryBuilder(manager, scope, 'mandate')
          .andWhere('mandate.status = :active', { active: MandateStatus.Active })
          .orderBy('mandate.grantedAt', 'ASC')
          .limit(BATCH)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        const current = live.length
          ? await MandateTables.versions.find(manager, scope, {
              where: { mandateId: In(live.map((mandate) => mandate.id)) },
            })
          : [];
        const due = live.filter((mandate) =>
          current.some(
            (version) =>
              version.mandateId === mandate.id &&
              version.version === mandate.currentVersion &&
              version.endsAt.getTime() <= now.getTime(),
          ),
        );
        for (const mandate of due) {
          const record = await loadMandate(manager, scope, mandate.id);
          if (!record) {
            continue;
          }
          await endMandate(manager, this.outbox, record, {
            status: MandateStatus.Expired,
            reason: 'The mandate reached the end of its period',
            actorId: null,
            at: now,
          });
          await this.audit.record(
            {
              action: AuditAction.MandateExpired,
              actorType: 'system',
              organizationId: mandate.grantingOrganizationId,
              targetType: 'mandate',
              targetId: mandate.id,
            },
            manager,
          );
        }
        return { examined: live.length, affected: due.length };
      }),
    );
  }
}

/**
 * ORG-019 in this phase: when a mandate is revoked or expires, the
 * organization that held it is told, with the reason and every property and
 * intent it covered; on expiry the owner is told too. From phase 3 the
 * catalogue's own handler for the same events withdraws the listings.
 */
@Injectable()
export class MandateNoticeHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    this.registry.register(MandateEvent.Revoked, (event) => this.handle(event, 'revoked'));
    this.registry.register(MandateEvent.Expired, (event) => this.handle(event, 'expired'));
  }

  async handle(event: OutboxEventEntity, ending: 'revoked' | 'expired'): Promise<void> {
    const payload = event.payload as unknown as MandateEndedPayload;
    const told =
      ending === 'revoked'
        ? [payload.receivingOrganizationId]
        : [payload.receivingOrganizationId, payload.grantingOrganizationId];
    await this.dataSource.transaction(async (manager) => {
      for (const organizationId of told) {
        await this.notices.record(manager, {
          organizationId,
          kind:
            ending === 'revoked'
              ? OrganizationNoticeKind.MandateRevoked
              : OrganizationNoticeKind.MandateExpired,
          reason: payload.reason,
          reference: { type: 'mandate', id: payload.mandateId },
          details: {
            coverage: payload.coverage,
            grantingOrganizationId: payload.grantingOrganizationId,
            receivingOrganizationId: payload.receivingOrganizationId,
            endedAt: payload.endedAt,
          },
          sourceEventId: event.id,
        });
      }
    });
  }
}
