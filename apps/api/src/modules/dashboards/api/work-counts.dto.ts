import { ApiProperty } from '@nestjs/swagger';
import type {
  BookingStatus,
  ListingStatus,
  MyWorkCounts,
  OrganizationWorkCounts,
} from '@officialjwise/property-booking-contracts';

/*
 * One property per status, so a generated client reads
 * `reservationsByStatus.requested` as a number, every status present.
 * Each class implements `Record<Status, number>`, so a status added to the
 * enumeration and missing here fails to compile.
 */

/** How many reservations are in each status, zero included. */
export class ReservationStatusCountsDto implements Readonly<Record<BookingStatus, number>> {
  @ApiProperty({ minimum: 0, example: 0 })
  pending_payment!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  requested!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  confirmed!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  in_stay!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  completed!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  cancelled_by_guest!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  cancelled_by_host!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  cancelled_by_platform!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  no_show!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  disputed!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  declined!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  expired!: number;
}

/** How many listings are in each status, zero included. */
export class ListingStatusCountsDto implements Readonly<Record<ListingStatus, number>> {
  @ApiProperty({ minimum: 0, example: 0 })
  draft!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  submitted!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  in_review!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  published!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  paused!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  expired!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  withdrawn!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  let_or_sold!: number;

  @ApiProperty({ minimum: 0, example: 0 })
  archived!: number;
}

export class OrganizationWorkCountsDto implements OrganizationWorkCounts {
  @ApiProperty({
    type: ReservationStatusCountsDto,
    nullable: true,
    description:
      'What `GET /organizations/{organizationId}/bookings` lists, by status: the tabs. `requested` is the number ' +
      'to answer. Null when the caller may not list them.',
  })
  reservationsByStatus!: ReservationStatusCountsDto | null;

  @ApiProperty({
    type: ListingStatusCountsDto,
    nullable: true,
    description:
      'What `GET /organizations/{organizationId}/listings` lists, by status. Null when the caller may not list them.',
  })
  listingsByStatus!: ListingStatusCountsDto | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'Conversations in its inbox with a message from the other side the caller has not read: the badge. ' +
      'Null when the caller may not read the inbox.',
  })
  unreadConversations!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'Leads still `new`, waiting to be taken up. Null when the caller may not list leads.',
  })
  newLeads!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'Viewings a person asked for, waiting for the organization to confirm. Null when the caller may not list viewings.',
  })
  viewingsToConfirm!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'Open offers a person made, waiting for the organization’s answer; one past its expiry has lapsed and is not ' +
      'counted. Null when the caller may not list offers.',
  })
  offersToAnswer!: number | null;
}

export class MyWorkCountsDto implements MyWorkCounts {
  @ApiProperty({
    type: ReservationStatusCountsDto,
    description: 'What `GET /me/bookings` lists, by status: the trips tabs.',
  })
  bookingsByStatus!: ReservationStatusCountsDto;

  @ApiProperty({
    minimum: 0,
    description: 'The caller’s own conversations with a message they have not read.',
  })
  unreadConversations!: number;

  @ApiProperty({
    minimum: 0,
    description: 'Open offers the organization made or countered, waiting for the caller’s answer.',
  })
  offersToAnswer!: number;

  @ApiProperty({
    minimum: 0,
    description: 'Viewing times the organization proposed, waiting for the caller’s answer.',
  })
  viewingsToAnswer!: number;

  @ApiProperty({ minimum: 0, description: 'As `GET /me/notifications/unread-count`.' })
  unreadNotifications!: number;
}
