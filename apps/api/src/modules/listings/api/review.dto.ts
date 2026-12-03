import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ListingIntent,
  ListingReviewOutcome,
  ListingReviewStatus,
  PropertyType,
  type CursorPage,
  type DecideListingReviewRequest,
  type IsoDateTime,
  type ListingReviewQueueItem,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';
import { ListingPriceViewDto } from './listing.dto';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class DecideListingReviewRequestDto implements DecideListingReviewRequest {
  @ApiProperty({ enum: Object.values(ListingReviewOutcome) })
  @IsIn(Object.values(ListingReviewOutcome))
  outcome!: ListingReviewOutcome;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Required for a rejection; shown to the organization.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason?: string;
}

export class ReviewedListingDto {
  @ApiProperty({ enum: Object.values(ListingIntent) })
  intent!: ListingIntent;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: ListingPriceViewDto, nullable: true })
  price!: ListingPriceViewDto | null;

  @ApiProperty({ enum: Object.values(PropertyType), nullable: true })
  propertyType!: PropertyType | null;

  @ApiProperty({ type: String, nullable: true, description: 'The area only: never a street.' })
  locality!: string | null;

  @ApiProperty({ type: String, nullable: true })
  administrativeArea!: string | null;

  @ApiProperty({ type: String, nullable: true })
  country!: string | null;
}

export class ListingReviewQueueItemDto implements ListingReviewQueueItem {
  @ApiProperty({ format: 'uuid' })
  reviewId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  contentVersion!: number;

  @ApiProperty({ enum: Object.values(ListingReviewStatus) })
  status!: ListingReviewStatus;

  @ApiProperty()
  requestedAt!: IsoDateTime;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  claimedBy!: Uuid | null;

  @ApiProperty({ type: String, nullable: true })
  claimedUntil!: IsoDateTime | null;

  @ApiProperty({ type: ReviewedListingDto })
  listing!: ReviewedListingDto;
}

export class ListingReviewPageDto implements CursorPage<ListingReviewQueueItem> {
  @ApiProperty({ type: [ListingReviewQueueItemDto] })
  items!: ListingReviewQueueItemDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}
