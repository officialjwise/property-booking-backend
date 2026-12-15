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
import { localDateIn, paidUntil, type FeePeriod, type LocalDate } from '../domain/fee-rules';
import { FeeTables } from '../infrastructure/fee-tables';
import type { ListingFeeEntity, ListingFeeInvoiceEntity } from '../infrastructure/fee.entities';
import { FeeCollectionPauses } from './fee-collection-pauses';
import { coveredRanges, ListingFeeInvoiceReader } from './fee-invoice.use-cases';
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
  readonly responseWindow:
    (ClockView & { readonly endsOn: LocalDate; readonly endsAt: Date }) | null;
  readonly overdue:
    (ClockView & { readonly coverEndedOn: LocalDate; readonly lapsesAt: Date }) | null;
  readonly openInvoice: ListingFeeInvoiceEntity | null;
}

/** A clock that lapses the listing unless it pays, as of the read. */
interface ClockView {
  /** Whole seconds left, never negative; while collection is off, as if it resumed now. */
  readonly secondsLeft: number;
  /** Fee collection is off: the clock stands still, and nothing can be paid. */
  readonly paused: boolean;
  readonly timeZone: string;
}

/**
 * `GET /listings/{listingId}/fee-standing` (FEE-020): everything the
 * organization's billing screen shows about one listing's fee, as of one
 * instant. The standing is the database's own answer, the one the publish
 * gate and every public read ask, so the screen cannot disagree with what
 * the listing is allowed to do. So is the instant a response window ends,
 * or an overdue listing lapses, which time fee collection was off moves
 * later (settled later on 2026-12-15). Read by any member of the listing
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
    private readonly pauses: FeeCollectionPauses,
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
    const position = await this.standing.position(manager, listingId, now);
    if (!position) throw new Error('A listing just read has no fee position.');
    const standing = position.standing;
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
    let overdue: ListingFeeStandingRecord['overdue'] = null;
    if (timeZone !== null) {
      const today = localDateIn(now, timeZone);
      const covered = await coveredRanges(manager, listingId);
      const current = covered.find((range) => range.start <= today && today < range.end);
      currentPeriod = current
        ? { start: current.granted.start, end: current.granted.end, invoiceId: current.invoiceId }
        : null;
      until = paidUntil(today, covered);
      const lapsesAt = position.lapsesAt;
      if (lapsesAt !== null) {
        const clock: ClockView = {
          secondsLeft: Math.max(0, Math.floor((lapsesAt.getTime() - now.getTime()) / 1000)),
          paused: await this.pauses.pausedAt(manager, now),
          timeZone,
        };
        if (standing === ListingFeeStandingState.ResponseWindow) {
          responseWindow = { ...clock, endsOn: localDateIn(lapsesAt, timeZone), endsAt: lapsesAt };
        }
        if (standing === ListingFeeStandingState.Overdue && position.coverEndedOn !== null) {
          overdue = { ...clock, coverEndedOn: position.coverEndedOn, lapsesAt };
        }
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
      overdue,
      openInvoice,
    };
  }
}
