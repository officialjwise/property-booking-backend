import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ImageContentType,
  OrganizationType,
  ProfileImageStatus,
  StorefrontAssetKind,
  StorefrontCondition,
  StorefrontReviewOutcome,
  StorefrontRevisionStatus,
  type CreateStorefrontContentStandardRequest,
  type CreateStorefrontRequest,
  type CursorPage,
  type DecideStorefrontRevisionRequest,
  type IsoDate,
  type IsoDateTime,
  type PublicListing,
  type PublicStorefront,
  type StorefrontAssetView,
  type StorefrontContentStandardView,
  type StorefrontLicence,
  type StorefrontRevisionView,
  type StorefrontView,
  type SubmitStorefrontRevisionRequest,
  type UpdateStorefrontRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';
import { PublicListingDto } from '@/modules/listings/public';
import { TrustSignalDto } from '@/modules/organizations/public';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Free text with its length counted after trimming. */
const IsTrimmedText = (min: number, max: number) =>
  applyDecorators(Transform(trim), IsString(), Length(min, max));

/** ADS-005. The database holds the same rule; reserved words are refused by the use-case. */
const IsSlug = () =>
  applyDecorators(
    IsString(),
    Length(3, 60),
    Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
      message: 'slug must be a-z, 0-9 and single hyphens, not starting or ending with one',
    }),
  );

const SLUG_DESCRIPTION =
  '3 to 60 characters of a-z, 0-9 and single hyphens. Reserved words, and words implying the ' +
  "platform's endorsement, are refused.";

/* ----------------------------------------------------------------- requests */

export class CreateStorefrontRequestDto implements CreateStorefrontRequest {
  @ApiProperty({ example: 'accra-homes', description: SLUG_DESCRIPTION })
  @IsSlug()
  slug!: string;
}

export class UpdateStorefrontRequestDto implements UpdateStorefrontRequest {
  @ApiProperty({
    example: 'accra-homes-ltd',
    description:
      `${SLUG_DESCRIPTION} The old slug is released and held for 90 days against every ` +
      'other organization; this one may take it back.',
  })
  @IsSlug()
  slug!: string;
}

export class SubmitStorefrontRevisionRequestDto implements SubmitStorefrontRevisionRequest {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @IsTrimmedText(1, 120)
  tagline?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsTrimmedText(1, 2000)
  about?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '#1f6f5c' })
  @IsOptional()
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'accentColour must be a colour as #rrggbb' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  accentColour?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  logoAssetId?: Uuid | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  bannerAssetId?: Uuid | null;
}

export class DecideStorefrontRevisionRequestDto implements DecideStorefrontRevisionRequest {
  @ApiProperty({ enum: Object.values(StorefrontReviewOutcome) })
  @IsIn(Object.values(StorefrontReviewOutcome))
  outcome!: StorefrontReviewOutcome;

  @ApiProperty({ minLength: 3, maxLength: 1000, description: 'Shown to the organization.' })
  @IsTrimmedText(3, 1000)
  reason!: string;
}

export class CreateStorefrontContentStandardRequestDto implements CreateStorefrontContentStandardRequest {
  @ApiProperty({ example: 'counsel-2027-01' })
  @IsString()
  @Matches(/^(?!placeholder)[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/, {
    message:
      'version must be 1 to 64 letters, digits, dots and hyphens, and must not begin with placeholder',
  })
  version!: string;

  @ApiProperty({ minLength: 20, maxLength: 8000 })
  @IsTrimmedText(20, 8000)
  text!: string;

  @ApiProperty({ type: [String], minItems: 1, maxItems: 200, example: ['guaranteed return'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((phrase: unknown) => (typeof phrase === 'string' ? phrase.trim() : phrase))
      : value,
  )
  @IsString({ each: true })
  @Length(2, 80, { each: true })
  screenedPhrases!: string[];
}

/* -------------------------------------------------------------------- views */

export class StorefrontAssetViewDto implements StorefrontAssetView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(StorefrontAssetKind) })
  kind!: StorefrontAssetKind;

  @ApiProperty({ enum: Object.values(ProfileImageStatus) })
  status!: ProfileImageStatus;

  @ApiProperty({ enum: Object.values(ImageContentType) })
  contentType!: ImageContentType;

  @ApiProperty()
  byteSize!: number;

