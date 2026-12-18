import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ChargeBasis,
  NightSource,
  OccupancyBasis,
  RateOverrideKind,
  RatePlanStatus,
  StayLineKind,
  TaxBase,
  TaxMode,
  type AvailabilityDayView,
  type CancellationPolicyView,
  type CancellationTier,
  type CreateCancellationPolicyRequest,
  type CreateCancellationPolicyVersionRequest,
  type CreateRatePlanRequest,
  type CreateTaxRuleRequest,
  type CurrencyCode,
  type CursorPage,
  type IsoDate,
  type IsoDateTime,
  type Money,
  type NightResolutionView,
  type PublicAvailabilityView,
  type RateCharge,
  type RateOverride,
  type RatePlanView,
  type RetireTaxRuleRequest,
  type StayPriceLine,
  type StayPriceSnapshot,
  type TaxRuleView,
  type TimeZoneId,
  type UnitAvailabilityView,
  type UpdateAvailabilityRequest,
  type UpdateRatePlanRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Type } from 'class-transformer';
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
import { applyDecorators } from '@nestjs/common';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

/** The largest amount a plan names, in minor units: a thousand million of a two-decimal currency. */
const MAX_AMOUNT_MINOR = 100_000_000_000;

/** A local calendar date, `YYYY-MM-DD`, that exists. */
export function IsLocalDate(): PropertyDecorator {
  return applyDecorators(
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '$property must be a calendar date, YYYY-MM-DD' }),
    IsISO8601({ strict: true }, { message: '$property must be a date that exists' }),
  );
}

/* ---------------------------------------------------------------- requests */

export class CancellationTierDto implements CancellationTier {
  @ApiProperty({ minimum: 0, maximum: 730, example: 14 })
  @IsInt()
  @Min(0)
  @Max(730)
  daysBeforeArrival!: number;

