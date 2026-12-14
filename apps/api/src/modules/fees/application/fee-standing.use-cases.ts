import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ListingFeeInvoiceStatus,
  ListingFeeStandingState,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import type { UserSubject } from '@/modules/authorization/public';
import { PropertyDirectory } from '@/modules/properties/public';
import {
  localDateIn,
  paidUntil,
  responseWindowEndsOn,
  startOfLocalDate,
  type FeePeriod,
  type LocalDate,
} from '../domain/fee-rules';
import { FeeTables } from '../infrastructure/fee-tables';
import type { ListingFeeEntity, ListingFeeInvoiceEntity } from '../infrastructure/fee.entities';
import { ListingFeeInvoiceReader } from './fee-invoice.use-cases';
import { ListingFeeStanding } from './fee-publication';
import { FeeSchedule } from './fee-schedule.use-cases';
import { invoicesOf } from './fee-support';

export interface ListingFeeStandingRecord {
  readonly listingId: string;
  readonly asOf: Date;
  readonly standing: ListingFeeStandingState;
  readonly fee: ListingFeeEntity | null;
  readonly timeZone: string | null;
  readonly currentPeriod: (FeePeriod & { readonly invoiceId: string }) | null;
  readonly paidUntil: LocalDate | null;
  readonly responseWindow: {
    readonly endsOn: LocalDate;
    readonly endsAt: Date;
    readonly secondsLeft: number;
    readonly timeZone: string;
  } | null;
  readonly openInvoice: ListingFeeInvoiceEntity | null;
}

/**
 * `GET /listings/{listingId}/fee-standing` (FEE-020): everything the
 * organization's billing screen shows about one listing's fee, as of one
 * instant. The standing is the database's own answer, the one the publish
 * gate and every public read ask, so the screen cannot disagree with what
 * the listing is allowed to do. Read by any member of the listing
 * organization and by invoice staff; anyone else is told it does not exist.
 */
@Injectable()
export class GetListingFeeStandingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly reader: ListingFeeInvoiceReader,
    private readonly standing: ListingFeeStanding,
    private readonly schedule: FeeSchedule,
    private readonly properties: PropertyDirectory,
  ) {}

  execute(subject: UserSubject, listingId: string): Promise<ListingFeeStandingRecord> {
    return this.dataSource.transaction('REPEATABLE READ', (manager) =>
      this.read(manager, subject, listingId),
    );
  }

  private async read(
    manager: EntityManager,
    subject: UserSubject,
    listingId: string,
  ): Promise<ListingFeeStandingRecord> {
    const listing = await this.reader.listingOf(manager, subject, listingId);
    const now = this.clock.now();
    const standing = (await this.standing.of(manager, listingId, now)) as ListingFeeStandingState;
    const entries = await this.schedule.entries(manager, listing.intent);
    const fee = await this.schedule.inForce(manager, listing.intent, now);
    const property = await this.properties.describe(manager, listing.propertyId);
    const timeZone = property?.timeZone ?? null;
    const openInvoice = await FeeTables.invoices.findOne(
      manager,
      invoicesOf(listing.organizationId),
      { listingId, status: ListingFeeInvoiceStatus.Issued },
    );

    let currentPeriod: ListingFeeStandingRecord['currentPeriod'] = null;
    let until: LocalDate | null = null;
    let responseWindow: ListingFeeStandingRecord['responseWindow'] = null;
    if (timeZone !== null) {
      const today = localDateIn(now, timeZone);
      const covered = await coveredRanges(manager, listingId);
      const current = covered.find((range) => range.start <= today && today < range.end);
      currentPeriod = current
        ? { start: current.granted.start, end: current.granted.end, invoiceId: current.invoiceId }
        : null;
      until = paidUntil(today, covered);
      if (standing === ListingFeeStandingState.ResponseWindow) {
        const firstFeeAt = entries
          .map((entry) => entry.effectiveFrom)
          .filter((at) => at.getTime() <= now.getTime())
          .reduce((a, b) => (a.getTime() <= b.getTime() ? a : b));
        const endsOn = responseWindowEndsOn(firstFeeAt, timeZone);
        const endsAt = startOfLocalDate(endsOn, timeZone);
        responseWindow = {
          endsOn,
          endsAt,
          secondsLeft: Math.max(0, Math.floor((endsAt.getTime() - now.getTime()) / 1000)),
          timeZone,
        };
      }
    }
    return {
      listingId,
      asOf: now,
      standing,
      fee,
      timeZone,
      currentPeriod,
      paidUntil: until,
      responseWindow,
      openInvoice,
    };
  }
}

/** What each of a listing's periods still covers, after any chargeback, with its dates as granted. */
async function coveredRanges(
  manager: EntityManager,
  listingId: string,
): Promise<Array<FeePeriod & { invoiceId: string; granted: FeePeriod }>> {
  const rows = await manager.query<
    Array<{
      invoice_id: string;
      start: string;
      end: string;
      granted_start: string;
      granted_end: string;
    }>
  >(
    `SELECT p.invoice_id,
            to_char(lower(live), 'YYYY-MM-DD') AS start, to_char(upper(live), 'YYYY-MM-DD') AS end,
            to_char(lower(p.period), 'YYYY-MM-DD') AS granted_start,
            to_char(upper(p.period), 'YYYY-MM-DD') AS granted_end
       FROM listing_fee_periods p
       LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = p.invoice_id
       CROSS JOIN LATERAL pmtp_listing_fee_period_live(p.period, c.ends_on) AS live
      WHERE p.listing_id = $1 AND NOT isempty(live)
      ORDER BY lower(live)`,
    [listingId],
  );
  return rows.map((row) => ({
    invoiceId: row.invoice_id,
    start: row.start,
    end: row.end,
    granted: { start: row.granted_start, end: row.granted_end },
  }));
}
