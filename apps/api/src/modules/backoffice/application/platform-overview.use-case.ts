import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  BookingStatus,
  ListingIntent,
  ListingStatus,
  OrganizationStatus,
  OrganizationType,
  StaffQueue,
  UserStatus,
  asIsoDateTime,
  type PlatformOverviewView,
  type ValueCount,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import type { WaitingFigures } from '@/common/database/figures';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { StaffBookings } from '@/modules/bookings/public';
import { feeReconciliationWaiting } from '@/modules/fees/public';
import { PeopleDirectory } from '@/modules/identity/public';
import { financeAlertsWaiting } from '@/modules/ledger/public';
import { StaffListings } from '@/modules/listings/public';
import { appealsWaiting, moderationWaiting } from '@/modules/moderation/public';
import { OrganizationDirectory } from '@/modules/organizations/public';
import { storefrontReviewsWaiting } from '@/modules/storefronts/public';
import { verificationWaiting } from '@/modules/verification/public';

/**
 * `GET /admin/overview`: how many there are of each thing, and what waits in
 * each queue (ADM-008), all as of one instant: the counts share a snapshot,
 * so a listing is never counted both as published and as withdrawn.
 */
@Injectable()
export class PlatformOverviewUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly people: PeopleDirectory,
    private readonly organizations: OrganizationDirectory,
    private readonly listings: StaffListings,
    private readonly bookings: StaffBookings,
  ) {}

  async execute(subject: UserSubject): Promise<PlatformOverviewView> {
    this.authorization.ensure(subject, Action.PlatformOverviewRead, { type: 'platform_setting' });
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const people = await this.people.countByStatus(manager);
      const organizations = await this.organizations.countBy(manager, 'status');
      const organizationTypes = await this.organizations.countBy(manager, 'type');
      const listings = await this.listings.figures(manager);
      const reservations = await this.bookings.countByStatus(manager);
      return {
        asOf: asIsoDateTime(this.clock.now()),
        environment: {
          name: this.config.env,
          paymentProvider: this.config.payments.provider,
          feeCollection: this.config.features.payments,
        },
        people: { total: sum(people), byStatus: every(UserStatus, people) },
        organizations: {
          total: sum(organizations),
          byStatus: every(OrganizationStatus, organizations),
          byType: every(OrganizationType, organizationTypes),
        },
        listings: {
          total: sum(listings.byStatus),
          byStatus: every(ListingStatus, listings.byStatus),
          publishedByIntent: every(ListingIntent, listings.publishedByIntent),
        },
        reservations: { total: sum(reservations), byStatus: every(BookingStatus, reservations) },
        queues: [
          queue(StaffQueue.Verification, await verificationWaiting(manager)),
          queue(StaffQueue.ListingReview, listings.reviews),
          queue(StaffQueue.Moderation, await moderationWaiting(manager)),
          queue(StaffQueue.ModerationAppeal, await appealsWaiting(manager)),
          queue(StaffQueue.StorefrontReview, await storefrontReviewsWaiting(manager)),
          queue(StaffQueue.FeeReconciliation, await feeReconciliationWaiting(manager)),
          queue(StaffQueue.FinanceAlert, await financeAlertsWaiting(manager)),
        ],
      };
    });
  }
}

function sum(counts: ReadonlyMap<string, number>): number {
  return [...counts.values()].reduce((total, count) => total + count, 0);
}

/** Every value of the enumeration in its own order, zero included. */
function every<Value extends string>(
  values: Readonly<Record<string, Value>>,
  counts: ReadonlyMap<string, number>,
): ReadonlyArray<ValueCount<Value>> {
  return Object.values(values).map((value) => ({ value, count: counts.get(value) ?? 0 }));
}

function queue(name: StaffQueue, figures: WaitingFigures) {
  return {
    queue: name,
    waiting: figures.waiting,
    oldestAt: figures.oldestAt === null ? null : asIsoDateTime(figures.oldestAt),
  };
}
