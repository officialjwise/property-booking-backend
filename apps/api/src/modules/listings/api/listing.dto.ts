import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AddressDisplayPolicy,
  ListingIntent,
  ListingListSort,
  ListingOutcome,
  ListingReviewStatus,
  ListingStatus,
  ListingWithdrawalCause,
  PriceBasis,
  PropertyType,
  type CompleteListingRequest,
  type CreateListingRequest,
  type CurrencyCode,
  type CursorPage,
  type IsoDateTime,
  type ListingPrice,
  type ListingReviewSummary,
  type ListingRevisionView,
  type ListingView,
  type ListingWithdrawal,
  type Money,
  type OrganizationListingsQuery,
  type UpdateListingRequest,
  type Uuid,
  type WithdrawListingRequest,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsInt,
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
import { ListFilter, ListSort } from '@/common/validation/list-filter';
import { IsSearchText } from '@/common/validation/search-text';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** Free text with its length counted after trimming. */
const IsTrimmedText = (min: number, max: number) =>
  applyDecorators(Transform(trim), IsString(), Length(min, max));

/* ------------------------------------------------------------------ inputs */

export class ListingMoneyDto implements Money {
  @ApiProperty({ example: 450_000_00, description: 'Integer minor units. Never a float.' })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class ListingPriceDto implements ListingPrice {
  @ApiProperty({ type: ListingMoneyDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => ListingMoneyDto)
  amount!: ListingMoneyDto;

  @ApiProperty({
    enum: Object.values(PriceBasis),
    description: 'Always shown beside the figure. Must fit the intent.',
  })
  @IsIn(Object.values(PriceBasis))
  basis!: PriceBasis;
}

export class CreateListingRequestDto implements CreateListingRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  propertyId!: Uuid;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'A unit of the property.' })
  @IsOptional()
  @IsUUID()
  unitId?: Uuid | null;

  @ApiProperty({ enum: Object.values(ListingIntent) })
  @IsIn(Object.values(ListingIntent))
  intent!: ListingIntent;

  @ApiProperty({ example: 'Three-bedroom house in Airport Residential', maxLength: 120 })
  @IsTrimmedText(5, 120)
  title!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 5000 })
  @IsOptional()
  @IsTrimmedText(1, 5000)
  description?: string | null;

  @ApiPropertyOptional({ type: ListingPriceDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => ListingPriceDto)
  price?: ListingPriceDto | null;

  @ApiPropertyOptional({
    enum: Object.values(AddressDisplayPolicy),
    description: 'Defaults to approximate_area for residential supply, street_only otherwise.',
  })
  @IsOptional()
  @IsIn(Object.values(AddressDisplayPolicy))
  addressDisplayPolicy?: AddressDisplayPolicy;
}

export class UpdateListingRequestDto implements UpdateListingRequest {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsTrimmedText(5, 120)
  title?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 5000 })
  @IsOptional()
  @IsTrimmedText(1, 5000)
  description?: string | null;

  @ApiPropertyOptional({ type: ListingPriceDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => ListingPriceDto)
  price?: ListingPriceDto | null;

  @ApiPropertyOptional({ enum: Object.values(AddressDisplayPolicy) })
  @IsOptional()
  @IsIn(Object.values(AddressDisplayPolicy))
  addressDisplayPolicy?: AddressDisplayPolicy;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  unitId?: Uuid | null;
}

export class WithdrawListingRequestDto implements WithdrawListingRequest {
  @ApiProperty({ example: 'The owner has decided not to let it this year.', maxLength: 500 })
  @IsTrimmedText(3, 500)
  reason!: string;
}

export class CompleteListingRequestDto implements CompleteListingRequest {
  @ApiProperty({ enum: Object.values(ListingOutcome) })
  @IsIn(Object.values(ListingOutcome))
  outcome!: ListingOutcome;
}

/* ------------------------------------------------------------------- views */

