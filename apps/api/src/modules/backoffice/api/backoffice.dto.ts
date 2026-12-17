import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BookingStatus,
  ListingIntent,
  ListingStatus,
  OrganizationStatus,
  OrganizationType,
  StaffQueue,
  UserStatus,
  type AuditEventView,
  type AuditEventsQuery,
  type CursorPage,
  type IsoDateTime,
  type PlatformOverviewView,
  type StaffQueueFigures,
  type Uuid,
  type ValueCount,
} from '@officialjwise/property-booking-contracts';
import { IsISO8601, IsOptional, IsUUID, Length, Matches } from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

/* ---------------------------------------------------------------- overview */

class PersonStatusCountDto implements ValueCount<UserStatus> {
  @ApiProperty({ enum: Object.values(UserStatus) })
  value!: UserStatus;

  @ApiProperty({ example: 12 })
  count!: number;
}

class OrganizationStatusCountDto implements ValueCount<OrganizationStatus> {
  @ApiProperty({ enum: Object.values(OrganizationStatus) })
  value!: OrganizationStatus;

  @ApiProperty({ example: 12 })
  count!: number;
}

class OrganizationTypeCountDto implements ValueCount<OrganizationType> {
  @ApiProperty({ enum: Object.values(OrganizationType) })
  value!: OrganizationType;

  @ApiProperty({ example: 12 })
  count!: number;
}

class ListingStatusCountDto implements ValueCount<ListingStatus> {
  @ApiProperty({ enum: Object.values(ListingStatus) })
  value!: ListingStatus;

  @ApiProperty({ example: 12 })
  count!: number;
}

class ListingIntentCountDto implements ValueCount<ListingIntent> {
  @ApiProperty({ enum: Object.values(ListingIntent) })
  value!: ListingIntent;

  @ApiProperty({ example: 12 })
  count!: number;
}

class ReservationStatusCountDto implements ValueCount<BookingStatus> {
  @ApiProperty({ enum: Object.values(BookingStatus) })
  value!: BookingStatus;

  @ApiProperty({ example: 12 })
  count!: number;
}

class OverviewEnvironmentDto {
  @ApiProperty({ example: 'development', description: '`development`, `test` or `production`.' })
  name!: string;

  @ApiProperty({ example: 'sandbox', description: '`sandbox`: no real money moves.' })
  paymentProvider!: string;

  @ApiProperty({ description: 'Whether listing fees can be collected at all.' })
  feeCollection!: boolean;
}

class PeopleFiguresDto {
  @ApiProperty({ example: 40 })
  total!: number;

  @ApiProperty({ type: [PersonStatusCountDto] })
  byStatus!: PersonStatusCountDto[];
}

class OrganizationFiguresDto {
  @ApiProperty({ example: 6 })
  total!: number;

  @ApiProperty({ type: [OrganizationStatusCountDto] })
  byStatus!: OrganizationStatusCountDto[];

  @ApiProperty({ type: [OrganizationTypeCountDto] })
  byType!: OrganizationTypeCountDto[];
}

class ListingFiguresDto {
  @ApiProperty({ example: 120 })
  total!: number;

  @ApiProperty({ type: [ListingStatusCountDto] })
  byStatus!: ListingStatusCountDto[];

  @ApiProperty({ type: [ListingIntentCountDto], description: 'Published listings only.' })
  publishedByIntent!: ListingIntentCountDto[];
}

class ReservationFiguresDto {
  @ApiProperty({ example: 32 })
  total!: number;

  @ApiProperty({ type: [ReservationStatusCountDto] })
  byStatus!: ReservationStatusCountDto[];
}

class StaffQueueFiguresDto implements StaffQueueFigures {
  @ApiProperty({ enum: Object.values(StaffQueue) })
  queue!: StaffQueue;

  @ApiProperty({ example: 3, description: 'Claimed or not.' })
  waiting!: number;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-02T09:41:00.000Z',
    description: 'When the oldest item still waiting arrived. Null when nothing waits.',
  })
  oldestAt!: IsoDateTime | null;
}

export class PlatformOverviewViewDto implements PlatformOverviewView {
  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  asOf!: IsoDateTime;

  @ApiProperty({
    type: OverviewEnvironmentDto,
    description: 'Where these figures come from. Show it unmistakably (ADM-033).',
  })
  environment!: OverviewEnvironmentDto;

  @ApiProperty({ type: PeopleFiguresDto })
  people!: PeopleFiguresDto;

  @ApiProperty({ type: OrganizationFiguresDto })
  organizations!: OrganizationFiguresDto;

  @ApiProperty({ type: ListingFiguresDto })
  listings!: ListingFiguresDto;

  @ApiProperty({ type: ReservationFiguresDto })
  reservations!: ReservationFiguresDto;

  @ApiProperty({ type: [StaffQueueFiguresDto] })
  queues!: StaffQueueFiguresDto[];
}

/* ------------------------------------------------------------- audit trail */

const NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;

export class AuditEventsQueryDto extends CursorPageQueryDto implements AuditEventsQuery {
  @ApiPropertyOptional({
    example: 'auth.login.failed',
    description: 'A whole action, or an area of them such as `auth` or `auth.login`.',
  })
  @IsOptional()
  @Length(2, 100)
  @Matches(NAME, { message: 'action is not the name of an action or an area' })
  action?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Who did it.' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Within this organization.' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ example: 'user', description: 'The kind of thing it was done to.' })
  @IsOptional()
  @Length(2, 100)
  @Matches(NAME, { message: 'targetType is not a kind of target' })
  targetType?: string;

  @ApiPropertyOptional({ description: 'The id of the thing it was done to.' })
  @IsOptional()
  @Length(1, 200)
  targetId?: string;

  @ApiPropertyOptional({
    example: '2026-12-01T00:00:00.000Z',
    description: 'At or after this instant.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-02T00:00:00.000Z', description: 'Before this instant.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  until?: string;
}

class AuditActorDto {
  @ApiProperty({ enum: ['user', 'partner', 'system', 'support'] })
  type!: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  id!: Uuid | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Ama Mensah',
    description: 'A person’s name now. Null for the system, a partner or a closed account.',
  })
  displayName!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The staff role they acted in, when the action records one.',
  })
  role!: string | null;
}

class AuditTargetDto {
  @ApiProperty({ example: 'user' })
  type!: string;

  @ApiProperty()
  id!: string;
}

export class AuditEventViewDto implements AuditEventView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  occurredAt!: IsoDateTime;

  @ApiProperty({ example: 'user.suspended' })
  action!: string;

  @ApiProperty({ type: AuditActorDto })
  actor!: AuditActorDto;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'The support agent who acted as the person, if one did.',
  })
  impersonatorId!: Uuid | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  organizationId!: Uuid | null;

  @ApiProperty({ type: AuditTargetDto })
  target!: AuditTargetDto;

  @ApiProperty({ nullable: true, type: String })
  reason!: string | null;

  @ApiProperty({ description: 'Finds everything one request did.' })
  correlationId!: string;
}

export class AuditEventPageDto implements CursorPage<AuditEventView> {
  @ApiProperty({ type: [AuditEventViewDto] })
  items!: AuditEventViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}
