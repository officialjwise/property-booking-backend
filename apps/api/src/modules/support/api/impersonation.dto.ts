import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IMPERSONATION_DEFAULT_MINUTES,
  IMPERSONATION_MAX_MINUTES,
  type ImpersonationConsentView,
  type ImpersonationView,
  type IsoDateTime,
  type StartImpersonationRequest,
  type StartedImpersonation,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class ImpersonationConsentViewDto implements ImpersonationConsentView {
  @ApiProperty({ format: 'uuid' }) caseId!: Uuid;
  @ApiProperty({ format: 'date-time' }) grantedAt!: IsoDateTime;
}

export class StartImpersonationRequestDto implements StartImpersonationRequest {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why, for the audit trail.' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: IMPERSONATION_MAX_MINUTES,
    default: IMPERSONATION_DEFAULT_MINUTES,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(IMPERSONATION_MAX_MINUTES)
  minutes?: number;
}

export class ImpersonationViewDto implements ImpersonationView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) caseId!: Uuid;
  @ApiProperty({
    format: 'uuid',
    description: 'The case’s requester, whose view of the site it is.',
  })
  userId!: Uuid;
  @ApiProperty({ format: 'uuid' }) startedBy!: Uuid;
  @ApiProperty({ format: 'date-time' }) startedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) expiresAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  endedAt!: IsoDateTime | null;
}

export class StartedImpersonationDto extends ImpersonationViewDto implements StartedImpersonation {
  @ApiProperty({
    description:
      'A bearer token for the user’s view of the site, shown once. It only reads: anything but a GET answers ' +
      '403 IMPERSONATION_READ_ONLY. Every response to it carries x-impersonation-id and ' +
      'x-impersonation-expires-at.',
  })
  accessToken!: string;
}