  @ApiProperty()
  uploadedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true, description: 'Members and moderators only.' })
  url!: string | null;
}

export class StorefrontRevisionViewDto implements StorefrontRevisionView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  version!: number;

  @ApiProperty({ enum: Object.values(StorefrontRevisionStatus) })
  status!: StorefrontRevisionStatus;

  @ApiProperty({ type: String, nullable: true })
  tagline!: string | null;

  @ApiProperty({ type: String, nullable: true })
  about!: string | null;

  @ApiProperty({ type: String, nullable: true })
  accentColour!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  logoAssetId!: Uuid | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  bannerAssetId!: Uuid | null;

  @ApiProperty({ example: 'counsel-2027-01' })
  contentStandardVersion!: string;

  @ApiProperty()
  submittedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  decidedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  decisionReason!: string | null;
}

export class StorefrontRevisionPageDto implements CursorPage<StorefrontRevisionView> {
  @ApiProperty({ type: [StorefrontRevisionViewDto] })
  items!: StorefrontRevisionViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class StorefrontViewDto implements StorefrontView {
  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ example: 'accra-homes' })
  slug!: string;

  @ApiProperty({ description: 'Public at this instant.' })
  live!: boolean;

  @ApiProperty({
    enum: Object.values(StorefrontCondition),
    isArray: true,
    description: 'Every reason it is not public now. Empty exactly when live.',
  })
  unmetConditions!: StorefrontCondition[];

  @ApiProperty({ type: StorefrontRevisionViewDto, nullable: true })
  approvedRevision!: StorefrontRevisionViewDto | null;

  @ApiProperty({ type: StorefrontRevisionViewDto, nullable: true })
  pendingRevision!: StorefrontRevisionViewDto | null;

  @ApiProperty()
  createdAt!: IsoDateTime;
}

export class StorefrontLicenceDto implements StorefrontLicence {
  @ApiProperty({ example: 'REAC/GA/2026/0142' })
  number!: string;

  @ApiProperty({ example: 'Broker' })
  class!: string;

  @ApiProperty({ example: 'Real Estate Agency Council' })
  issuingAuthority!: string;

  @ApiProperty({ example: '2027-06-30', description: 'The last day it is valid.' })
  expiresOn!: IsoDate;
}

export class PublicStorefrontOrganizationDto {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ example: 'Accra Homes' })
  displayName!: string;

  @ApiProperty({ enum: Object.values(OrganizationType) })
  type!: OrganizationType;

  @ApiProperty({ example: 'GH' })
  countryCode!: string;
}

export class PublicStorefrontDto implements PublicStorefront {
  @ApiProperty({ example: 'accra-homes' })
  slug!: string;

  @ApiProperty({ type: PublicStorefrontOrganizationDto })
  organization!: PublicStorefrontOrganizationDto;

  @ApiProperty({ type: String, nullable: true })
  tagline!: string | null;

  @ApiProperty({ type: String, nullable: true })
  about!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '#1f6f5c' })
  accentColour!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Relative to /api/v1.' })
  logoUrl!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Relative to /api/v1.' })
  bannerUrl!: string | null;

  @ApiProperty({
    type: [TrustSignalDto],
    description:
      'Verifications in force now. The only statement the platform makes about the organization.',
  })
  trustSignals!: TrustSignalDto[];

  @ApiProperty({ description: 'The market licenses agency practice.' })
  licenceRequired!: boolean;

  @ApiProperty({ type: [StorefrontLicenceDto] })
  licences!: StorefrontLicenceDto[];

  @ApiProperty({ description: 'When the content shown was approved.' })
  updatedAt!: IsoDateTime;
}

export class StorefrontListingPageDto implements CursorPage<PublicListing> {
  @ApiProperty({ type: [PublicListingDto] })
  items!: PublicListingDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class StorefrontContentStandardViewDto implements StorefrontContentStandardView {
  @ApiProperty({ example: 'counsel-2027-01' })
  version!: string;

  @ApiProperty()
  text!: string;

  @ApiProperty({ type: [String] })
  screenedPhrases!: string[];

  @ApiProperty({ description: 'Placeholder wording never reviewed by counsel.' })
  isPlaceholder!: boolean;

  @ApiProperty()
  createdAt!: IsoDateTime;
}