  @ApiProperty({ minimum: 0, maximum: 100, example: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  refundPercent!: number;
}

export class CreateCancellationPolicyRequestDto implements CreateCancellationPolicyRequest {
  @ApiProperty({ example: 'Flexible' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ description: 'The words a guest reads, in full.' })
  @IsString()
  @Length(1, 5000)
  text!: string;

  @ApiProperty({ type: [CancellationTierDto], minItems: 1, maxItems: 10 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => CancellationTierDto)
  tiers!: CancellationTierDto[];
}

export class CreateCancellationPolicyVersionRequestDto implements CreateCancellationPolicyVersionRequest {
  @ApiProperty()
  @IsString()
  @Length(1, 5000)
  text!: string;

  @ApiProperty({ type: [CancellationTierDto], minItems: 1, maxItems: 10 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => CancellationTierDto)
  tiers!: CancellationTierDto[];
}

export class RateOverrideDto implements RateOverride {
  @ApiProperty({ enum: Object.values(RateOverrideKind) })
  @IsIn(Object.values(RateOverrideKind))
  kind!: RateOverrideKind;

  @ApiProperty({ example: '2027-12-24', description: 'First night covered.' })
  @IsLocalDate()
  startsOn!: IsoDate;

  @ApiProperty({ example: '2027-12-25', description: 'The night after the last covered.' })
  @IsLocalDate()
  endsBefore!: IsoDate;

  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    description: 'ISO weekdays, 1 Monday to 7 Sunday: weekday overrides only.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  weekdays!: number[] | null;

  @ApiProperty({ example: 60_000, description: 'The nightly amount, in minor units.' })
  @IsInt()
  @Min(0)
  @Max(MAX_AMOUNT_MINOR)
  amountMinor!: number;
}

export class RateChargeDto implements RateCharge {
  @ApiProperty({ example: 'cleaning' })
  @Matches(/^[a-z][a-z0-9_]{0,39}$/, { message: 'code is lower case letters, digits and _' })
  code!: string;

  @ApiProperty({ example: 'Cleaning' })
  @IsString()
  @Length(1, 80)
  label!: string;

  @ApiProperty({ enum: Object.values(ChargeBasis) })
  @IsIn(Object.values(ChargeBasis))
  basis!: ChargeBasis;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Minor units; null for a percentage.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_AMOUNT_MINOR)
  amountMinor!: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Hundredths of a percent, for percentage_of_accommodation only.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  basisPoints!: number | null;
}

export class CreateRatePlanRequestDto implements CreateRatePlanRequest {
  @ApiProperty({ example: 'Standard' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ example: 'GHS' })
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: string;

  @ApiProperty({ example: 45_000, description: 'Minor units, per night.' })
  @IsInt()
  @Min(0)
  @Max(MAX_AMOUNT_MINOR)
  baseAmountMinor!: number;

  @ApiProperty({ enum: Object.values(OccupancyBasis) })
  @IsIn(Object.values(OccupancyBasis))
  occupancyBasis!: OccupancyBasis;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  cancellationPolicyId!: Uuid;

  @ApiProperty({ example: '2027-01-01' })
  @IsLocalDate()
  activeFrom!: IsoDate;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Exclusive; null for no end.' })
  @IsOptional()
  @IsLocalDate()
  activeUntil!: IsoDate | null;

  @ApiProperty({ type: [RateOverrideDto], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RateOverrideDto)
  overrides!: RateOverrideDto[];

  @ApiProperty({ type: [RateChargeDto], maxItems: 20 })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RateChargeDto)
  charges!: RateChargeDto[];
}

export class UpdateRatePlanRequestDto implements UpdateRatePlanRequest {
  @ApiProperty({ description: 'The version you read. Anything else is refused as stale.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_AMOUNT_MINOR)
  baseAmountMinor?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cancellationPolicyId?: Uuid;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsLocalDate()
  activeUntil?: IsoDate | null;

  @ApiPropertyOptional({ type: [RateOverrideDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RateOverrideDto)
  overrides?: RateOverrideDto[];

  @ApiPropertyOptional({ type: [RateChargeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RateChargeDto)
  charges?: RateChargeDto[];

  @ApiPropertyOptional({ enum: [RatePlanStatus.Retired] })
  @IsOptional()
  @IsIn([RatePlanStatus.Retired])
  status?: typeof RatePlanStatus.Retired;
}

export class CreateTaxRuleRequestDto implements CreateTaxRuleRequest {
  @ApiProperty({ example: 'GH', description: 'ISO 3166-1 alpha-2: the property’s country.' })
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be an ISO 3166-1 alpha-2 code' })
  countryCode!: string;

  @ApiProperty({ example: 'Tourism levy' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ minimum: 1, maximum: 10_000, description: 'Hundredths of a percent.' })
  @IsInt()
  @Min(1)
  @Max(10_000)
  basisPoints!: number;

  @ApiProperty({ enum: Object.values(TaxMode) })
  @IsIn(Object.values(TaxMode))
  mode!: TaxMode;

  @ApiProperty({ enum: Object.values(TaxBase) })
  @IsIn(Object.values(TaxBase))
  base!: TaxBase;

  @ApiProperty({ example: '2027-01-01', description: 'The first arrival date it applies to.' })
  @IsLocalDate()
  activeFrom!: IsoDate;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsLocalDate()
  activeUntil!: IsoDate | null;
}

export class RetireTaxRuleRequestDto implements RetireTaxRuleRequest {
  @ApiProperty({
    example: '2028-01-01',
    description: 'The first arrival date it no longer applies to.',
  })
  @IsLocalDate()
  activeUntil!: IsoDate;
}

export class TaxRuleListQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ example: 'GH' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be an ISO 3166-1 alpha-2 code' })
  countryCode?: string;
}

export class UpdateAvailabilityRequestDto implements UpdateAvailabilityRequest {
  @ApiProperty({ example: '2027-03-01' })
  @IsLocalDate()
  from!: IsoDate;

  @ApiProperty({ example: '2027-04-01', description: 'Exclusive.' })
  @IsLocalDate()
  until!: IsoDate;

  @ApiProperty({
    description: 'Open to sell, or closed: a block, which the public cannot tell from sold.',
  })
  @IsBoolean()
  open!: boolean;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  minStay!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  maxStay!: number | null;

  @ApiProperty()
  @IsBoolean()
  closedToArrival!: boolean;

  @ApiProperty()
  @IsBoolean()
  closedToDeparture!: boolean;
}

export class DateRangeQueryDto {
  @ApiProperty({ example: '2027-03-01' })
  @IsLocalDate()
  from!: string;

  @ApiProperty({ example: '2027-04-01', description: 'Exclusive. At most 366 days after from.' })
  @IsLocalDate()
  until!: string;
}

/* ------------------------------------------------------------------- views */

export class MoneyDto implements Money {
  @ApiProperty({ example: 45_000, description: 'Integer minor units.' }) amountMinor!: number;
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
}

export class CancellationTierViewDto implements CancellationTier {
  @ApiProperty() daysBeforeArrival!: number;
  @ApiProperty() refundPercent!: number;
}

export class CancellationPolicyViewDto implements CancellationPolicyView {
  @ApiProperty({ format: 'uuid', description: 'The policy: the same for every version.' })
  id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty() version!: number;
  @ApiProperty() name!: string;
  @ApiProperty() text!: string;
  @ApiProperty({ type: [CancellationTierViewDto] }) tiers!: CancellationTierViewDto[];
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class CancellationPolicyPageDto implements CursorPage<CancellationPolicyView> {
  @ApiProperty({ type: [CancellationPolicyViewDto] }) items!: CancellationPolicyViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class RateOverrideViewDto implements RateOverride {
  @ApiProperty({ enum: Object.values(RateOverrideKind) }) kind!: RateOverrideKind;
  @ApiProperty({ format: 'date' }) startsOn!: IsoDate;
  @ApiProperty({ format: 'date' }) endsBefore!: IsoDate;
  @ApiProperty({ type: [Number], nullable: true }) weekdays!: number[] | null;
  @ApiProperty() amountMinor!: number;
}

export class RateChargeViewDto implements RateCharge {
  @ApiProperty() code!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: Object.values(ChargeBasis) }) basis!: ChargeBasis;
  @ApiProperty({ type: Number, nullable: true }) amountMinor!: number | null;
  @ApiProperty({ type: Number, nullable: true }) basisPoints!: number | null;
}

export class RatePlanViewDto implements RatePlanView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) unitId!: Uuid;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
  @ApiProperty() baseAmountMinor!: number;
  @ApiProperty({ enum: Object.values(OccupancyBasis) }) occupancyBasis!: OccupancyBasis;
  @ApiProperty({ format: 'uuid' }) cancellationPolicyId!: Uuid;
  @ApiProperty({ format: 'date' }) activeFrom!: IsoDate;
  @ApiProperty({ type: String, format: 'date', nullable: true }) activeUntil!: IsoDate | null;
  @ApiProperty({ enum: Object.values(RatePlanStatus) }) status!: RatePlanStatus;
  @ApiProperty({ type: [RateOverrideViewDto] }) overrides!: RateOverrideViewDto[];
  @ApiProperty({ type: [RateChargeViewDto] }) charges!: RateChargeViewDto[];
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) updatedAt!: IsoDateTime;
}

export class RatePlanPageDto implements CursorPage<RatePlanView> {
  @ApiProperty({ type: [RatePlanViewDto] }) items!: RatePlanViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ConsideredOverrideDto {
  @ApiProperty() index!: number;
  @ApiProperty({ enum: Object.values(RateOverrideKind) }) kind!: RateOverrideKind;
  @ApiProperty() covers!: boolean;
  @ApiProperty() chosen!: boolean;
}

export class NightResolutionViewDto implements NightResolutionView {
  @ApiProperty({ format: 'date' }) date!: IsoDate;
  @ApiProperty({ format: 'uuid' }) ratePlanId!: Uuid;
  @ApiProperty() ratePlanVersion!: number;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ enum: Object.values(NightSource) }) source!: NightSource;
  @ApiProperty({ type: Number, nullable: true }) overrideIndex!: number | null;
  @ApiProperty({ type: [ConsideredOverrideDto] }) considered!: ConsideredOverrideDto[];
  @ApiProperty() precedence!: string;
}

export class TaxRuleViewDto implements TaxRuleView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() countryCode!: string;
  @ApiProperty() name!: string;
  @ApiProperty() basisPoints!: number;
  @ApiProperty({ enum: Object.values(TaxMode) }) mode!: TaxMode;
  @ApiProperty({ enum: Object.values(TaxBase) }) base!: TaxBase;
  @ApiProperty({ format: 'date' }) activeFrom!: IsoDate;
  @ApiProperty({ type: String, format: 'date', nullable: true }) activeUntil!: IsoDate | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class TaxRulePageDto implements CursorPage<TaxRuleView> {
  @ApiProperty({ type: [TaxRuleViewDto] }) items!: TaxRuleViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class AvailabilityDayViewDto implements AvailabilityDayView {
  @ApiProperty({ format: 'date' }) date!: IsoDate;
  @ApiProperty({ description: 'False for a date never opened or closed: not offered.' })
  maintained!: boolean;
  @ApiProperty() capacity!: number;
  @ApiProperty() available!: number;
  @ApiProperty() closed!: boolean;
  @ApiProperty({ type: Number, nullable: true }) minStay!: number | null;
  @ApiProperty({ type: Number, nullable: true }) maxStay!: number | null;
  @ApiProperty() closedToArrival!: boolean;
  @ApiProperty() closedToDeparture!: boolean;
}

export class UnitAvailabilityViewDto implements UnitAvailabilityView {
  @ApiProperty({ format: 'uuid' }) unitId!: Uuid;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: TimeZoneId;
  @ApiProperty({ format: 'date', description: 'The last date anyone may stay.' })
  horizonEnd!: IsoDate;
  @ApiProperty({ type: [AvailabilityDayViewDto] }) days!: AvailabilityDayViewDto[];
}

export class PublicAvailabilityDayDto {
  @ApiProperty({ format: 'date' }) date!: IsoDate;
  @ApiProperty() available!: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'How many of a unit with several are left that night, when 5 or fewer are. Null otherwise: a unit ' +
      'of which there is one, plenty left, or a date that is not available.',
  })
  unitsLeft!: number | null;
}

export class PublicAvailabilityViewDto implements PublicAvailabilityView {
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: TimeZoneId;
  @ApiProperty({ type: [PublicAvailabilityDayDto] }) days!: PublicAvailabilityDayDto[];
}

export class StayPriceLineDto implements StayPriceLine {
  @ApiProperty({ enum: Object.values(StayLineKind) }) kind!: StayLineKind;
  @ApiProperty() code!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
}

export class StayNightDto {
  @ApiProperty({ format: 'date' }) date!: IsoDate;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ enum: Object.values(NightSource) }) source!: NightSource;
}

export class RatePlanReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() version!: number;
  @ApiProperty() name!: string;
}

export class StayPriceSnapshotDto implements StayPriceSnapshot {
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
  @ApiProperty({ format: 'date' }) arrival!: IsoDate;
  @ApiProperty({ format: 'date' }) departure!: IsoDate;
  @ApiProperty() guests!: number;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: TimeZoneId;
  @ApiProperty({ type: [StayNightDto] }) nights!: StayNightDto[];
  @ApiProperty({ type: [StayPriceLineDto], description: 'Added together, these are the total.' })
  lines!: StayPriceLineDto[];
  @ApiProperty({
    type: [StayPriceLineDto],
    description: 'Tax already inside a line: shown, never added.',
  })
  includedTaxes!: StayPriceLineDto[];
  @ApiProperty({ type: MoneyDto }) total!: MoneyDto;
  @ApiProperty({ type: RatePlanReferenceDto }) ratePlan!: RatePlanReferenceDto;
  @ApiProperty({ type: CancellationPolicyViewDto }) cancellationPolicy!: CancellationPolicyViewDto;
  @ApiProperty({ description: 'How amounts were rounded, in words.' }) rounding!: string;
}
