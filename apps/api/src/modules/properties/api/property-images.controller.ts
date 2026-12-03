import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ImageContentType,
  PropertyImageStatus,
  type CursorPage,
  type IsoDateTime,
  type PropertyImageView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { IMAGE_UPLOAD_CEILING_BYTES, requireFile, sendImage } from '@/modules/identity/public';
import {
  AddPropertyImageUseCase,
  GetPropertyImageUseCase,
  ListPropertyImagesUseCase,
  RemovePropertyImageUseCase,
  ServePropertyImageUseCase,
  presentPropertyImage,
  type GalleryTarget,
} from '../application/property-image.use-cases';

export class PropertyImageViewDto implements PropertyImageView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  propertyId!: Uuid;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  unitId!: Uuid | null;

  @ApiProperty({ enum: Object.values(PropertyImageStatus) })
  status!: PropertyImageStatus;

  @ApiProperty({ enum: Object.values(ImageContentType) })
  contentType!: ImageContentType;

  @ApiProperty({ example: 182044 })
  byteSize!: number;

  @ApiProperty({ type: String, nullable: true })
  caption!: string | null;

  @ApiProperty()
  uploadedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  removedAt!: IsoDateTime | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Relative to /api/v1. Null unless approved.',
  })
  url!: string | null;
}

export class PropertyImagePageDto implements CursorPage<PropertyImageView> {
  @ApiProperty({ type: [PropertyImageViewDto] })
  items!: PropertyImageViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/** The text part of the multipart upload. */
export class PropertyImageUploadDto {
  @ApiPropertyOptional({ maxLength: 300, example: 'Kitchen, facing the garden' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 300)
  caption?: string;
}

interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
}

const UPLOAD = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: {
      file: { type: 'string', format: 'binary', description: 'JPEG or PNG.' },
      caption: { type: 'string', maxLength: 300 },
    },
  },
};
const UPLOAD_DESCRIPTION =
  'Multipart: `file` (a JPEG or PNG, checked by its content) and an optional `caption`. Location and device ' +
  'metadata are stripped and the file is malware-scanned before it is stored: an infected file is refused, and ' +
  'one no scanner could clear is kept `quarantined` and served to nobody. At most 50 live photos per gallery.';
const UPLOAD_ERRORS = [
  [403, 'A member who may not change it'],
  [404, 'No such property or unit, or not one you belong to'],
  [409, 'MEDIA_LIMIT_REACHED: the gallery already holds 50 photos; or CONFLICT: archived'],
  [413, 'PAYLOAD_TOO_LARGE: over the maximum'],
  [422, 'MEDIA_REJECTED (unsupported_content, corrupted or infected), or VALIDATION_FAILED'],
] as const;

/** Private photo galleries of properties and units. Members and support staff only. */
@ApiTags('Properties')
@ApiSession()
@Controller()
export class PropertyImagesController {
  constructor(
    private readonly addImage: AddPropertyImageUseCase,
    private readonly listImages: ListPropertyImagesUseCase,
    private readonly getImage: GetPropertyImageUseCase,
    private readonly serveImage: ServePropertyImageUseCase,
    private readonly removeImage: RemovePropertyImageUseCase,
  ) {}

  private add(
    subject: UserSubject,
    target: GalleryTarget,
    file: ReceivedFile | undefined,
    body: PropertyImageUploadDto,
  ) {
    return this.addImage.execute(subject, target, requireFile(file), body.caption ?? null);
  }

  @Post('properties/:propertyId/images')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: IMAGE_UPLOAD_CEILING_BYTES, files: 1, fields: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(UPLOAD)
  @ApiOperation({ summary: "Add a photo to a property's gallery", description: UPLOAD_DESCRIPTION })
  @ApiCreatedResponse({ type: PropertyImageViewDto })
  @ApiErrors(...UPLOAD_ERRORS)
  async addToProperty(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
    @UploadedFile() file: ReceivedFile | undefined,
    @Body() body: PropertyImageUploadDto,
  ): Promise<PropertyImageView> {
    return presentPropertyImage(
      await this.add(subject, { kind: 'property', propertyId }, file, body),
    );
  }

  @Post('units/:unitId/images')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: IMAGE_UPLOAD_CEILING_BYTES, files: 1, fields: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(UPLOAD)
  @ApiOperation({ summary: "Add a photo to a unit's gallery", description: UPLOAD_DESCRIPTION })
  @ApiCreatedResponse({ type: PropertyImageViewDto })
  @ApiErrors(...UPLOAD_ERRORS)
  async addToUnit(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @UploadedFile() file: ReceivedFile | undefined,
    @Body() body: PropertyImageUploadDto,
  ): Promise<PropertyImageView> {
    return presentPropertyImage(await this.add(subject, { kind: 'unit', unitId }, file, body));
  }

  @Get('properties/:propertyId/images')
  @ApiOperation({
    summary: "A property's gallery",
    description: 'Live photos of the property as a whole, newest first.',
  })
  @ApiOkResponse({ type: PropertyImagePageDto })
  @ApiErrors(
    [404, 'No such property, or not one you may see'],
    [422, 'A malformed id, cursor or limit'],
  )
  async propertyGallery(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PropertyImageView>> {
    return this.listImages.execute(subject, { kind: 'property', propertyId }, query);
  }

  @Get('units/:unitId/images')
  @ApiOperation({
    summary: "A unit's gallery",
    description: 'Live photos of the unit, newest first.',
  })
  @ApiOkResponse({ type: PropertyImagePageDto })
  @ApiErrors(
    [404, 'No such unit, or not one you may see'],
    [422, 'A malformed id, cursor or limit'],
  )
  async unitGallery(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PropertyImageView>> {
    return this.listImages.execute(subject, { kind: 'unit', unitId }, query);
  }

  @Get('property-images/:imageId')
  @ApiOperation({ summary: 'A gallery photo' })
  @ApiOkResponse({ type: PropertyImageViewDto })
  @ApiErrors([404, 'No such photo, or not one you may see'], [422, 'imageId is not a UUID'])
  async one(
    @CurrentUser() subject: UserSubject,
    @Param('imageId', uuidParam('imageId')) imageId: string,
  ): Promise<PropertyImageView> {
    return presentPropertyImage(await this.getImage.execute(subject, imageId));
  }

  @Get('property-images/:imageId/content')
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: 'The gallery photo itself',
    description: 'Only once approved. Members and support staff only.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors([404, 'No approved photo, or not one you may see'], [422, 'imageId is not a UUID'])
  async content(
    @CurrentUser() subject: UserSubject,
    @Param('imageId', uuidParam('imageId')) imageId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return sendImage(response, await this.serveImage.execute(subject, imageId));
  }

  @Delete('property-images/:imageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a gallery photo',
    description:
      'Its file is deleted; a listing that copied it keeps its own copy. Removing it again changes nothing.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, 'A member who may not change it'],
    [404, 'No such photo, or not one you belong to'],
  )
  async remove(
    @CurrentUser() subject: UserSubject,
    @Param('imageId', uuidParam('imageId')) imageId: string,
  ): Promise<void> {
    await this.removeImage.execute(subject, imageId);
  }
}
