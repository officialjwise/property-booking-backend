import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import {
  AdPlacement,
  AddressDisplayPolicy,
  LandTenure,
  ListingIntent,
  PropertyType,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_MAX_RADIUS_KM,
  SearchPlacement,
  SearchSort,
  type CreateSearchPromotionRequest,
  type CursorPage,
  type IsoDateTime,
  type ListingMap,
  type ListingSearchPage,
  type ListingSearchResult,
  type MapCluster,
  type MapPoint,
  type Money,
  type PromotedListingsPage,
  type SavedListingView,
  type SavedListingsQuery,
  type SearchPromotionView,
  type SearchResultLocation,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import {
  ApproximateAreaDto,
  ListingMoneyViewDto,
  ListingPriceViewDto,
  PublicCoordinatesDto,
  PublicFloorAreaDto,
  PublicLandDto,
} from '@/modules/listings/public';
import type { RawSearchInput } from '../domain/search-criteria';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
/** `a,b,c` into a list; a repeated parameter already is one. */
const list = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
    : value;

/* ------------------------------------------------------------------ inputs */

/**
 * The filters search and the map share. Each is checked for shape here;
 * the rules across them are in `criteriaFrom`. An unknown parameter is a
 * `422` (SEA-009).
 */
export class ListingFiltersDto implements RawSearchInput {
  @ApiProperty({
    enum: Object.values(ListingIntent),
    description:
      'Required. One intent per result set: prices of different intents are never mixed.',
  })
  @IsIn(Object.values(ListingIntent))
  intent!: ListingIntent;

  @ApiPropertyOptional({
    maxLength: 200,
    description: 'Free text over title, description, locality and type.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  q?: string;

  @ApiPropertyOptional({ example: 'GH', description: 'ISO 3166-1 alpha-2.' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be an ISO 3166-1 alpha-2 code' })
  country?: string;

  @ApiPropertyOptional({ example: 'Greater Accra', maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  administrativeArea?: string;

  @ApiPropertyOptional({ example: 'Osu', maxLength: 100, description: 'Matched fuzzily.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  locality?: string;

  @ApiPropertyOptional({
    description: `Comma-separated: ${Object.values(PropertyType).join(', ')}.`,
    example: 'single_dwelling,apartment_block',
  })
  @IsOptional()
  @Transform(list)
  @IsArray()
  @ArrayMaxSize(8)
  @IsIn(Object.values(PropertyType), { each: true })
  propertyType?: PropertyType[];

  @ApiPropertyOptional({ minimum: 0, description: 'Integer minor units. Needs currency.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  minPrice?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Integer minor units. Needs currency.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  maxPrice?: number;

  @ApiPropertyOptional({ example: 'GHS', description: 'ISO 4217. Only prices in it are returned.' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  minBedrooms?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  minBathrooms?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Square metres.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(10_000_000)
  minFloorAreaSqm?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Square metres.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(10_000_000)
  maxFloorAreaSqm?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Land parcel, square metres.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000_000)
  minParcelSqm?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Land parcel, square metres.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000_000)
  maxParcelSqm?: number;

  @ApiPropertyOptional({ description: `Comma-separated: ${Object.values(LandTenure).join(', ')}.` })
  @IsOptional()
  @Transform(list)
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(Object.values(LandTenure), { each: true })
  tenure?: LandTenure[];

  @ApiPropertyOptional({ minimum: 1, maximum: 50, description: 'Short stay only.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  guests?: number;

  @ApiPropertyOptional({
    example: '2027-01-10',
    description:
      'Short stay only, with departure, on the property’s own calendar. Only listings a guest could have ' +
      'for every night are returned, each with the stay’s total.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  arrival?: string;

  @ApiPropertyOptional({ example: '2027-01-14', description: 'Short stay only, with arrival.' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  departure?: string;

  @ApiPropertyOptional({
    example: '5.6037,-0.1870',
    description: 'latitude,longitude. With radiusKm, a radius search; alone, distances are shown.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  near?: string;

  @ApiPropertyOptional({ minimum: 0.1, maximum: SEARCH_MAX_RADIUS_KM })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(0.1)
  radiusKm?: number;
}

/** `ListingSearchQuery` on the wire; lists already split. */
export class SearchListingsQueryDto extends ListingFiltersDto {
  @ApiPropertyOptional({
    example: '5.55,-0.25,5.65,-0.15',
    description: 'minLatitude,minLongitude,maxLatitude,maxLongitude.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  bbox?: string;

  @ApiPropertyOptional({ enum: Object.values(SearchSort), default: SearchSort.Relevance })
  @IsOptional()
  @IsIn(Object.values(SearchSort))
  sort?: SearchSort;

  @ApiPropertyOptional({
    description: 'Opaque: the previous page’s pageInfo.nextCursor, for the same query.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'cursor is not a cursor this API issued' })
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: SEARCH_MAX_LIMIT,
    default: SEARCH_DEFAULT_LIMIT,
    description: 'Values above the maximum are rejected, not clamped.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SEARCH_MAX_LIMIT)
  limit?: number;
}

/**
 * `GET /promoted-listings`. The slot, and for a locality feature the
 * locality. Nothing else: no parameter removes or renames the promoted
 * label, and an unknown one is refused (ADS-012).
 */
export class PromotedListingsQueryDto {
  @ApiProperty({
    enum: [AdPlacement.HomepageFeature, AdPlacement.LocalityFeature],
    description: 'search_result slots open the first page of GET /published-listings instead.',
  })
  @IsIn([AdPlacement.HomepageFeature, AdPlacement.LocalityFeature])
  placement!: typeof AdPlacement.HomepageFeature | typeof AdPlacement.LocalityFeature;

  @ApiPropertyOptional({
    example: 'East Legon',
    description:
      'Required for locality_feature, refused for homepage_feature: the homepage names none.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  locality?: string;
}

/** `ListingMapQuery` on the wire; lists already split. */
export class ListingMapQueryDto extends ListingFiltersDto {
  @ApiProperty({ example: '5.55,-0.25,5.65,-0.15', description: 'Required. The viewport.' })
  @IsString()
  @MaxLength(80)
  bbox!: string;

  @ApiProperty({ minimum: 0, maximum: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  zoom!: number;
}

export class CreateSearchPromotionRequestDto implements CreateSearchPromotionRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  listingId!: Uuid;

  @ApiProperty({ example: '2027-01-01T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  startsAt!: IsoDateTime;

  @ApiProperty({
    example: '2027-01-31T00:00:00.000Z',
    description: 'At most 90 days after startsAt.',
  })
  @IsISO8601({ strict: true })
  endsAt!: IsoDateTime;

  @ApiProperty({ example: 'Order 2027-0142, January featured slot.', maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

/* ------------------------------------------------------------------- views */

export class FullAddressResultLocationDto {
  @ApiProperty({ enum: [AddressDisplayPolicy.FullAddress] })
  precision!: typeof AddressDisplayPolicy.FullAddress;

  @ApiProperty()
  locality!: string;

  @ApiProperty()
  administrativeArea!: string;

  @ApiProperty()
  country!: string;

  @ApiProperty({ type: PublicCoordinatesDto })
  coordinates!: PublicCoordinatesDto;
}

export class AreaResultLocationDto {
  @ApiProperty({ enum: [AddressDisplayPolicy.StreetOnly, AddressDisplayPolicy.ApproximateArea] })
  precision!: typeof AddressDisplayPolicy.StreetOnly | typeof AddressDisplayPolicy.ApproximateArea;

  @ApiProperty()
  locality!: string;

  @ApiProperty()
  administrativeArea!: string;

  @ApiProperty()
  country!: string;

  @ApiProperty({ type: ApproximateAreaDto, description: 'An area, never the listing’s own point.' })
  area!: ApproximateAreaDto;
}

/**
 * Two shapes told apart by `precision`, one of them for two values. The mapping
 * names the schema for each value, as `PUBLIC_LOCATION_SCHEMA` does, so that a
 * generator need not guess from schema names.
 */
const LOCATION = {
  oneOf: [
    { $ref: getSchemaPath(FullAddressResultLocationDto) },
    { $ref: getSchemaPath(AreaResultLocationDto) },
  ],
  discriminator: {
    propertyName: 'precision',
    mapping: {
      [AddressDisplayPolicy.FullAddress]: getSchemaPath(FullAddressResultLocationDto),
      [AddressDisplayPolicy.StreetOnly]: getSchemaPath(AreaResultLocationDto),
      [AddressDisplayPolicy.ApproximateArea]: getSchemaPath(AreaResultLocationDto),
    },
  },
  description: 'Only full_address carries coordinates; the others have no field for one.',
};

export class ListingSearchResultDto implements ListingSearchResult {
  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({
    enum: Object.values(SearchPlacement),
    description: 'promoted for paid placement. Always present: never shown by styling alone.',
  })
  placement!: SearchPlacement;

  @ApiProperty({ enum: Object.values(ListingIntent) })
  intent!: ListingIntent;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: ListingPriceViewDto })
  price!: ListingPriceViewDto;

  @ApiProperty({ enum: Object.values(PropertyType), nullable: true })
  propertyType!: PropertyType | null;

  @ApiProperty({ type: Number, nullable: true })
  bedrooms!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bathrooms!: number | null;

  @ApiProperty({ type: PublicFloorAreaDto, nullable: true })
  floorArea!: PublicFloorAreaDto | null;

  @ApiProperty({ type: Number, nullable: true })
  maxOccupancy!: number | null;

  @ApiProperty({ type: PublicLandDto, nullable: true })
  land!: PublicLandDto | null;

  @ApiProperty(LOCATION)
  location!: SearchResultLocation;

  @ApiProperty({ type: Number, nullable: true, description: 'From near to the display point, km.' })
  distanceKm!: number | null;

  @ApiProperty({
    type: ListingMoneyViewDto,
    nullable: true,
    description:
      'The whole price of the stay searched for, charges and taxes included, for guests or else one: what ' +
      'a quote would say now. Null unless the search named arrival and departure.',
  })
  stayTotal!: Money | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'How many are left for every night searched, of a unit that has several. Null when more than 5 are, ' +
      'when there is only ever one, and when the search named no dates.',
  })
  unitsLeft!: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '/api/v1/media/0b0f2c3e-5a52-4a0e-9d0b-3a4c5d6e7f80/variants/display',
    description: 'The first approved photograph, relative to this API’s origin. Null without one.',
  })
  coverPhotoUrl!: string | null;

  @ApiProperty()
  publishedAt!: IsoDateTime;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Set on a result an advertiser paid for (ADS-015): send it to POST /ad-clicks when the result ' +
      'is opened, so the click is counted. Null on organic results and on platform promotions.',
  })
  clickToken!: string | null;
}

export class ListingSearchPageDto implements ListingSearchPage {
  @ApiProperty({ type: [ListingSearchResultDto] })
  items!: ListingSearchResultDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class SavedListingsQueryDto extends CursorPageQueryDto implements SavedListingsQuery {
  @ApiPropertyOptional({
    enum: Object.values(ListingIntent),
    description: 'Only listings of this intent that are public now, for comparing side by side.',
  })
  @IsOptional()
  @IsIn(Object.values(ListingIntent))
  intent?: ListingIntent;
}

export class SavedListingViewDto implements SavedListingView {
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'date-time' }) savedAt!: IsoDateTime;
  @ApiProperty({
    type: ListingSearchResultDto,
    nullable: true,
    description: 'As public search shows it now. Null once it has left public view.',
  })
  listing!: ListingSearchResultDto | null;
}

export class SavedListingPageDto implements CursorPage<SavedListingView> {
  @ApiProperty({ type: [SavedListingViewDto] }) items!: SavedListingViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class PromotedListingsPageDto implements PromotedListingsPage {
  @ApiProperty({
    type: [ListingSearchResultDto],
    description:
      'Each labelled placement=promoted, with a clickToken. At most the slot’s stated maximum.',
  })
  items!: ListingSearchResultDto[];

  @ApiProperty({ type: CursorPageInfoDto, description: 'One page: nextCursor is always null.' })
  pageInfo!: CursorPageInfoDto;
}

export class MapClusterDto implements MapCluster {
  @ApiProperty({ description: 'The grid cell’s centre, not its members’.' })
  latitude!: number;

  @ApiProperty()
  longitude!: number;

  @ApiProperty()
  cellDegrees!: number;

  @ApiProperty()
  count!: number;
}

export class MapPointDto implements MapPoint {
  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty(LOCATION)
  location!: SearchResultLocation;
}

export class ListingMapDto implements ListingMap {
  @ApiProperty()
  zoom!: number;

  @ApiProperty({ enum: ['clusters', 'points'] })
  mode!: 'clusters' | 'points';

  @ApiProperty({ type: [MapClusterDto] })
  clusters!: MapClusterDto[];

  @ApiProperty({ type: [MapPointDto] })
  points!: MapPointDto[];
}

export class SearchPromotionViewDto implements SearchPromotionView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  startsAt!: IsoDateTime;

  @ApiProperty()
  endsAt!: IsoDateTime;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ format: 'uuid' })
  createdBy!: Uuid;

  @ApiProperty()
  createdAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  endedAt!: IsoDateTime | null;
}

export class SearchPromotionPageDto implements CursorPage<SearchPromotionView> {
  @ApiProperty({ type: [SearchPromotionViewDto] })
  items!: SearchPromotionViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}
