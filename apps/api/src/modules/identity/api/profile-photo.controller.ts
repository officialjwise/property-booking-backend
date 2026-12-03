import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiTags,
  type ApiBodyOptions,
} from '@nestjs/swagger';
import {
  ErrorCode,
  ImageContentType,
  ProfileImageStatus,
  type IsoDateTime,
  type ProfileImageView,
} from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentSubject,
  CurrentUser,
  OptionalSession,
  Public,
  type Subject,
  type UserSubject,
} from '@/modules/authorization/public';
import {
  GetMyProfilePhotoUseCase,
  PutProfilePhotoUseCase,
  RemoveProfilePhotoUseCase,
  ServeUserPhotoUseCase,
  presentUserPhoto,
} from '../application/account/profile-photo.use-cases';

/** Multer's hard ceiling; the configured maximum is checked with a clear answer. */
export const IMAGE_UPLOAD_CEILING_BYTES = 20 * 1024 * 1024;

export class ProfileImageViewDto implements ProfileImageView {
  @ApiProperty({ enum: Object.values(ProfileImageStatus) })
  status!: ProfileImageStatus;

  @ApiProperty({ enum: Object.values(ImageContentType) })
  contentType!: ImageContentType;

  @ApiProperty({ example: 48213 })
  byteSize!: number;

  @ApiProperty()
  uploadedAt!: IsoDateTime;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '/users/3f0c1a2e-0c55-4b8e-9d55-0f0b3a1c2d4e/photo',
    description: 'Relative to /api/v1. Null while quarantined.',
  })
  url!: string | null;
}

/** The multipart body every image upload takes. */
export const IMAGE_UPLOAD_BODY: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary', description: 'JPEG or PNG.' } },
  },
};

interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
}

/** A missing file is a validation failure, named like every other. */
export function requireFile(file: ReceivedFile | undefined): Buffer {
  if (!file) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
      details: [{ field: 'file', rule: 'required', message: 'file is required' }],
    });
  }
  return file.buffer;
}

/** Sends an image that only some callers may see: never cached by anything in between. */
export function sendImage(
  response: Response,
  image: { readonly content: Buffer; readonly contentType: string },
): StreamableFile {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Content-Type', image.contentType);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  return new StreamableFile(image.content);
}

const UPLOAD_ERRORS = [
  [413, 'PAYLOAD_TOO_LARGE: over the configured maximum'],
  [
    422,
    'MEDIA_REJECTED (unsupported_content, corrupted or infected), or VALIDATION_FAILED with no file',
  ],
] as const;

@ApiTags('Accounts')
@Controller()
export class ProfilePhotoController {
  constructor(
    private readonly putPhoto: PutProfilePhotoUseCase,
    private readonly getPhoto: GetMyProfilePhotoUseCase,
    private readonly removePhoto: RemoveProfilePhotoUseCase,
    private readonly servePhoto: ServeUserPhotoUseCase,
  ) {}

  @Put('me/photo')
  @ApiSession()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: IMAGE_UPLOAD_CEILING_BYTES, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(IMAGE_UPLOAD_BODY)
  @ApiOperation({
    summary: 'Set or replace my profile photo',
    description:
      'Multipart, one field `file`: a JPEG or PNG, checked by its content. Location and device metadata are ' +
      'stripped and the file is malware-scanned before anything is stored. An infected file is refused. A file ' +
      'no scanner could clear is kept `quarantined` and served to nobody. Replaces any previous photo.',
  })
  @ApiOkResponse({ type: ProfileImageViewDto })
  @ApiErrors(...UPLOAD_ERRORS)
  async put(
    @CurrentUser() subject: UserSubject,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<ProfileImageView> {
    return presentUserPhoto(await this.putPhoto.execute(subject, requireFile(file)));
  }

  @Get('me/photo')
  @ApiSession()
  @ApiOperation({ summary: 'My profile photo: its status and where it is served' })
  @ApiOkResponse({ type: ProfileImageViewDto })
  @ApiErrors([404, 'No photo set'])
  async mine(@CurrentUser() subject: UserSubject): Promise<ProfileImageView> {
    return presentUserPhoto(await this.getPhoto.execute(subject));
  }

  @Delete('me/photo')
  @ApiSession()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove my profile photo',
    description: 'The file is deleted. Removing none changes nothing.',
  })
  @ApiNoContentResponse()
  async remove(@CurrentUser() subject: UserSubject): Promise<void> {
    await this.removePhoto.execute(subject);
  }

  @Get('users/:userId/photo')
  @Public()
  @OptionalSession()
  @ApiSession()
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: "A person's profile photo",
    description:
      'Public for agents. Otherwise shown only to the person, to members of an organization they belong to, ' +
      'and to platform support staff: send your access token to be recognised. Anyone else gets `404`.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors(
    [401, 'An access token was sent but is not valid: refresh it, or send none'],
    [404, 'No approved photo, or not one you may see'],
    [422, 'userId is not a UUID'],
  )
  async serve(
    @CurrentSubject() subject: Subject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return sendImage(response, await this.servePhoto.execute(subject, userId));
  }
}
