import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  BookingStatus,
  ListingStatus,
  type MyWorkCounts,
  type OrganizationWorkCounts,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ReservationCounts } from '@/modules/bookings/public';
import { LeadCounts } from '@/modules/leads/public';
import { ListingCounts } from '@/modules/listings/public';
import { MyNotifications } from '@/modules/notifications/public';
import { OrganizationQueries, withCurrentMemberships } from '@/modules/organizations/public';
import { ViewingCounts } from '@/modules/viewings/public';

/**
 * `GET /organizations/{organizationId}/work-counts`: the numbers on an
 * organization's tabs and sidebar badges, read now and never cached, all from
 * one snapshot. Each is counted by the module that owns the rows, over the
 * rows its list shows, and is null when the caller may not list them.
 */
@Injectable()
export class OrganizationWorkCountsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly organizations: OrganizationQueries,
    private readonly reservations: ReservationCounts,
    private readonly listings: ListingCounts,
    private readonly leads: LeadCounts,
    private readonly viewings: ViewingCounts,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<OrganizationWorkCounts> {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.OrganizationRead, {
        type: 'organization',
        id: organizationId,
      });
      if ((await this.organizations.standingOf(manager, organizationId)) === null) {
        throw notFound('Organization');
      }
      const now = this.clock.now();
      const reservations = await this.reservations.ofOrganization(manager, actor, organizationId);
      const listings = await this.listings.ofOrganization(manager, actor, organizationId);
      return {
        reservationsByStatus: reservations && every(BookingStatus, reservations),
        listingsByStatus: listings && every(ListingStatus, listings),
        unreadConversations: await this.leads.unreadConversationsOfOrganization(
          manager,
          actor,
          organizationId,
        ),
        newLeads: await this.leads.newLeads(manager, actor, organizationId),
        viewingsToConfirm: await this.viewings.toConfirm(manager, actor, organizationId),
        offersToAnswer: await this.leads.offersToAnswerOfOrganization(
          manager,
          actor,
          organizationId,
          now,
        ),
      };
    });
  }
}

/** `GET /me/work-counts`: the same, for one person's own trips, enquiries and offers. */
@Injectable()
export class MyWorkCountsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly reservations: ReservationCounts,
    private readonly leads: LeadCounts,
    private readonly viewings: ViewingCounts,
    private readonly notifications: MyNotifications,
  ) {}

  async execute(subject: UserSubject): Promise<MyWorkCounts> {
    const counts = await this.dataSource.transaction('REPEATABLE READ', async (manager) => ({
      bookingsByStatus: every(BookingStatus, await this.reservations.ofGuest(manager, subject)),
      unreadConversations: await this.leads.unreadConversationsOf(manager, subject),
      offersToAnswer: await this.leads.offersToAnswerOf(manager, subject, this.clock.now()),
      viewingsToAnswer: await this.viewings.toAnswer(manager, subject),
    }));
    return { ...counts, unreadNotifications: await this.notifications.unread(subject) };
  }
}

/** Every value of the enumeration, zero included, so a tab never reads `undefined`. */
function every<Value extends string>(
  values: Readonly<Record<string, Value>>,
  counts: ReadonlyMap<string, number>,
): Record<Value, number> {
  return Object.fromEntries(
    Object.values(values).map((value) => [value, counts.get(value) ?? 0]),
  ) as Record<Value, number>;
}
