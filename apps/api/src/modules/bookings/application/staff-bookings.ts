import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  PlatformRole,
  isUuid,
  type CursorPage,
  type ReservationsQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { countByValue } from '@/common/database/figures';
import { startingWith } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import { BookingTables } from '../infrastructure/booking-tables';
import type { BookingEntity } from '../infrastructure/booking.entities';

/** Kept in step with `booking_directory.read`. */
const READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.FinanceOperator,
];

export interface StaffBooking {
  readonly booking: BookingEntity;
  readonly organizationName: string | null;
  readonly guestName: string | null;
}

/** `GET /admin/bookings`. Every reservation, newest first. */
@Injectable()
export class StaffBookings {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly organizations: OrganizationQueries,
    private readonly accounts: AccountDirectory,
  ) {}

  async list(subject: UserSubject, query: ReservationsQuery): Promise<CursorPage<StaffBooking>> {
    this.authorization.ensure(subject, Action.BookingDirectoryRead, { type: 'platform_setting' });
    const manager = this.dataSource.manager;
    const everywhere = OrganizationScope.platformWide(subject, READERS);
    const builder = BookingTables.bookings.createQueryBuilder(
      manager,
      query.organizationId === undefined ? everywhere : everywhere.narrowTo(query.organizationId),
      'booking',
    );
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('booking.id = :id', { id: query.query });
      } else {
        builder.andWhere('booking.reference ILIKE :text', { text: startingWith(query.query) });
      }
    }
    if (query.status !== undefined) {
      builder.andWhere('booking.status = :status', { status: query.status });
    }
    if (query.guestUserId !== undefined) {
      builder.andWhere('booking.guestUserId = :guest', { guest: query.guestUserId });
    }
    if (query.arrivalFrom !== undefined) {
      builder.andWhere('booking.arrivalDate >= :from', { from: query.arrivalFrom });
    }
    if (query.arrivalUntil !== undefined) {
      builder.andWhere('booking.arrivalDate < :until', { until: query.arrivalUntil });
    }
    const rows = await keysetPage(builder, 'booking', 'createdAt', query).getMany();
    const [organizations, guests] = await Promise.all([
      this.organizations.displayNamesOf(
        manager,
        rows.map((row) => row.organizationId),
      ),
      this.accounts.displayNamesOf(
        manager,
        rows.map((row) => row.guestUserId),
      ),
    ]);
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (booking) => ({
        booking,
        organizationName: organizations.get(booking.organizationId) ?? null,
        guestName: guests.get(booking.guestUserId) ?? null,
      }),
    );
  }

  /** How many reservations are in each status. The overview authorizes its caller. */
  async countByStatus(manager: EntityManager): Promise<ReadonlyMap<string, number>> {
    return countByValue(
      BookingTables.bookings.createQueryBuilder(
        manager,
        OrganizationScope.forSystem('staff-overview'),
        'booking',
      ),
      'booking',
      'status',
    );
  }
}
