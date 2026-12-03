import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ImageContentType,
  MediaKind,
  MediaRejection,
  MediaStatus,
  type AddMediaLinkRequest,
  type CursorPage,
  type IsoDateTime,
  type MediaUploadIntent,
  type MediaUploadTarget,
  type MediaView,
  type RequestMediaUploadRequest,
  type Uuid,
  type AddGalleryPhotoRequest,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import {
  Equals,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const IsTrimmedText = (min: number, max: number) =>
  applyDecorators(Transform(trim), IsString(), Length(min, max));

export class RequestMediaUploadRequestDto implements RequestMediaUploadRequest {
  @ApiProperty({ enum: Object.values(ImageContentType) })
  @IsIn(Object.values(ImageContentType))
  contentType!: ImageContentType;

  @ApiProperty({ example: 2_400_000, description: 'Bytes, at most the configured maximum.' })
  @IsInt()
  @Min(1)
  @Max(100 * 1024 * 1024)
  byteSize!: number;

  @ApiProperty({
    example: true,
    description: 'You hold the right to publish this photo. Must be true; it is recorded.',
  })
  @Equals(true, {
    message: 'rightsConfirmed must be true: confirm you hold the right to publish it',
  })
  rightsConfirmed!: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @IsOptional()
  @IsTrimmedText(1, 300)
  caption?: string | null;
}

export class AddMediaLinkRequestDto implements AddMediaLinkRequest {
  @ApiProperty({ enum: [MediaKind.VideoLink, MediaKind.TourLink] })
  @IsIn([MediaKind.VideoLink, MediaKind.TourLink])
  kind!: typeof MediaKind.VideoLink | typeof MediaKind.TourLink;

  @ApiProperty({
    example: 'https://www.youtube.com/watch?v=abc123',
    description: 'HTTPS, at an allowlisted provider.',
  })
  @IsString()
  @MaxLength(2048)
  url!: string;

  @ApiProperty({ example: true, description: 'Must be true; it is recorded.' })
  @Equals(true, {
    message: 'rightsConfirmed must be true: confirm you hold the right to publish it',
  })
  rightsConfirmed!: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @IsOptional()
  @IsTrimmedText(1, 300)
  caption?: string | null;
}

export class MediaViewDto implements MediaView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({ enum: Object.values(MediaKind) })
  kind!: MediaKind;

  @ApiProperty({ enum: Object.values(MediaStatus) })
  status!: MediaStatus;

  @ApiProperty({ enum: Object.values(ImageContentType), nullable: true })
  contentType!: ImageContentType | null;

  @ApiProperty({ type: Number, nullable: true })
  byteSize!: number | null;

  @ApiProperty({ type: String, nullable: true })
  caption!: string | null;

  @ApiProperty({ type: String, nullable: true })
  linkUrl!: string | null;

  @ApiProperty({ type: String, nullable: true })
  linkProvider!: string | null;

  @ApiProperty({ enum: Object.values(MediaRejection), nullable: true })
  rejection!: MediaRejection | null;

  @ApiProperty()
  rightsConfirmedAt!: IsoDateTime;

  @ApiProperty()
  createdAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  approvedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  removedAt!: IsoDateTime | null;

  @ApiProperty({ type: [String], example: ['display'] })
  variants!: string[];
}

export class MediaUploadTargetDto implements MediaUploadTarget {
  @ApiProperty({ example: '/api/v1/media-uploads/Zm9vYmFy', description: 'Single use.' })
  url!: string;

  @ApiProperty({ enum: ['POST'] })
  method!: 'POST';

  @ApiProperty({ enum: ['file'] })
  field!: 'file';

  @ApiProperty()
  expiresAt!: IsoDateTime;

  @ApiProperty()
  maxBytes!: number;
}

export class MediaUploadIntentDto implements MediaUploadIntent {
  @ApiProperty({ type: MediaViewDto })
  media!: MediaViewDto;

  @ApiProperty({ type: MediaUploadTargetDto })
  upload!: MediaUploadTargetDto;
}

export class MediaPageDto implements CursorPage<MediaView> {
  @ApiProperty({ type: [MediaViewDto] })
  items!: MediaViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class AddGalleryPhotoRequestDto implements AddGalleryPhotoRequest {
  @ApiProperty({
    format: 'uuid',
    description: "An approved photo from the listing's own property or unit gallery.",
  })
  @IsUUID()
  propertyImageId!: Uuid;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @IsOptional()
  @IsTrimmedText(1, 300)
  caption?: string | null;
}
