import { ApiProperty } from '@nestjs/swagger';
import {
  LiveLocationUnavailableReason,
  SampleDiscardReason,
  SampleOutcome,
  TrackingCaptureMechanism,
  TrackingPurpose,
  TrackingSessionStatus,
  TrackingTerminationCause,
  type CreateTrackingSessionRequest,
  type CursorPage,
  type EtaRange,
  type IsoDateTime,
  type LiveLocationView,
  type LocationSampleRequest,
  type LocationSampleResult,
  type PositionView,
  type TrackingConsentRequest,
  type TrackingConsentView,
  type TrackingSessionView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';

export class CreateTrackingSessionRequestDto implements CreateTrackingSessionRequest {
  @ApiProperty({
    format: 'uuid',
    description: 'A confirmed viewing you are on, about to start or under way.',
  })
  @IsUUID()
  viewingId!: Uuid;
}

export class TrackingConsentRequestDto implements TrackingConsentRequest {
  @ApiProperty({
    enum: [true],
    description:
      'Must be literally `true`: nothing is assumed, pre-ticked or carried over (TRK-018).',
  })
  @Equals(true)
  affirmed!: true;

  @ApiProperty({ enum: Object.values(TrackingPurpose) })
  @IsIn(Object.values(TrackingPurpose))
  purpose!: TrackingPurpose;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: 10,
    description: 'Who may see the position: people on this viewing other than you, by account id.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  recipients!: Uuid[];

  @ApiProperty({ enum: Object.values(TrackingCaptureMechanism) })
  @IsIn(Object.values(TrackingCaptureMechanism))
  captureMechanism!: TrackingCaptureMechanism;

  @ApiProperty({
    minimum: 1,
    maximum: 1440,
    description:
      'How long the consent lasts. The server shortens it to its own maximum and to the viewing’s end plus a ' +
      'grace period, whichever comes first; the response says when it actually ends.',
  })
  @IsInt()
  @Min(1)
  @Max(1440)
  durationMinutes!: number;
}

export class LocationSampleRequestDto implements LocationSampleRequest {
  @ApiProperty({ minimum: -90, maximum: 90 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ minimum: -180, maximum: 180 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiProperty({
    minimum: 0,
    description:
      'The device’s stated accuracy. A reading less accurate than the threshold is refused.',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100_000)
  accuracyMetres!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the device took the reading.',
  })
  @IsISO8601({ strict: true })
  recordedAt!: IsoDateTime;

  @ApiProperty({
    minimum: 1,
    description: 'Increasing per session, from 1. A used number is discarded.',
  })
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  sequence!: number;
}

export class LocationSampleResultDto implements LocationSampleResult {
  @ApiProperty({ enum: Object.values(SampleOutcome) }) outcome!: SampleOutcome;
  @ApiProperty({ enum: Object.values(SampleDiscardReason), nullable: true })
  reason!: SampleDiscardReason | null;
}

export class PositionViewDto implements PositionView {
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
  @ApiProperty() accuracyMetres!: number;
  @ApiProperty({ type: String, format: 'date-time' }) recordedAt!: IsoDateTime;
  @ApiProperty({ description: 'How old the reading is now.' }) ageSeconds!: number;
  @ApiProperty({ description: 'Older than the staleness threshold: show it as such.' })
  stale!: boolean;
}

export class EtaRangeDto implements EtaRange {
  @ApiProperty() earliestMinutes!: number;
  @ApiProperty() latestMinutes!: number;
  @ApiProperty({
    description: 'The uncertainty, stated. Show it with the range: it is never a promise.',
  })
  statement!: string;
}

export class LiveLocationViewDto implements LiveLocationView {
  @ApiProperty() available!: boolean;
  @ApiProperty({ enum: Object.values(LiveLocationUnavailableReason), nullable: true })
  unavailableReason!: LiveLocationUnavailableReason | null;
  @ApiProperty({ type: PositionViewDto, nullable: true }) position!: PositionViewDto | null;
  @ApiProperty({ type: EtaRangeDto, nullable: true }) eta!: EtaRangeDto | null;
}

export class TrackingConsentViewDto implements TrackingConsentView {
  @ApiProperty({ format: 'uuid' }) grantedByUserId!: Uuid;
  @ApiProperty({ enum: Object.values(TrackingPurpose) }) purpose!: TrackingPurpose;
  @ApiProperty({ type: [String], format: 'uuid' }) recipients!: Uuid[];
  @ApiProperty({ enum: Object.values(TrackingCaptureMechanism) })
  captureMechanism!: TrackingCaptureMechanism;
  @ApiProperty({ type: String, format: 'date-time' }) grantedAt!: IsoDateTime;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: IsoDateTime;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt!: IsoDateTime | null;
}

export class TrackingSessionViewDto implements TrackingSessionView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) viewingId!: Uuid;
  @ApiProperty({ enum: Object.values(TrackingSessionStatus) }) status!: TrackingSessionStatus;
  @ApiProperty({ format: 'uuid' }) sharerUserId!: Uuid;
  @ApiProperty({ format: 'uuid' }) requestedByUserId!: Uuid;
  @ApiProperty({ type: TrackingConsentViewDto, nullable: true })
  consent!: TrackingConsentViewDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  expiresAt!: IsoDateTime | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  terminatedAt!: IsoDateTime | null;
  @ApiProperty({ enum: Object.values(TrackingTerminationCause), nullable: true })
  terminationCause!: TrackingTerminationCause | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ type: LiveLocationViewDto }) liveLocation!: LiveLocationViewDto;
}

export class TrackingSessionPageDto implements CursorPage<TrackingSessionView> {
  @ApiProperty({ type: [TrackingSessionViewDto] }) items!: TrackingSessionViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