export class ListingMoneyViewDto implements Money {
  @ApiProperty({ example: 450_000_00 })
  amountMinor!: number;

  @ApiProperty({ example: 'GHS' })
  currency!: CurrencyCode;
}

export class ListingPriceViewDto implements ListingPrice {
  @ApiProperty({ type: ListingMoneyViewDto })
  amount!: ListingMoneyViewDto;

  @ApiProperty({ enum: Object.values(PriceBasis) })
  basis!: PriceBasis;
}

export class ListingWithdrawalDto implements ListingWithdrawal {
  @ApiProperty({ enum: Object.values(ListingWithdrawalCause) })
  cause!: ListingWithdrawalCause;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  at!: IsoDateTime;
}

export class ListingReviewSummaryDto implements ListingReviewSummary {
  @ApiProperty({ enum: Object.values(ListingReviewStatus) })
  status!: ListingReviewStatus;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty()
  requestedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  decidedAt!: IsoDateTime | null;
}

export class ListingViewDto implements ListingView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  propertyId!: Uuid;

  @ApiProperty({ enum: Object.values(PropertyType), nullable: true })
  propertyType!: PropertyType | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  unitId!: Uuid | null;

  @ApiProperty({ enum: Object.values(ListingIntent) })
  intent!: ListingIntent;

  @ApiProperty({ enum: Object.values(ListingStatus) })
  status!: ListingStatus;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: ListingPriceViewDto, nullable: true })
  price!: ListingPriceViewDto | null;

  @ApiProperty({ enum: Object.values(AddressDisplayPolicy) })
  addressDisplayPolicy!: AddressDisplayPolicy;

  @ApiProperty({ example: 1 })
  contentVersion!: number;

  @ApiProperty()
  createdAt!: IsoDateTime;

  @ApiProperty()
  updatedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  submittedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  publishedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  expiresAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  pausedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  expiredAt!: IsoDateTime | null;

  @ApiProperty({ type: ListingWithdrawalDto, nullable: true })
  withdrawal!: ListingWithdrawalDto | null;

  @ApiProperty({ type: String, nullable: true })
  completedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  archivedAt!: IsoDateTime | null;

  @ApiProperty({ type: ListingReviewSummaryDto, nullable: true })
  review!: ListingReviewSummaryDto | null;
}

export class ListingPageDto implements CursorPage<ListingView> {
  @ApiProperty({ type: [ListingViewDto] })
  items!: ListingViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class ListingRevisionViewDto implements ListingRevisionView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actorId!: Uuid | null;

  @ApiProperty()
  changedAt!: IsoDateTime;

  @ApiProperty({ type: [String], example: ['price'] })
  changed!: string[];

  @ApiProperty()
  material!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  previous!: Record<string, unknown>;
}

export class ListingRevisionPageDto implements CursorPage<ListingRevisionView> {
  @ApiProperty({ type: [ListingRevisionViewDto] })
  items!: ListingRevisionViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/** `GET /organizations/{organizationId}/listings`. */
export class OrganizationListingsQueryDto
  extends CursorPageQueryDto
  implements OrganizationListingsQuery
{
  @ListFilter(Object.values(ListingStatus), { example: 'draft,in_review' })
  status?: ListingStatus[];

  @ApiPropertyOptional({ enum: Object.values(ListingIntent) })
  @IsOptional()
  @IsIn(Object.values(ListingIntent))
  intent?: ListingIntent;

  @ApiPropertyOptional({ format: 'uuid', description: 'The listings of one property.' })
  @IsOptional()
  @IsUUID()
  propertyId?: Uuid;

  @ApiPropertyOptional({
    example: 'Airport',
    minLength: 2,
    maxLength: 100,
    description: 'Part of the title, or a whole listing id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ListSort(
    Object.values(ListingListSort),
    '`newest` listing first; `updated`, the most recently changed first; `title`, A to Z.',
  )
  sort?: ListingListSort;
}
