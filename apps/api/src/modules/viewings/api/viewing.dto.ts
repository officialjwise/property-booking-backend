import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  TravelStatus,
  ViewingAttendeeRole,
  ViewingCancellationReason,
  ViewingOutcome,
  ViewingSide,
  ViewingStatus,
  type AssignViewingRequest,
  type CancelViewingRequest,
  type CompleteViewingRequest,
  type CreateViewingRequest,
  type CursorPage,
  type IsoDateTime,
  type ProposeViewingRequest,
  type RecordTravelStatusRequest,
  type RequestViewingRequest,
  type TimeZoneId,
  type TravelStatusEventView,
  type UpdateViewingRequest,
  type UpdateViewingSettingsRequest,
  type Uuid,
  type ViewingAssignmentView,
  type ViewingSettingsView,
  type ViewingSlotView,
  type ViewingView,
  type MyViewingsQuery,
} from '@officialjwise/property-booking-contracts';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { ListFilter } from '@/common/validation/list-filter';
import { SLOT_DURATION_MINUTES } from '../domain/viewing-slot';

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const LOCAL_TIME_HELP =
  'A wall-clock time on the property’s own clock, `YYYY-MM-DDTHH:mm`, never an instant. A time the clock ' +
  'skips or shows twice that day is refused.';

/* ---------------------------------------------------------------- requests */

export class RequestViewingRequestDto implements RequestViewingRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  listingId!: Uuid;

  @ApiProperty({ example: '2026-12-10T14:30', description: LOCAL_TIME_HELP })
  @IsString()
  @Matches(LOCAL_TIME)
  localStart!: string;

  @ApiProperty({ minimum: SLOT_DURATION_MINUTES.min, maximum: SLOT_DURATION_MINUTES.max })
  @IsInt()
  @Min(SLOT_DURATION_MINUTES.min)
  @Max(SLOT_DURATION_MINUTES.max)
  durationMinutes!: number;
}

export class CreateViewingRequestDto implements CreateViewingRequest {
  @ApiProperty({ example: '2026-12-10T14:30', description: LOCAL_TIME_HELP })
  @IsString()
  @Matches(LOCAL_TIME)
  localStart!: string;

  @ApiProperty({ minimum: SLOT_DURATION_MINUTES.min, maximum: SLOT_DURATION_MINUTES.max })
  @IsInt()
  @Min(SLOT_DURATION_MINUTES.min)
  @Max(SLOT_DURATION_MINUTES.max)
  durationMinutes!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  assigneeUserId?: Uuid | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  secondAttendeeUserId?: Uuid | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  accompanied?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 1000,
    description: 'Seen by the organization only.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  safetyNote?: string | null;
}

export class ProposeViewingRequestDto implements ProposeViewingRequest {
  @ApiPropertyOptional({ example: '2026-12-11T10:00', description: LOCAL_TIME_HELP })
  @IsOptional()
  @IsString()
  @Matches(LOCAL_TIME)
  localStart?: string;

  @ApiPropertyOptional({ minimum: SLOT_DURATION_MINUTES.min, maximum: SLOT_DURATION_MINUTES.max })
  @IsOptional()
  @IsInt()
  @Min(SLOT_DURATION_MINUTES.min)
  @Max(SLOT_DURATION_MINUTES.max)
  durationMinutes?: number;
}

export class UpdateViewingRequestDto implements UpdateViewingRequest {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  accompanied?: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  safetyNote?: string | null;
}

export class CancelViewingRequestDto implements CancelViewingRequest {
  @ApiProperty({ enum: Object.values(ViewingCancellationReason) })
  @IsIn(Object.values(ViewingCancellationReason))
  reason!: ViewingCancellationReason;

  @ApiPropertyOptional({ nullable: true, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  note?: string | null;
}

export class CompleteViewingRequestDto implements CompleteViewingRequest {
  @ApiProperty({ enum: Object.values(ViewingOutcome) })
  @IsIn(Object.values(ViewingOutcome))
  outcome!: ViewingOutcome;
}

export class AssignViewingRequestDto implements AssignViewingRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  assigneeUserId!: Uuid;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  secondAttendeeUserId?: Uuid | null;
}

export class RecordTravelStatusRequestDto implements RecordTravelStatusRequest {
  @ApiProperty({ enum: Object.values(TravelStatus) })
  @IsIn(Object.values(TravelStatus))
  status!: TravelStatus;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: 180,
    description: 'With `running_late` only.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(180)
  minutesLate?: number | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'With `arrived` only: the device’s own advisory judgement that it is at the property. Recorded, never ' +
      'required, never blocking. No position is sent or stored.',
  })
  @IsOptional()
  @IsBoolean()
  geofenceConfirmed?: boolean | null;
}

export class UpdateViewingSettingsRequestDto implements UpdateViewingSettingsRequest {
  @ApiProperty()
  @IsBoolean()
  requireTwoPersonAttendance!: boolean;
}

