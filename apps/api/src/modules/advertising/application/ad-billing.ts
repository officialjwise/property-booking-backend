import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  LedgerAccountType,
  LedgerPostingKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { JobRuns, type JobRunRecord } from '@/common/jobs/job-runs';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { Ledger, credit, debit, platformAccount, receivableAccount } from '@/modules/ledger/public';
import type { AdCampaignBillEntity } from '../infrastructure/advertising.entities';
import { AdvertisingTables } from '../infrastructure/advertising-tables';

const TICK_MS = 60_000;

/** Billing reads across advertisers to find what is owed, and bills each in its own scope. */
const ALL = OrganizationScope.forSystem('ad-delivery');

/** Midnight UTC at the start of `at`'s day: a campaign is billed by the day, for days that are over. */
export function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * ADS-017: bills what advertising delivered, on the ledger, on the basis
 * every other revenue is posted.
 *
 * Once a UTC day is over, each campaign's charged deliveries from it and
 * before, not yet billed, become one bill, and the bill one posting:
 * `advertising_billed`, the organization's receivable debited and platform
 * revenue credited by the bill's amount. Nothing is prepaid and nothing is
 * held: the bill is a debt the organization settles through the payment
 * provider, which is [GATE-PSP], so the platform never holds an
 * advertiser's money (PAY-001).
 *
 * The database checks the result at commit (`ad_campaign_bills_reconciled`):
 * a bill is exactly the deliveries billed to it, and its posting exactly
 * the bill. A delivery is billed once: its `bill_id` is written once, and a
 * second run, or a second worker, skips rows another has locked.
 */
@Injectable()
export class AdvertisingBillingJob {
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runs: JobRuns,
    private readonly ledger: Ledger,
    private readonly audit: AuditService,
  ) {}

  @Interval('advertising-billing', TICK_MS)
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

  /** Walks every campaign with unbilled charges from days that are over, by a cursor on its id. */
  run(): Promise<JobRunRecord> {
    return this.runs.record('advertising-billing', async () => {
      const cutoff = startOfUtcDay(this.clock.now());
      const pageSize = this.config.catalogue.jobBatch;
      let after: string | null = null;
      let examined = 0;
      let affected = 0;
      for (;;) {
        const builder = AdvertisingTables.deliveries
          .createQueryBuilder(this.dataSource.manager, ALL, 'delivery')
          .select('delivery.campaign_id', 'campaign_id')
          .addSelect('delivery.organization_id', 'organization_id')
          .andWhere('delivery.bill_id IS NULL')
          .andWhere('delivery.charged_minor > 0')
          .andWhere('delivery.delivered_at < :cutoff', { cutoff });
        if (after !== null) {
          builder.andWhere('delivery.campaign_id > :after', { after });
        }
        const due = await builder
          .groupBy('delivery.campaign_id')
          .addGroupBy('delivery.organization_id')
          .orderBy('delivery.campaign_id', 'ASC')
          .limit(pageSize)
          .getRawMany<{ campaign_id: string; organization_id: string }>();
        examined += due.length;
        for (const row of due) {
          if ((await this.bill(row.campaign_id, row.organization_id, cutoff)) !== null) {
            affected += 1;
          }
        }
        const last = due[due.length - 1];
        if (due.length < pageSize || !last) {
          break;
        }
        after = last.campaign_id;
      }
      return { examined, affected };
    });
  }

  /**
   * One campaign's bill for its charged deliveries before `cutoff`, in one
   * transaction with its posting. Null when another worker holds them, or
   * none is left.
   */
  async bill(
    campaignId: string,
    organizationId: string,
    cutoff: Date,
  ): Promise<AdCampaignBillEntity | null> {
    return this.dataSource.transaction(async (manager) => {
      const scope = OrganizationScope.forSystem('ad-delivery', [organizationId]);
      const deliveries = await AdvertisingTables.deliveries
        .createQueryBuilder(manager, scope, 'delivery')
        .andWhere('delivery.campaign_id = :campaignId', { campaignId })
        .andWhere('delivery.bill_id IS NULL')
        .andWhere('delivery.charged_minor > 0')
        .andWhere('delivery.delivered_at < :cutoff', { cutoff })
        .orderBy('delivery.delivered_at', 'ASC')
        .addOrderBy('delivery.id', 'ASC')
        // Not FOR UPDATE: a click's foreign key key-shares its impression,
        // and must not wait on a bill being written.
        .setLock('for_no_key_update')
        .setOnLocked('skip_locked')
        .getMany();
      const first = deliveries[0];
      const last = deliveries[deliveries.length - 1];
      if (!first || !last) {
        return null;
      }
      const amount = deliveries.reduce((sum, row) => sum + BigInt(row.chargedMinor), 0n);
      const now = this.clock.now();
      const billId = randomUUID();
      const { postingId } = await this.ledger.post(manager, {
        kind: LedgerPostingKind.AdvertisingBilled,
        currency: first.currency,
        idempotencyKey: `ad-campaign-bill:${billId}`,
        source: { type: 'ad_campaign_bill', id: billId },
        reason: 'Advertising delivered, billed to the advertising organization',
        effectiveAt: now,
        details: { campaignId, deliveries: deliveries.length },
        lines: [
          debit(receivableAccount(organizationId), Number(amount)),
          credit(platformAccount(LedgerAccountType.PlatformRevenue), Number(amount)),
        ],
      });
      const bill = await AdvertisingTables.bills.insert(manager, scope, {
        id: billId,
        campaignId,
        organizationId,
        currency: first.currency,
        amountMinor: amount.toString(),
        deliveryCount: deliveries.length,
        firstDeliveredAt: first.deliveredAt,
        lastDeliveredAt: last.deliveredAt,
        postingId,
        billedAt: now,
      });
      await AdvertisingTables.deliveries.update(
        manager,
        scope,
        { id: In(deliveries.map((row) => row.id)) },
        { billId },
      );
      await this.audit.record(
        {
          action: AuditAction.AdCampaignBilled,
          actorType: 'system',
          actorId: null,
          organizationId,
          targetType: 'ad_campaign',
          targetId: campaignId,
          metadata: {
            billId,
            postingId,
            amountMinor: amount.toString(),
            currency: first.currency,
            deliveries: deliveries.length,
          },
        },
        manager,
      );
      return bill;
    });
  }
}
