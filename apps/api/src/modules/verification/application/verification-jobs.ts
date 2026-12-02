import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { VerificationStatus } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import {
  EVIDENCE_STORE,
  LICENCE_REGISTRY,
  type EvidenceStore,
  type LicenceRegistry,
} from '../domain/ports';
import { VerificationTables } from '../infrastructure/verification-tables';
import { ApprovalEnder } from './verification-queries';
import {
  VerificationEvent,
  VerificationSubjectRegistry,
  type VerificationCasePayload,
} from './verification-support';

/** How often the approval expiry sweep runs: the bound on how late a lapse is announced. */
export const APPROVAL_EXPIRY_INTERVAL_MS = 60_000;
const BATCH = 200;

/**
 * TRU-004, INV-D3. Approvals that reached the end of their validity are
 * expired, announced (`verification.approval_ended`) and their
 * re-verification opened. Whether a subject is verified never waits for
 * this: every query reads the validity at the instant asked. The sweep is
 * what tells the organization and what depended on it, and its runs are
 * recorded so that a sweep that stopped is visible.
 */
@Injectable()
export class ApprovalExpiryJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly ender: ApprovalEnder,
  ) {}

  @Interval('verification-approval-expiry', APPROVAL_EXPIRY_INTERVAL_MS)
  async tick(): Promise<void> {
    if (this.config.role === 'api' || this.running) {
      return; // the worker role owns sweeps, and never two at once
    }
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('verification-approval-expiry', () =>
      this.dataSource.transaction(async (manager) => {
        const due = await VerificationTables.cases
          .createQueryBuilder(manager, OrganizationScope.forSystem('scheduled-sweep'), 'case')
          .andWhere('case.status = :approved', { approved: VerificationStatus.Approved })
          .andWhere('case.validUntil <= :now', { now: this.clock.now() })
          .orderBy('case.validUntil', 'ASC')
          .limit(BATCH)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        let affected = 0;
        for (const approval of due) {
          const ended = await this.ender.end(
            manager,
            approval,
            'lapsed',
            'The approval reached the end of its validity',
            { type: 'system', id: null },
          );
          if (ended) {
            affected += 1;
            await this.ender.openReverification(manager, approval);
          }
        }
        return { examined: due.length, affected };
      }),
    );
  }
}

/**
 * TRU-013. Evidence past its retention is deleted from storage and the row
 * kept, content-free, as the record that it existed and when it went. Each
 * run is recorded with its counts, and each deleted row names the run.
 */
@Injectable()
export class EvidenceRetentionJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
    private readonly runs: JobRuns,
  ) {}

  @Interval('evidence-retention', 3_600_000)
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
    return this.runs.record('evidence-retention', async (runId) => {
      const scope = OrganizationScope.forSystem('scheduled-sweep');
      const now = this.clock.now();
      const due = await VerificationTables.evidence
        .createQueryBuilder(this.dataSource.manager, scope, 'evidence')
        .andWhere('evidence.status <> :deleted', { deleted: 'deleted' })
        .andWhere('evidence.retainUntil <= :now', { now })
        .orderBy('evidence.retainUntil', 'ASC')
        .limit(BATCH)
        .getMany();
      let affected = 0;
      for (const evidence of due) {
        if (evidence.storageKey !== null) {
          await this.store.remove(evidence.storageKey);
        }
        affected += await VerificationTables.evidence.update(
          this.dataSource.manager,
          scope,
          { id: evidence.id, status: evidence.status },
          { status: 'deleted', storageKey: null, deletedAt: now, deletedByRun: runId },
        );
      }
      return { examined: due.length, affected };
    });
  }
}

/**
 * TRU-008, TRU-018, TRU-020. On submission of a licence case, the licence is
 * looked up on the issuing authority's register and the finding recorded for
 * the officer, as advice. It never decides: an officer does (TRU-007). A
 * lookup that cannot be completed is recorded as `unavailable` and leaves the
 * licence unverified.
 */
@Injectable()
export class LicencePrecheckHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LICENCE_REGISTRY) private readonly register: LicenceRegistry,
    private readonly registry: OutboxHandlerRegistry,
    private readonly subjects: VerificationSubjectRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(VerificationEvent.CaseSubmitted, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as VerificationCasePayload;
    if (payload.subjectType !== 'agency_licence') {
      return;
    }
    const scope = OrganizationScope.forSystem('event-reaction', [payload.organizationId]);
    await this.dataSource.transaction(async (manager) => {
      const done = await VerificationTables.prechecks.count(manager, scope, {
        caseId: payload.caseId,
        checkName: 'licence_register',
        sourceEventId: event.id,
      });
      if (done > 0) {
        return;
      }
      const resolved = await this.subjects.resolve(
        manager,
        payload.subjectType,
        payload.subjectId,
        payload.organizationId,
      );
      const lookup = resolved?.licence
        ? await this.register
            .lookup({
              market: resolved.licence.market,
              licenceNumber: resolved.licence.number,
              expiresOn: resolved.licence.expiresOn,
            })
            .catch((error: unknown) => ({
              outcome: 'unavailable' as const,
              detail: `Register lookup failed: ${error instanceof Error ? error.message : String(error)}`,
            }))
        : { outcome: 'unavailable' as const, detail: 'No licence details were recorded' };
      await VerificationTables.prechecks.insert(manager, scope, {
        id: randomUUID(),
        caseId: payload.caseId,
        organizationId: payload.organizationId,
        checkName: 'licence_register',
        outcome: lookup.outcome,
        detail: lookup.detail.slice(0, 500),
        sourceEventId: event.id,
        ranAt: this.clock.now(),
      });
    });
  }
}