/* ------------------------------------------------------------------ queries */

export class ViewingClockQueryDto {
  @ApiPropertyOptional({
    example: 'Europe/London',
    description: 'Also show the slot on this IANA zone’s clock, for a caller elsewhere.',
  })
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}

class ViewingPageQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ example: 'Europe/London' })
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}

/** `GET /me/viewings`. */
export class MyViewingsQueryDto extends ViewingPageQueryDto implements MyViewingsQuery {
  @ListFilter(Object.values(ViewingStatus), { example: 'proposed,confirmed' })
  status?: ViewingStatus[];
}

/**
 * `GET /organizations/{organizationId}/viewings`. Its `status` stays one
 * value, as it was before lists took several, so its generated type is
 * unchanged.
 */
export class ListViewingsQueryDto extends ViewingPageQueryDto {
  @ApiPropertyOptional({ enum: Object.values(ViewingStatus) })
  @IsOptional()
  @IsIn(Object.values(ViewingStatus))
  status?: ViewingStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Viewings this member attends, in either role.',
  })
  @IsOptional()
  @IsUUID('all')
  attendeeUserId?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Viewings ending after this instant.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Viewings starting before this instant.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

/* -------------------------------------------------------------------- views */

export class ViewerClockDto {
  @ApiProperty({ example: 'Europe/London' }) timeZone!: TimeZoneId;
  @ApiProperty({ example: '2026-12-10T14:30' }) localStart!: string;
  @ApiProperty({ example: '2026-12-10T15:15' }) localEnd!: string;
}

export class ViewingSlotViewDto implements ViewingSlotView {
  @ApiProperty({ example: 'Africa/Accra', description: 'The property’s zone.' })
  timeZone!: TimeZoneId;
  @ApiProperty({ example: '2026-12-10T14:30' }) localStart!: string;
  @ApiProperty({ example: '2026-12-10T15:15' }) localEnd!: string;
  @ApiProperty({ format: 'date-time' }) startsAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) endsAt!: IsoDateTime;
  @ApiProperty({ type: ViewerClockDto, nullable: true }) viewer!: ViewerClockDto | null;
}

export class ViewingCancellationDto {
  @ApiProperty({ enum: Object.values(ViewingCancellationReason) })
  reason!: ViewingCancellationReason;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ enum: Object.values(ViewingSide) }) side!: ViewingSide;
  @ApiProperty({ format: 'date-time' }) at!: IsoDateTime;
}

export class ViewingViewDto implements ViewingView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ format: 'uuid' }) conversationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) seekerUserId!: Uuid;
  @ApiProperty({ enum: Object.values(ViewingStatus) }) status!: ViewingStatus;
  @ApiProperty({ type: ViewingSlotViewDto }) slot!: ViewingSlotViewDto;
  @ApiProperty() accompanied!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'Null for the person viewing.' })
  safetyNote!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) assigneeUserId!: Uuid | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) secondAttendeeUserId!: Uuid | null;
  @ApiProperty({ type: ViewingCancellationDto, nullable: true })
  cancellation!: ViewingCancellationDto | null;
  @ApiProperty({ enum: Object.values(ViewingOutcome), nullable: true })
  outcome!: ViewingOutcome | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) updatedAt!: IsoDateTime;
  @ApiProperty() version!: number;
}

export class ViewingPageDto implements CursorPage<ViewingView> {
  @ApiProperty({ type: [ViewingViewDto] }) items!: ViewingViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ViewingAssignmentViewDto implements ViewingAssignmentView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) userId!: Uuid;
  @ApiProperty({ enum: Object.values(ViewingAttendeeRole) }) role!: ViewingAttendeeRole;
  @ApiProperty({ format: 'date-time' }) assignedAt!: IsoDateTime;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) assignedByUserId!: Uuid | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) endedAt!: IsoDateTime | null;
}

export class ViewingAssignmentPageDto implements CursorPage<ViewingAssignmentView> {
  @ApiProperty({ type: [ViewingAssignmentViewDto] }) items!: ViewingAssignmentViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class TravelStatusEventViewDto implements TravelStatusEventView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) viewingId!: Uuid;
  @ApiProperty({ enum: Object.values(TravelStatus) }) status!: TravelStatus;
  @ApiProperty({ type: Number, nullable: true }) minutesLate!: number | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: Boolean, nullable: true }) geofenceConfirmed!: boolean | null;
  @ApiProperty({ format: 'uuid' }) recordedByUserId!: Uuid;
  @ApiProperty({ format: 'date-time' }) recordedAt!: IsoDateTime;
}

export class TravelStatusEventPageDto implements CursorPage<TravelStatusEventView> {
  @ApiProperty({ type: [TravelStatusEventViewDto] }) items!: TravelStatusEventViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ViewingSettingsViewDto implements ViewingSettingsView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty() requireTwoPersonAttendance!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: IsoDateTime | null;
}
