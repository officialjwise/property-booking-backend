import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AuthorityCondition,
  CommissionBasis,
  ListingIntent,
  MandateStatus,
  type CommissionTerms,
  type CurrencyCode,
  type Money,
  type CursorPage,
  type EligibilityView,
  type GrantMandateRequest,
  type IsoDateTime,
  type MandateVersionView,
  type MandateView,
  type ReviseMandateRequest,
  type RevokeMandateRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

const INTENTS = Object.values(ListingIntent);
const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class MoneyDto implements Money {
  @ApiProperty({ example: 250000, description: 'Integer minor units.' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class CommissionTermsDto implements CommissionTerms {
  @ApiProperty({ enum: Object.values(CommissionBasis) })
  @IsIn(Object.values(CommissionBasis))
  basis!: CommissionBasis;

  @ApiPropertyOptional({ example: 250, description: 'For percentage: 1 to 10000 basis points.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  rateBasisPoints?: number;

  @ApiPropertyOptional({ type: MoneyDto, description: 'For fixed_amount.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => MoneyDto)
  amount?: MoneyDto;
}

export class GrantMandateRequestDto implements GrantMandateRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  grantingOrganizationId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  receivingOrganizationId!: Uuid;

  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 50 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  propertyIds!: Uuid[];

  @ApiProperty({ enum: INTENTS, isArray: true, minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(INTENTS.length)
  @IsIn(INTENTS, { each: true })
  intents!: ListingIntent[];

  @ApiProperty()
  @IsBoolean()
  isExclusive!: boolean;

  @ApiProperty({ example: '2026-12-01T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  startsAt!: IsoDateTime;

  @ApiProperty({ example: '2027-12-01T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  endsAt!: IsoDateTime;

  @ApiProperty({ type: CommissionTermsDto })
  @ValidateNested()
  @Type(() => CommissionTermsDto)
  commission!: CommissionTermsDto;
}

export class ReviseMandateRequestDto implements ReviseMandateRequest {
  @ApiPropertyOptional({ example: '2028-06-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: IsoDateTime;

  @ApiPropertyOptional({ type: CommissionTermsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CommissionTermsDto)
  commission?: CommissionTermsDto;
}

export class RevokeMandateRequestDto implements RevokeMandateRequest {
  @ApiProperty({ example: 'Sold privately.', minLength: 3, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class MandateVersionViewDto implements MandateVersionView {
  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ example: '2026-12-01T00:00:00.000Z' })
  startsAt!: IsoDateTime;

  @ApiProperty({ example: '2027-12-01T00:00:00.000Z' })
  endsAt!: IsoDateTime;

  @ApiProperty({ type: CommissionTermsDto })
  commission!: CommissionTermsDto;

  @ApiProperty({ example: '2026-12-01T09:41:00.000Z' })
  effectiveFrom!: IsoDateTime;

  @ApiProperty({ example: '2026-12-01T09:41:00.000Z' })
  createdAt!: IsoDateTime;
}

export class MandateViewDto implements MandateView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  grantingOrganizationId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  receivingOrganizationId!: Uuid;

  @ApiProperty({ type: [String], format: 'uuid' })
  propertyIds!: Uuid[];

  @ApiProperty({ enum: INTENTS, isArray: true })
  intents!: ListingIntent[];

  @ApiProperty()
  isExclusive!: boolean;

  @ApiProperty({ enum: Object.values(MandateStatus) })
  status!: MandateStatus;

  @ApiProperty({ type: MandateVersionViewDto, description: 'The terms in force now.' })
  current!: MandateVersionViewDto;

  @ApiProperty({ example: '2026-12-01T09:41:00.000Z' })
  grantedAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  acceptedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  revokedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  revocationReason!: string | null;

  @ApiProperty({ nullable: true, type: String })
  expiredAt!: IsoDateTime | null;
}

export class MandatePageDto implements CursorPage<MandateView> {
  @ApiProperty({ type: [MandateViewDto] })
  items!: MandateViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class MandateVersionPageDto implements CursorPage<MandateVersionView> {
  @ApiProperty({ type: [MandateVersionViewDto] })
  items!: MandateVersionViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class ListMandatesQueryDto extends CursorPageQueryDto {
  @ApiProperty({ format: 'uuid', description: 'Mandates this organization granted or holds.' })
  @IsUUID('all')
  organizationId!: string;
}

export class EligibilityQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  propertyId!: string;

  @ApiProperty({ enum: INTENTS })
  @IsIn(INTENTS)
  intent!: ListingIntent;
}

class AuthorityDto {
  @ApiProperty({ enum: ['ownership', 'mandate'] })
  basis!: 'ownership' | 'mandate';

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  mandateId!: Uuid | null;
}

export class EligibilityViewDto implements EligibilityView {
  @ApiProperty()
  eligible!: boolean;

  @ApiProperty({ enum: Object.values(AuthorityCondition), isArray: true })
  unmetConditions!: AuthorityCondition[];

  @ApiProperty({ type: AuthorityDto, nullable: true })
  authority!: AuthorityDto | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  evaluatedAt!: IsoDateTime;
}
