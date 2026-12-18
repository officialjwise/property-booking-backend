import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdCampaignState,
  AdChargeUnit,
  AdDeliveryStatus,
  AdDeliveryStop,
  AdObjective,
  AdPlacement,
  AdPricingModel,
  type AdCampaignBillView,
  type AdCampaignDelivery,
  type AdCampaignPerformance,
  type AdCampaignPlacementView,
  type AdCampaignView,
  type AdClickRequest,
  type AdClickResult,
  type AdPlacementCatalogue,
  type AdPlacementRateView,
  type AdPlacementView,
  type AdTargeting,
  type ChangeAdCampaignRequest,
  type CreateAdCampaignRequest,
  type CreateAdPlacementRateRequest,
  type CurrencyCode,
  type CursorPage,
  type IsoDateTime,
  type Money,
  type Uuid,
  type AdCampaignsQuery,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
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
import { ListFilter } from '@/common/validation/list-filter';
import { MoneyDto } from '@/modules/rates/public';
import { MAX_TARGET_LOCALITIES, TARGETING_FIELDS } from '../domain/advertising-rules';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/* ---------------------------------------------------------------- requests */

export class AdMoneyDto implements Money {
  @ApiProperty({
    example: 50_00,
    description: 'Integer minor units, more than zero. Never a float.',
  })
  @IsInt()
  @Min(1)
  @Max(9_000_000_000_000_000)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class CreateAdPlacementRateRequestDto implements CreateAdPlacementRateRequest {
  @ApiProperty({ enum: Object.values(AdPlacement) })
  @IsIn(Object.values(AdPlacement))
  placement!: AdPlacement;

  @ApiProperty({ enum: Object.values(AdChargeUnit) })
  @IsIn(Object.values(AdChargeUnit))
  chargeUnit!: AdChargeUnit;

  @ApiProperty({ type: AdMoneyDto, description: 'The price of one unit.' })
  @ValidateNested()
  @Type(() => AdMoneyDto)
  price!: AdMoneyDto;

  @ApiProperty({
    format: 'date-time',
    description:
      'Campaigns created from this instant are priced at it; never in the past. A campaign keeps the price it was created with.',
  })
  @IsISO8601({ strict: true })
  effectiveFrom!: IsoDateTime;

  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Launch rate card' })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/** Documents the targeting object; the use-case reads it as sent, so a refused field is named, not dropped. */
export class AdTargetingDto implements AdTargeting {
  @ApiProperty({
    type: [String],
    maxItems: MAX_TARGET_LOCALITIES,
    example: ['East Legon', 'Cantonments'],
    description:
      'Locality names, as listings and search name them. Empty or absent: everywhere the placement serves. ' +
      'A name with a digit, which reads as a coordinate, a code or an address, is refused.',
  })
  localities!: string[];
}

export class CreateAdCampaignRequestDto implements CreateAdCampaignRequest {
  @ApiProperty({
    format: 'uuid',
    description: 'One of the organization’s own listings, public now.',
  })
  @IsUUID()
  listingId!: Uuid;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({
    enum: Object.values(AdObjective),
    description: 'reach is charged by the impression, traffic by the click.',
  })
  @IsIn(Object.values(AdObjective))
  objective!: AdObjective;

  @ApiProperty({
    enum: Object.values(AdPlacement),
    isArray: true,
    minItems: 1,
    maxItems: 3,
    description: 'One to three slots, each once. One budget pays for all of them.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(Object.values(AdPlacement), { each: true })
  placements!: AdPlacement[];

  @ApiProperty({
    enum: Object.values(AdPricingModel),
    description:
      'fixed_price. There is no auction: auction is refused, AD_PRICING_MODEL_UNAVAILABLE.',
  })
  @IsIn(Object.values(AdPricingModel))
  pricingModel!: AdPricingModel;

  @ApiProperty({
    type: AdMoneyDto,
    description:
      'The hard cap (ADS-014). Delivery stops when what is left cannot pay for one more unit; it never ' +
      'overspends. Its currency prices every placement.',
  })
  @ValidateNested()
  @Type(() => AdMoneyDto)
  budget!: AdMoneyDto;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: IsoDateTime;

  @ApiProperty({
    format: 'date-time',
    description: 'After startsAt and in the future; at most 365 days after startsAt.',
  })
  @IsISO8601({ strict: true })
  endsAt!: IsoDateTime;

  @ApiPropertyOptional({
    type: AdTargetingDto,
    description:
      `Places only (ADS-018): ${TARGETING_FIELDS.join(', ')}. A field naming a protected attribute, an ` +
      'inferred sensitive characteristic or a person’s location is refused AD_TARGETING_PROHIBITED, with ' +
      'every such field in details; any other field is refused VALIDATION_FAILED.',
  })
  @IsOptional()
  @IsObject()
  targeting?: AdTargetingDto;
}

export class ChangeAdCampaignRequestDto implements ChangeAdCampaignRequest {
  @ApiProperty({ minimum: 1, description: 'The version last read.' })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional({
    enum: Object.values(AdCampaignState),
    description: 'paused to pause, active to resume, ended to end for good.',
  })
  @IsOptional()
  @IsIn(Object.values(AdCampaignState))
  state?: AdCampaignState;

  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({
    minimum: 1,
    description:
      'In the campaign’s currency; never below what it has spent (AD_BUDGET_BELOW_SPEND).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9_000_000_000_000_000)
  budgetMinor?: number;
}

export class AdClickRequestDto implements AdClickRequest {
  @ApiProperty({ description: 'The clickToken a promoted result carried.' })
  @IsString()
  @Length(1, 100)
  clickToken!: string;
}

/* ------------------------------------------------------------------- views */

export class AdPlacementViewDto implements AdPlacementView {
  @ApiProperty({ enum: Object.values(AdPlacement) }) placement!: AdPlacement;
  @ApiProperty() surface!: string;
  @ApiProperty({ type: Number, nullable: true }) maximumPerResponse!: number | null;
  @ApiProperty({ type: Number, nullable: true }) maximumSharePercent!: number | null;
  @ApiProperty() description!: string;
}

export class AdPlacementRateViewDto implements AdPlacementRateView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(AdPlacement) }) placement!: AdPlacement;
  @ApiProperty({ enum: Object.values(AdChargeUnit) }) chargeUnit!: AdChargeUnit;
  @ApiProperty({ type: MoneyDto }) price!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: IsoDateTime;
}

export class AdPlacementCatalogueDto implements AdPlacementCatalogue {
  @ApiProperty({ type: [AdPlacementViewDto] }) placements!: AdPlacementViewDto[];
  @ApiProperty({ type: [AdPlacementRateViewDto] }) rates!: AdPlacementRateViewDto[];
}

export class AdCampaignPlacementViewDto implements AdCampaignPlacementView {
  @ApiProperty({ enum: Object.values(AdPlacement) }) placement!: AdPlacement;
  @ApiProperty({ type: MoneyDto, description: 'Fixed when the campaign was created.' })
  unitPrice!: MoneyDto;
  @ApiProperty({
    description:
      'ADS-021, ADS-022: whether the organization’s subscription includes this placement now. False: the campaign does not deliver here until a plan that includes it is in force; nothing about the campaign is changed.',
  })
  entitled!: boolean;
}

export class AdTargetingViewDto implements AdTargeting {
  @ApiProperty({ type: [String] }) localities!: string[];
}

export class AdCampaignPerformanceDto implements AdCampaignPerformance {
  @ApiProperty({
    description: 'Deduplicated per viewer per 30 minutes; automated clients excluded.',
  })
  impressions!: number;

  @ApiProperty({ description: 'At most one per impression; automated clients excluded.' })
  clicks!: number;

  @ApiProperty({ type: MoneyDto }) spent!: MoneyDto;
  @ApiProperty({ type: MoneyDto }) remaining!: MoneyDto;
  @ApiProperty({ type: MoneyDto }) billed!: MoneyDto;
  @ApiProperty({ type: MoneyDto }) unbilled!: MoneyDto;
}

export class AdCampaignDeliveryDto implements AdCampaignDelivery {
  @ApiProperty({ enum: Object.values(AdDeliveryStatus) }) status!: AdDeliveryStatus;

  @ApiProperty({
    enum: Object.values(AdDeliveryStop),
    isArray: true,
    description: 'Every reason it is not delivering now; empty while it is.',
  })
  reasons!: AdDeliveryStop[];
}

export class AdCampaignViewDto implements AdCampaignView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: Object.values(AdObjective) }) objective!: AdObjective;
  @ApiProperty({ type: [AdCampaignPlacementViewDto] }) placements!: AdCampaignPlacementViewDto[];
  @ApiProperty({ enum: Object.values(AdPricingModel) }) pricingModel!: AdPricingModel;
  @ApiProperty({ enum: Object.values(AdChargeUnit) }) chargeUnit!: AdChargeUnit;
  @ApiProperty({ type: MoneyDto }) budget!: MoneyDto;
  @ApiProperty({ type: AdTargetingViewDto }) targeting!: AdTargetingViewDto;
  @ApiProperty({ format: 'date-time' }) startsAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) endsAt!: IsoDateTime;
  @ApiProperty({ enum: Object.values(AdCampaignState) }) state!: AdCampaignState;
  @ApiProperty({ type: AdCampaignDeliveryDto }) delivery!: AdCampaignDeliveryDto;
  @ApiProperty({ type: AdCampaignPerformanceDto }) performance!: AdCampaignPerformanceDto;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) updatedAt!: IsoDateTime;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) endedAt!: IsoDateTime | null;
}

export class AdCampaignPageDto implements CursorPage<AdCampaignView> {
  @ApiProperty({ type: [AdCampaignViewDto] }) items!: AdCampaignViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class AdCampaignBillViewDto implements AdCampaignBillView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) campaignId!: Uuid;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty() deliveryCount!: number;
  @ApiProperty({ format: 'date-time' }) firstDeliveredAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) lastDeliveredAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) billedAt!: IsoDateTime;
}

export class AdCampaignBillPageDto implements CursorPage<AdCampaignBillView> {
  @ApiProperty({ type: [AdCampaignBillViewDto] }) items!: AdCampaignBillViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class AdClickResultDto implements AdClickResult {
  @ApiProperty({
    description:
      'False for a repeat click on the same impression, an automated client, or a campaign that cannot pay.',
  })
  counted!: boolean;
}

/** `GET /organizations/{organizationId}/ad-campaigns`. */
export class AdCampaignsQueryDto extends CursorPageQueryDto implements AdCampaignsQuery {
  @ListFilter(Object.values(AdCampaignState), {
    example: 'active,paused',
    description:
      'The state the advertiser set. Whether it delivers now is `delivery` on each campaign.',
  })
  state?: AdCampaignState[];
}
