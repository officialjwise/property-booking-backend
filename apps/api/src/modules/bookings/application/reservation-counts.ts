import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { countByValue } from '@/common/database/figures';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { scopeOf } from '@/modules/organizations/public';
import { BookingTables } from '../infrastructure/booking-tables';
import { STAFF_READERS } from './booking.use-cases';
import { stayInventoryScope } from './booking-support';

/**
 * Reservations by status, for a dashboard's tabs: the same rows, under the
 * same permission, as the list each count stands for.
 */
@Injectable()
export class ReservationCounts {
  constructor(private readonly authorization: AuthorizationService) {}

  /** What `GET /organizations/{organizationId}/bookings` lists. Null when the caller may not list it. */
  async ofOrganization(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
  ): Promise<ReadonlyMap<string, number> | null> {
    if (
      !this.authorization.can(actor, Action.BookingList, {
        type: 'organization',
        id: organizationId,
      })
    ) {
      return null;
    }
    return countByValue(
      BookingTables.bookings.createQueryBuilder(
        manager,
        scopeOf(actor, STAFF_READERS).narrowTo(organizationId),
        'booking',
      ),
      'booking',
      'status',
    );
  }

  /** What `GET /me/bookings` lists. */
  async ofGuest(
    manager: EntityManager,
    subject: UserSubject,
  ): Promise<ReadonlyMap<string, number>> {
    this.authorization.ensure(subject, Action.BookingListOwn, { type: 'user', id: subject.userId });
    return countByValue(
      BookingTables.bookings
        .createQueryBuilder(manager, stayInventoryScope(), 'booking')
        .andWhere('booking.guestUserId = :guestUserId', { guestUserId: subject.userId }),
      'booking',
      'status',
    );
  }
}
