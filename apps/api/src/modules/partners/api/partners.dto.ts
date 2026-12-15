import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import {
  ChannelAdapterStatus,
  ListingIntent,
  PartnerAccessRefusal,
  PropertyType,
  PartnerCredentialStatus,
  PartnerEnvironment,
  PartnerFeedChangeKind,
  PartnerFeedField,
  PartnerState,
  PartnerType,
  type ApprovePartnerScopeRequest,
  type ChannelAdapterView,
  type CreatePartnerRequest,
  type CursorPage,
  type IsoDateTime,
  type IssuePartnerCredentialRequest,
  type IssuedPartnerCredential,
  type PartnerAccessLogEntryView,
  type PartnerContract,
  type PartnerCredentialView,
  type PartnerFeedListing,
  type PartnerProfileView,
  type PartnerScopeView,
  type PartnerView,
  type PublicLocation,
  type UpdatePartnerRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEmail,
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
import { CursorPageInfoDto } from '@/common/pagination/cursor';
import {
  ApproximateAreaLocationDto,
  FullAddressLocationDto,
  ListingPriceViewDto,
  PublicLandDto,
  PublicMediaItemDto,
  PublicUnitDto,
  StreetOnlyLocationDto,
} from '@/modules/listings/public';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/* ---------------------------------------------------------- administration */

export class CreatePartnerRequestDto implements CreatePartnerRequest {
  @ApiProperty({ example: 'Example Distribution Ltd', minLength: 1, maxLength: 200 })
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  legalName!: string;

  @ApiProperty({ enum: Object.values(PartnerType) })
  @IsIn(Object.values(PartnerType))
  type!: PartnerType;

  @ApiProperty({ example: 'A. Contact', minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  contactName!: string;

  @ApiProperty({ example: 'partnerships@example.com' })
  @Transform(trim)
  @IsEmail()
  @Length(3, 254)
  contactEmail!: string;

  @ApiProperty({ example: 60, minimum: 1, maximum: 6000, description: 'Requests a minute.' })
  @IsInt()
  @Min(1)
  @Max(6000)
  rateLimitPerMinute!: number;

  @ApiProperty({
    example: 50_000,
    minimum: 1,
    maximum: 10_000_000,
    description:
      'Listings a UTC day: the agreed volume (PRT-013). Past it, reads are refused and an alert is raised.',
  })
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  dailyItemVolume!: number;
}

export class PartnerContractDto implements PartnerContract {
  @ApiProperty({ example: 'AGR-2027-014', minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  reference!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: IsoDateTime;

  @ApiProperty({
    format: 'date-time',
    description:
      'After `startsAt`. From this instant every credential of the partner is refused, with nobody acting (PRT-007).',
  })
  @IsISO8601({ strict: true })
  endsAt!: IsoDateTime;
}

export class UpdatePartnerRequestDto implements UpdatePartnerRequest {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  contactName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsEmail()
  @Length(3, 254)
  contactEmail?: string;

  @ApiPropertyOptional({ type: PartnerContractDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerContractDto)
  contract?: PartnerContractDto;

  @ApiPropertyOptional({ minimum: 1, maximum: 6000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(6000)
  rateLimitPerMinute?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 10_000_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  dailyItemVolume?: number;

  @ApiPropertyOptional({
    enum: Object.values(PartnerState),
    description: '`suspended` refuses every credential of the partner from the next request.',
  })
  @IsOptional()
  @IsIn(Object.values(PartnerState))
  state?: PartnerState;

  @ApiProperty({
    description: 'The `version` last read. A change since is refused `STALE_VERSION`.',
  })
  @IsInt()
  @Min(1)
  version!: number;
}

export class ApprovePartnerScopeRequestDto implements ApprovePartnerScopeRequest {
  @ApiProperty({
    enum: Object.values(PartnerFeedField),
    isArray: true,
    description: 'Listing fields from the closed catalogue. Empty takes every field away.',
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(Object.values(PartnerFeedField).length)
  @IsIn(Object.values(PartnerFeedField), { each: true })
  fields!: PartnerFeedField[];

  @ApiProperty({
    enum: Object.values(ListingIntent),
    isArray: true,
    description: 'Which listings: by intent. Empty offers none.',
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(Object.values(ListingIntent).length)
  @IsIn(Object.values(ListingIntent), { each: true })
  intents!: ListingIntent[];

  @ApiProperty({ example: 'Agreement AGR-2027-014, schedule 2', minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class IssuePartnerCredentialRequestDto implements IssuePartnerCredentialRequest {
  @ApiProperty({ enum: Object.values(PartnerEnvironment) })
  @IsIn(Object.values(PartnerEnvironment))
  environment!: PartnerEnvironment;

  @ApiProperty({ example: 'listing-sync', description: '2 to 60 of a-z, 0-9 and hyphens.' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/, {
    message: 'integration must be 2 to 60 lower-case letters, digits and hyphens',
  })
  integration!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'To rotate: the live credential replaced. It keeps working for the overlap, then stops.',
  })
  @IsOptional()
  @IsUUID('4')
  replacesCredentialId?: Uuid;
}

export class PartnerScopeViewDto implements PartnerScopeView {
  @ApiProperty() version!: number;
  @ApiProperty({ enum: Object.values(PartnerFeedField), isArray: true })
  fields!: PartnerFeedField[];
  @ApiProperty({ enum: Object.values(ListingIntent), isArray: true }) intents!: ListingIntent[];
  @ApiProperty({ format: 'date-time' }) approvedAt!: IsoDateTime;
  @ApiProperty() reason!: string;
}

export class PartnerViewDto implements PartnerView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() legalName!: string;
  @ApiProperty({ enum: Object.values(PartnerType) }) type!: PartnerType;
  @ApiProperty() contactName!: string;
  @ApiProperty() contactEmail!: string;
  @ApiProperty({ nullable: true, type: String }) contractReference!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  contractStartsAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  contractEndsAt!: IsoDateTime | null;
  @ApiProperty({
    type: PartnerScopeViewDto,
    nullable: true,
    description: 'Null until a scope is approved: the default scope is empty (PRT-005).',
  })
  scope!: PartnerScopeViewDto | null;
  @ApiProperty() rateLimitPerMinute!: number;
  @ApiProperty() dailyItemVolume!: number;
  @ApiProperty({ enum: Object.values(PartnerState) }) state!: PartnerState;
  @ApiProperty({
    enum: Object.values(PartnerAccessRefusal),
    nullable: true,
    description: 'Why it may not read now; null when it may.',
  })
  accessRefusal!: PartnerAccessRefusal | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty() version!: number;
}

export class PartnerPageDto implements CursorPage<PartnerView> {
  @ApiProperty({ type: [PartnerViewDto] }) items!: PartnerViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class PartnerCredentialViewDto implements PartnerCredentialView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) partnerId!: Uuid;
  @ApiProperty({ enum: Object.values(PartnerEnvironment) }) environment!: PartnerEnvironment;
  @ApiProperty() integration!: string;
  @ApiProperty({ description: 'The public half of the key. The secret is never shown again.' })
  keyId!: string;
  @ApiProperty({ enum: Object.values(PartnerCredentialStatus) }) status!: PartnerCredentialStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  retiresAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  revokedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) replacesCredentialId!: Uuid | null;
}

export class PartnerCredentialPageDto implements CursorPage<PartnerCredentialView> {
  @ApiProperty({ type: [PartnerCredentialViewDto] }) items!: PartnerCredentialViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class IssuedPartnerCredentialDto implements IssuedPartnerCredential {
  @ApiProperty({ type: PartnerCredentialViewDto }) credential!: PartnerCredentialViewDto;
  @ApiProperty({
    description:
      'Send as `X-Partner-Key`. Shown in this response alone and stored only as a hash: keep it in a secret manager (PRT-003).',
  })
  key!: string;
}

export class PartnerAccessLogEntryViewDto implements PartnerAccessLogEntryView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ nullable: true, type: String }) credentialKeyId!: string | null;
  @ApiProperty() method!: string;
  @ApiProperty() route!: string;
  @ApiProperty() statusCode!: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The error code of a refused request.',
  })
  refusal!: string | null;
  @ApiProperty() itemsServed!: number;
  @ApiProperty() correlationId!: string;
  @ApiProperty({ format: 'date-time' }) at!: IsoDateTime;
}

export class PartnerAccessLogPageDto implements CursorPage<PartnerAccessLogEntryView> {
  @ApiProperty({ type: [PartnerAccessLogEntryViewDto] }) items!: PartnerAccessLogEntryViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ChannelAdapterViewDto implements ChannelAdapterView {
  @ApiProperty() code!: string;
  @ApiProperty({
    enum: Object.values(ChannelAdapterStatus),
    description: 'The only state there is. Never connected, pending or syncing (PRT-024, INV-E4).',
  })
  status!: ChannelAdapterStatus;
  @ApiProperty() reason!: string;
  @ApiProperty() featureEnabled!: boolean;
  @ApiProperty({ format: 'date-time' }) checkedAt!: IsoDateTime;
}

export class ChannelAdapterPageDto implements CursorPage<ChannelAdapterView> {
  @ApiProperty({ type: [ChannelAdapterViewDto] }) items!: ChannelAdapterViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

/* --------------------------------------------------------- partner surface */

export class PartnerProfileViewDto implements PartnerProfileView {
  @ApiProperty({ format: 'uuid' }) partnerId!: Uuid;
  @ApiProperty() legalName!: string;
  @ApiProperty({ enum: Object.values(PartnerFeedField), isArray: true })
  fields!: PartnerFeedField[];
  @ApiProperty({ enum: Object.values(ListingIntent), isArray: true }) intents!: ListingIntent[];
  @ApiProperty() rateLimitPerMinute!: number;
  @ApiProperty() dailyItemVolume!: number;
  @ApiProperty({ format: 'date-time' }) contractEndsAt!: IsoDateTime;
  @ApiProperty({ enum: Object.values(PartnerEnvironment) }) environment!: PartnerEnvironment;
}

/**
 * One listing as a partner receives it: its id and the fields of its scope,
 * each optional here because a scope names some of them. Each part has the
 * public listing's schema.
 */
@ApiExtraModels(FullAddressLocationDto, StreetOnlyLocationDto, ApproximateAreaLocationDto)
export class PartnerFeedListingDto implements PartnerFeedListing {
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiPropertyOptional({ enum: Object.values(ListingIntent) }) intent?: ListingIntent;
  @ApiPropertyOptional() title?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) description?: string | null;
  @ApiPropertyOptional({ type: ListingPriceViewDto }) price?: ListingPriceViewDto;
  @ApiPropertyOptional({ enum: Object.values(PropertyType), nullable: true })
  propertyType?: PropertyType | null;
  @ApiPropertyOptional({ type: PublicUnitDto, nullable: true }) unit?: PublicUnitDto | null;
  @ApiPropertyOptional({ type: PublicLandDto, nullable: true }) land?: PublicLandDto | null;
  @ApiPropertyOptional({
    oneOf: [
      { $ref: getSchemaPath(FullAddressLocationDto) },
      { $ref: getSchemaPath(StreetOnlyLocationDto) },
      { $ref: getSchemaPath(ApproximateAreaLocationDto) },
    ],
    discriminator: { propertyName: 'precision' },
    description:
      'At the precision the listing’s address policy allows; only full_address has coordinates.',
  })
  location?: PublicLocation;
  @ApiPropertyOptional({ type: [PublicMediaItemDto] }) media?: PublicMediaItemDto[];
  @ApiPropertyOptional({ format: 'date-time' }) publishedAt?: IsoDateTime;
  @ApiPropertyOptional({ format: 'date-time' }) expiresAt?: IsoDateTime;
}

export class PartnerFeedChangeDto {
  @ApiProperty({ description: 'Opaque, increasing.' }) sequence!: string;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ enum: Object.values(PartnerFeedChangeKind) }) change!: PartnerFeedChangeKind;
  @ApiPropertyOptional({
    type: PartnerFeedListingDto,
    description:
      'On an `upsert` only: the listing as it is at this read, with its id and exactly the fields of the partner’s scope. A field outside the scope is absent, not null.',
  })
  listing?: PartnerFeedListingDto;
}

export class PartnerFeedPageInfoDto extends CursorPageInfoDto {
  @ApiProperty({ description: 'Always set: poll again from it.' })
  declare nextCursor: string;
}

export class PartnerFeedPageDto {
  @ApiProperty({ type: [PartnerFeedChangeDto] }) items!: PartnerFeedChangeDto[];
  @ApiProperty({ type: PartnerFeedPageInfoDto }) pageInfo!: PartnerFeedPageInfoDto;
}
