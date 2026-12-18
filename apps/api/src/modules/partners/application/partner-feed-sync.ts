import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  PartnerFeedChangeKind,
  type PartnerFeedListing,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { ListingDirectory } from '@/modules/listings/public';
import { PlatformSettings } from '@/modules/settings/public';
import { partnerAccessRefusal, type ScopeFacts } from '../domain/partner-rules';
import { PartnerEntity, PartnerFeedItemEntity } from '../infrastructure/partner.entities';
import { PartnerChangeRows } from './partner-change-rows';
import { PartnerOffer } from './partner-offer';
import { currentScope, itemDigest, scopeFacts } from './partner-support';

/** How often the job asks whether a run is due; the period itself is configured. */
const SYNC_TICK_MS = 15_000;

/**
 * PRT-011, PRT-012: writes each partner's feed, in order.
 *
 * For every partner that may read now, it walks the published catalogue by
 * listing id, a page per transaction, and compares what the partner is
 * offered of each listing with what it was last told:
 *
 * - offered, and new or different: an `upsert`;
 * - not offered, and last told it was: a `delete`, never an omission.
 *
 * Then it walks what the partner was last told is present, for listings no
 * longer published at all, and writes their `delete`s.
 *
 * Every page holds the partner's row lock, so a partner's changes are
 * numbered in the order they commit, and a reader resuming from a sequence
 * can never miss one written below it.
 *
 * The stated bound (PRT-011): a listing that stops being offered is never
 * served as an `upsert` from that instant, because every read offers each
 * `upsert` again; and it is written to the feed as a `delete` within one
 * sync period (`PARTNER_FEED_SYNC_SECONDS`, 300 by default) plus the run's
 * own length. A partner that may not read is skipped; when it may again,
 * the next run brings its feed up to date.
 */
@Injectable()
export class PartnerFeedSyncJob {
  private running = false;
  private lastRunAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly listings: ListingDirectory,
    private readonly offer: PartnerOffer,
    private readonly changes: PartnerChangeRows,
    private readonly settings: PlatformSettings,
  ) {}

  @Interval('partner-feed-sync', SYNC_TICK_MS)
  async tick(): Promise<void> {
    const now = this.clock.now().getTime();
    if (
      this.config.role === 'api' ||
      this.running ||
      now - this.lastRunAt < this.config.partners.feedSyncSeconds * 1000
    ) {
      return;
    }
    this.running = true;
    try {
      this.lastRunAt = now;
      await this.run();
    } finally {
      this.running = false;
    }
  }

  run(): Promise<JobRunRecord> {
    return this.runs.record('partner-feed-sync', async () => {
      const partners = await this.dataSource
        .getRepository(PartnerEntity)
        .find({ select: { id: true }, order: { id: 'ASC' } });
      let examined = 0;
      let affected = 0;
      for (const { id } of partners) {
        const result = await this.syncPartner(id);
        examined += result.examined;
        affected += result.affected;
      }
      return { examined, affected };
    });
  }

  private async syncPartner(partnerId: string): Promise<{ examined: number; affected: number }> {
    const batch = this.config.catalogue.jobBatch;
    const offered = new Set<string>();
    let examined = 0;
    let affected = 0;

    // Pass 1: every published listing.
    let after: string | null = null;
    for (;;) {
      const page = await this.listings.publishedAfter(this.dataSource.manager, after, batch);
      if (page.length === 0) break;
      const changed = await this.underPartnerLock(partnerId, async (manager, scope, now) => {
        let count = 0;
        for (const listing of page) {
          const item = await this.offer.of(manager, listing.id, scope);
          if (item !== null) offered.add(listing.id);
          if (await this.reconcile(manager, partnerId, listing.id, item, now)) count += 1;
        }
        return count;
      });
      if (changed === null) return { examined, affected };
      examined += page.length;
      affected += changed;
      after = page[page.length - 1]!.id;
      if (page.length < batch) break;
    }

    // Pass 2: what the partner was told is present, among listings pass 1 did not offer.
    let afterItem: string | null = null;
    for (;;) {
      const present: Array<{ listingId: string }> = await this.dataSource.manager.query(
        `SELECT listing_id AS "listingId" FROM partner_feed_items
          WHERE partner_id = $1 AND present AND ($2::uuid IS NULL OR listing_id > $2::uuid)
          ORDER BY listing_id
          LIMIT $3`,
        [partnerId, afterItem, batch],
      );
      if (present.length === 0) break;
      const stale = present.map((row) => row.listingId).filter((id) => !offered.has(id));
      if (stale.length > 0) {
        const changed = await this.underPartnerLock(partnerId, async (manager, scope, now) => {
          let count = 0;
          for (const listingId of stale) {
            const item = await this.offer.of(manager, listingId, scope);
            if (await this.reconcile(manager, partnerId, listingId, item, now)) count += 1;
          }
          return count;
        });
        if (changed === null) return { examined, affected };
        examined += stale.length;
        affected += changed;
      }
      afterItem = present[present.length - 1]!.listingId;
      if (present.length < batch) break;
    }
    return { examined, affected };
  }

  /**
   * One transaction holding the partner's row lock. Null, and nothing
   * written, when the partner may not read at this instant.
   */
  private underPartnerLock<T>(
    partnerId: string,
    work: (manager: EntityManager, scope: ScopeFacts, now: Date) => Promise<T>,
  ): Promise<T | null> {
    return this.dataSource.transaction(async (manager) => {
      const partner = await manager
        .getRepository(PartnerEntity)
        .findOne({ where: { id: partnerId }, lock: { mode: 'pessimistic_write' } });
      if (partner === null) return null;
      const scope = scopeFacts(await currentScope(manager, partnerId));
      const now = this.clock.now();
      const feedOn = await this.settings.featureOn('partnerFeed', manager);
      if (scope === null || partnerAccessRefusal(partner, scope, feedOn, now) !== null) {
        return null;
      }
      return work(manager, scope, now);
    });
  }

  /** Writes a change when what the partner is offered differs from what it was told. */
  private async reconcile(
    manager: EntityManager,
    partnerId: string,
    listingId: string,
    item: PartnerFeedListing | null,
    now: Date,
  ): Promise<boolean> {
    const items = manager.getRepository(PartnerFeedItemEntity);
    const told = await items.findOne({ where: { partnerId, listingId } });
    if (item !== null) {
      const digest = itemDigest(item);
      if (told?.present === true && told.itemHash === digest) return false;
      await this.changes.append(manager, partnerId, listingId, PartnerFeedChangeKind.Upsert, now);
      await items.upsert(
        { partnerId, listingId, itemHash: digest, present: true, updatedAt: now },
        ['partnerId', 'listingId'],
      );
      return true;
    }
    if (told?.present !== true) return false;
    await this.changes.append(manager, partnerId, listingId, PartnerFeedChangeKind.Delete, now);
    await items.update(
      { partnerId, listingId },
      { itemHash: null, present: false, updatedAt: now },
    );
    return true;
  }
}
