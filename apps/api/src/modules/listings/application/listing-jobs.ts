import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ListingStatus,
  ListingWithdrawalCause,
  OrganizationNoticeKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import { derivedId } from './derived-id';
import { ListingLifecycle } from './listing-support';
import { PublishGate, lostConditions } from './publish-gate';

/** How often the jobs look; each decides for itself whether it is due. */
export const LISTING_JOB_TICK_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * PROP-016: a published listing expires at the end of its publication unless
 * renewed through the gate, and its organization is warned beforehand. Every
 * run is recorded.
 */
@Injectable()
export class ListingExpiryJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly notices: OrganizationNoticeWriter,
    private readonly lifecycle: ListingLifecycle,
    private readonly audit: AuditService,
  ) {}

  @Interval('listing-expiry', LISTING_JOB_TICK_MS)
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

  /**
   * Walks every published listing due a warning or an expiry, a page at a
   * time, earliest expiry first, with a keyset cursor on (expires_at, id).
   * Each page is its own transaction. A warned listing stays due until it
   * expires, so until phase 7 slice 7, when this read one page a run, a
   * page of warned listings kept every later one from its warning.
   */
  run(): Promise<JobRunRecord> {
    return this.runs.record('listing-expiry', async () => {
      const now = this.clock.now();
      const warnBy = new Date(now.getTime() + this.config.catalogue.expiryWarningDays * DAY_MS);
      const pageSize = this.config.catalogue.jobBatch;
      let after: { expiresAt: Date; id: string } | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const page = await this.dataSource.transaction(async (manager) => {
          const scope = OrganizationScope.forSystem('scheduled-sweep');
          const query = ListingTables.listings
            .createQueryBuilder(manager, scope, 'listing')
            .andWhere('listing.status = :published', { published: ListingStatus.Published })
            .andWhere('listing.expiresAt <= :warnBy', { warnBy });
          if (after) {
            query.andWhere('(listing.expiresAt, listing.id) > (:afterAt, :afterId)', {
              afterAt: after.expiresAt,
              afterId: after.id,
            });
          }
          const due = await query
            .orderBy('listing.expiresAt', 'ASC')
            .addOrderBy('listing.id', 'ASC')
            .limit(pageSize)
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getMany();
          let affectedHere = 0;
          for (const listing of due) {
            if (await this.expireOrWarn(manager, listing, now)) affectedHere += 1;
          }
          return { due, affectedHere };
        });
        examined += page.due.length;
        affected += page.affectedHere;
        const last = page.due[page.due.length - 1];
        if (page.due.length < pageSize || !last) break;
        after = { expiresAt: last.expiresAt!, id: last.id };
      }
      return { examined, affected };
    });
  }

  /** Expires a listing past its end, or warns once of an end within the warning days. */
  private async expireOrWarn(
    manager: EntityManager,
    listing: ListingEntity,
    now: Date,
  ): Promise<boolean> {
    const own = OrganizationScope.forSystem('scheduled-sweep', [listing.organizationId]);
    if (listing.expiresAt!.getTime() <= now.getTime()) {
      await ListingTables.listings.update(
        manager,
        own,
        { id: listing.id, status: ListingStatus.Published },
        { status: ListingStatus.Expired, expiredAt: now, updatedAt: now },
      );
      await this.notices.record(manager, {
        organizationId: listing.organizationId,
        kind: OrganizationNoticeKind.ListingExpired,
        reason:
          'The listing reached the end of its publication. Renew it through the publish gate.',
        reference: { type: 'listing', id: listing.id },
        details: { status: ListingStatus.Expired },
        sourceEventId: derivedId('listing-expired', listing.publicationId ?? listing.id),
      });
      await this.lifecycle.unpublished(manager, listing, ListingStatus.Expired, now);
      await this.audit.record(
        {
          action: AuditAction.ListingExpired,
          actorType: 'system',
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
        },
        manager,
      );
      return true;
    }
    if (listing.expiryWarnedAt === null) {
      await ListingTables.listings.update(
        manager,
        own,
        { id: listing.id },
        { expiryWarnedAt: now },
      );
      await this.notices.record(manager, {
        organizationId: listing.organizationId,
        kind: OrganizationNoticeKind.ListingExpiring,
        reason: `The listing expires at ${listing.expiresAt!.toISOString()} unless renewed.`,
        reference: { type: 'listing', id: listing.id },
        details: { expiresAt: listing.expiresAt!.toISOString() },
        sourceEventId: derivedId('listing-expiring', listing.publicationId ?? listing.id),
      });
      return true;
    }
    return false;
  }
}

/**
 * PROP-022, INV-D3: every published listing is re-checked against the whole
 * publish gate on a schedule, and withdrawn if it no longer passes. Events
 * cover what is announced; this covers what lapses silently, such as a
 * licence passing its expiry date, and so it is what bounds the period a
 * lapsed listing can stay public. Every run is recorded.
 */
@Injectable()
export class ListingEligibilitySweep {
  private running = false;
  private lastStartedAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly gate: PublishGate,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  @Interval('listing-eligibility', LISTING_JOB_TICK_MS)
  async tick(): Promise<void> {
    const every = this.config.catalogue.eligibilitySweepMinutes * 60_000;
    if (
      this.config.role === 'api' ||
      this.running ||
      this.clock.nowMs() - this.lastStartedAt < every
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

  /**
   * Walks every published listing, a page at a time, oldest publication
   * first, with a keyset cursor on (published_at, id). Each page is its own
   * transaction, so a run's locks are held one page at a time. One run
   * reaches the whole catalogue: before slice 6 it re-read the same oldest
   * page every time, and past one page the rest were never swept.
   */
  run(): Promise<JobRunRecord> {
    return this.runs.record('listing-eligibility', async (runId) => {
      const now = this.clock.now();
      const pageSize = this.config.catalogue.eligibilitySweepBatch;
      let after: { publishedAt: Date; id: string } | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const page = await this.dataSource.transaction(async (manager) => {
          const query = ListingTables.listings
            .createQueryBuilder(manager, OrganizationScope.forSystem('scheduled-sweep'), 'listing')
            .andWhere('listing.status = :published', { published: ListingStatus.Published });
          if (after) {
            query.andWhere('(listing.publishedAt, listing.id) > (:afterAt, :afterId)', {
              afterAt: after.publishedAt,
              afterId: after.id,
            });
          }
          const published = await query
            .orderBy('listing.publishedAt', 'ASC')
            .addOrderBy('listing.id', 'ASC')
            .limit(pageSize)
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getMany();
          let withdrawnHere = 0;
          for (const listing of published) {
            const evaluation = await this.gate.evaluate(
              manager,
              listing,
              listing.agentUserId ?? listing.createdBy,
              now,
            );
            if (evaluation.eligible || lostConditions(evaluation.unmet).length === 0) {
              continue;
            }
            const withdrawn = await this.lifecycle.withdraw(manager, listing, {
              cause: ListingWithdrawalCause.GateFailure,
              reason: `A condition of publication no longer holds. Unmet: ${evaluation.unmet.join(', ')}.`,
              actorId: null,
              sourceEventId: derivedId('listing-eligibility', runId, listing.id),
            });
            withdrawnHere += withdrawn ? 1 : 0;
          }
          return { published, withdrawnHere };
        });
        examined += page.published.length;
        affected += page.withdrawnHere;
        const last = page.published[page.published.length - 1];
        if (page.published.length < pageSize || !last) break;
        after = { publishedAt: last.publishedAt!, id: last.id };
      }
      return { examined, affected };
    });
  }
}
