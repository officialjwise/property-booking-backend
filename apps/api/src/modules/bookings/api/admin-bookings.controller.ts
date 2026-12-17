import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  BookingStatus,
  PlatformRole,
  asIsoDate,
  asIsoDateTime,
  asUuid,
  money,
  type CursorPage,
  type IsoDate,
  type IsoDateTime,
  type ReservationListItem,
  type ReservationsQuery,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsCalendarDate } from '@/common/validation/calendar-date';
import { IsSearchText } from '@/common/validation/search-text';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import { MoneyDto } from '@/modules/rates/public';
import { StaffBookings, type StaffBooking } from '../application/staff-bookings';

export class ReservationsQueryDto extends CursorPageQueryDto implements ReservationsQuery {
  @ApiPropertyOptional({
    example: 'VP2Z',
    minLength: 2,
    maxLength: 100,
    description: 'The start of a reservation’s reference, or a whole booking id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ApiPropertyOptional({ enum: Object.values(BookingStatus) })
  @IsOptional()
  @IsIn(Object.values(BookingStatus))
  status?: BookingStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Stays this organization listed, or whose unit it is.',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  guestUserId?: string;

  @ApiPropertyOptional({ example: '2027-01-10', description: 'Arriving on or after this date.' })
  @IsOptional()
  @IsCalendarDate()
  arrivalFrom?: string;

  @ApiPropertyOptional({ example: '2027-01-17', description: 'Arriving before this date.' })
  @IsOptional()
  @IsCalendarDate()
  arrivalUntil?: string;
}

export class ReservationListItemDto implements ReservationListItem {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ example: 'VP2Z-QZD1' })
  reference!: string;

  @ApiProperty({ enum: Object.values(BookingStatus) })
  status!: BookingStatus;

  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty()
  listingTitle!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'The organization that listed the stay, and answers for it.',
  })
  organizationId!: Uuid;

  @ApiProperty({ nullable: true, type: String, example: 'Accra Homes' })
  organizationName!: string | null;

  @ApiProperty({ format: 'uuid' })
  guestUserId!: Uuid;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Ama Mensah',
    description: 'Null once the guest’s account is closed.',
  })
  guestName!: string | null;

  @ApiProperty({ example: '2027-01-10' })
  arrival!: IsoDate;

  @ApiProperty({ example: '2027-01-13' })
  departure!: IsoDate;

  @ApiProperty({ example: 2 })
  guests!: number;

  @ApiProperty({ type: MoneyDto })
  total!: MoneyDto;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;
}

export class ReservationListPageDto implements CursorPage<ReservationListItem> {
  @ApiProperty({ type: [ReservationListItemDto] })
  items!: ReservationListItemDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

function present({ booking, organizationName, guestName }: StaffBooking): ReservationListItem {
  return {
    id: asUuid(booking.id),
    reference: booking.reference,
    status: booking.status,
    listingId: asUuid(booking.listingId),
    listingTitle: booking.listingTitle,
    organizationId: asUuid(booking.organizationId),
    organizationName,
    guestUserId: asUuid(booking.guestUserId),
    guestName,
    arrival: asIsoDate(booking.arrivalDate),
    departure: asIsoDate(booking.departureDate),
    guests: booking.guests,
    total: money(Number(booking.totalMinor), booking.currency),
    createdAt: asIsoDateTime(booking.createdAt),
  };
}

/** Staff finding any reservation. Read only: each opens at `GET /bookings/{bookingId}`. */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/bookings')
export class AdminBookingsController {
  constructor(private readonly bookings: StaffBookings) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent, PlatformRole.FinanceOperator)
  @ApiOperation({
    summary: 'Find reservations',
    description:
      'Every reservation, newest first, by reference, state, organization, guest or arrival date. Cursor ' +
      'paginated. Platform administrators, support agents and finance operators.',
  })
  @ApiOkResponse({ type: ReservationListPageDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
    ],
    [422, 'A query under two characters, an unknown status, or an invalid id or date'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: ReservationsQueryDto,
  ): Promise<CursorPage<ReservationListItem>> {
    const page = await this.bookings.list(subject, query);
    return { items: page.items.map(present), pageInfo: { ...page.pageInfo } };
  }
}
