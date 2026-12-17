import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ListingIntent,
  ListingStatus,
  PlatformRole,
  asIsoDateTime,
  asUuid,
  type CursorPage,
  type IsoDateTime,
  type ListingListItem,
  type ListingsQuery,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsSearchText } from '@/common/validation/search-text';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import { priceOf } from '../application/listing-support';
import { StaffListings, type StaffListing } from '../application/staff-listings';
import { ListingPriceViewDto } from './listing.dto';

export class ListingsQueryDto extends CursorPageQueryDto implements ListingsQuery {
  @ApiPropertyOptional({
    example: 'villa',
    minLength: 2,
    maxLength: 100,
    description: 'Part of a title, or a whole listing id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ApiPropertyOptional({ enum: Object.values(ListingStatus) })
  @IsOptional()
  @IsIn(Object.values(ListingStatus))
  status?: ListingStatus;

  @ApiPropertyOptional({ enum: Object.values(ListingIntent) })
  @IsOptional()
  @IsIn(Object.values(ListingIntent))
  intent?: ListingIntent;

  @ApiPropertyOptional({ format: 'uuid', description: 'Listings this organization publishes.' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class ListingListItemDto implements ListingListItem {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ nullable: true, type: String, example: 'Accra Homes' })
  organizationName!: string | null;

  @ApiProperty({ format: 'uuid' })
  propertyId!: Uuid;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  unitId!: Uuid | null;

  @ApiProperty({ enum: Object.values(ListingIntent) })
  intent!: ListingIntent;

  @ApiProperty({ enum: Object.values(ListingStatus) })
  status!: ListingStatus;

  @ApiProperty({ example: 'Four-bedroom villa for sale in East Legon' })
  title!: string;

  @ApiProperty({ type: ListingPriceViewDto, nullable: true })
  price!: ListingPriceViewDto | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  publishedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  expiresAt!: IsoDateTime | null;
}

export class ListingListPageDto implements CursorPage<ListingListItem> {
  @ApiProperty({ type: [ListingListItemDto] })
  items!: ListingListItemDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

function present({ listing, organizationName }: StaffListing): ListingListItem {
  return {
    id: asUuid(listing.id),
    organizationId: asUuid(listing.organizationId),
    organizationName,
    propertyId: asUuid(listing.propertyId),
    unitId: listing.unitId === null ? null : asUuid(listing.unitId),
    intent: listing.intent,
    status: listing.status,
    title: listing.title,
    price: priceOf(listing),
    createdAt: asIsoDateTime(listing.createdAt),
    publishedAt: listing.publishedAt === null ? null : asIsoDateTime(listing.publishedAt),
    expiresAt: listing.expiresAt === null ? null : asIsoDateTime(listing.expiresAt),
  };
}

/** Staff finding any listing. Read only: each opens at `GET /listings/{listingId}`. */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/listings')
export class AdminListingsController {
  constructor(private readonly listings: StaffListings) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Find listings',
    description:
      'Every listing in any state, newest first, by part of a title, state, intent or organization. Cursor ' +
      'paginated. Platform administrators and support agents.',
  })
  @ApiOkResponse({ type: ListingListPageDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
    ],
    [422, 'A query under two characters, or an unknown status, intent or organization id'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: ListingsQueryDto,
  ): Promise<CursorPage<ListingListItem>> {
    const page = await this.listings.list(subject, query);
    return { items: page.items.map(present), pageInfo: { ...page.pageInfo } };
  }
}
