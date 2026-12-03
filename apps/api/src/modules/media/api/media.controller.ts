import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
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
  ApiTags,
} from '@nestjs/swagger';
import {
  ErrorCode,
  asIsoDateTime,
  type CursorPage,
  type MediaUploadIntent,
  type MediaView,
} from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  AddGalleryPhotoUseCase,
  AddMediaLinkUseCase,
  ListListingMediaUseCase,
  ReceiveMediaUploadUseCase,
  RemoveMediaUseCase,
  RequestMediaUploadUseCase,
  ServeMediaVariantUseCase,
} from '../application/media.use-cases';
import {
  AddGalleryPhotoRequestDto,
  AddMediaLinkRequestDto,
  MediaPageDto,
  MediaUploadIntentDto,
  MediaViewDto,
  RequestMediaUploadRequestDto,
} from './media.dto';
import { presentMedia } from './presenters';

/** What multer hands over for one file, without its type package. */
interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
  readonly mimetype: string;
}

/** The ceiling multer enforces while receiving; the configured maximum is checked within it. */
const UPLOAD_CEILING_BYTES = 100 * 1024 * 1024;

const NO_LISTING = [404, 'No such listing, or it is not your organization’s'] as const;
const NOT_EDITOR = [403, 'FORBIDDEN: a member, but not an administrator or agent'] as const;

/** A listing's media. PROP-025 to PROP-033. */
@ApiTags('Media')
@Controller()
export class MediaController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly requestUpload: RequestMediaUploadUseCase,
    private readonly receiveUpload: ReceiveMediaUploadUseCase,
    private readonly addLink: AddMediaLinkUseCase,
    private readonly addGalleryPhoto: AddGalleryPhotoUseCase,
    private readonly listMedia: ListListingMediaUseCase,
    private readonly removeMedia: RemoveMediaUseCase,
    private readonly serveVariant: ServeMediaVariantUseCase,
  ) {}

  @Post('listings/:listingId/media')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask to upload a photo',
    description:
      'Administrators and agents. Records what is coming and that you hold the right to publish ' +
      'it, and returns a single-use URL to send the file to before it lapses. The photo is ' +
      'unpublished until its content is validated and its malware scan passes.',
  })
  @ApiCreatedResponse({ type: MediaUploadIntentDto })
  @ApiErrors(
    NO_LISTING,
    NOT_EDITOR,
    [409, 'LISTING_STATE_INVALID: the listing is archived or completed'],
    [422, 'rightsConfirmed is not true, the size is over the maximum, or not a JPEG or PNG'],
  )
  async requestPhoto(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: RequestMediaUploadRequestDto,
  ): Promise<MediaUploadIntent> {
    const { media, token } = await this.requestUpload.execute(subject, listingId, body);
    return {
      media: presentMedia({ media, variants: [] }),
      upload: {
        url: `/api/v1/media-uploads/${token}`,
        method: 'POST',
        field: 'file',
        expiresAt: asIsoDateTime(media.uploadExpiresAt!),
        maxBytes: this.config.media.maxBytes,
      },
    };
  }

  @Post('media-uploads/:token')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: UPLOAD_CEILING_BYTES, files: 1, fields: 0 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary', description: 'JPEG or PNG.' } },
    },
  })
  @ApiOperation({
    summary: 'Send the photo for an upload intent',
    description:
      'Single use, with the session of a member who may add the listing’s media. Accepted by ' +
      'its content, not its name or declared type. Location and device metadata are removed ' +
      'before it is stored. It is quarantined until the malware scan passes. A refused file ' +
      'leaves the media rejected with the reason, and nothing published.',
  })
  @ApiCreatedResponse({ type: MediaViewDto })
  @ApiErrors(
    [404, 'No such upload intent, or not one you may use'],
    [409, 'This upload was already received'],
    [413, 'PAYLOAD_TOO_LARGE: over the maximum'],
    [
      422,
      'MEDIA_REJECTED with the reason: corrupted, unsupported_content, content_type_mismatch or ' +
        'upload_expired; or VALIDATION_FAILED when there is no file',
    ],
  )
  async receive(
    @CurrentUser() subject: UserSubject,
    @Param('token') token: string,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<MediaView> {
    if (!file) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: [{ field: 'file', rule: 'required', message: 'file is required' }],
      });
    }
    if (file.size > this.config.media.maxBytes) {
      throw new AppError(
        ErrorCode.PAYLOAD_TOO_LARGE,
        `The photo is over ${this.config.media.maxBytes} bytes.`,
      );
    }
    return presentMedia(
      await this.receiveUpload.execute(subject, token.slice(0, 100), {
        buffer: file.buffer,
        mimetype: file.mimetype,
      }),
    );
  }

  @Post('listings/:listingId/media-links')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a video or tour link',
    description:
      'Administrators and agents. HTTPS, at an allowlisted provider only. The right to publish it is confirmed and recorded.',
  })
  @ApiCreatedResponse({ type: MediaViewDto })
  @ApiErrors(
    NO_LISTING,
    NOT_EDITOR,
    [409, 'LISTING_STATE_INVALID: the listing is archived or completed'],
    [422, 'Not an HTTPS link to an allowlisted provider, or rightsConfirmed is not true'],
  )
  async link(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: AddMediaLinkRequestDto,
  ): Promise<MediaView> {
    return presentMedia(await this.addLink.execute(subject, listingId, body));
  }

  @Post('listings/:listingId/gallery-photos')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Use a photo from the property's gallery",
    description:
      "Administrators and agents. Copies an approved photo from the listing's own property gallery, or its unit's, " +
      'into the listing as an approved photo; it was checked and scanned when it entered the gallery. The copy is ' +
      'independent: removing the gallery photo later leaves it. At most 50 media items per listing.',
  })
  @ApiCreatedResponse({ type: MediaViewDto })
  @ApiErrors(
    NO_LISTING,
    NOT_EDITOR,
    [404, 'No approved photo by that id in this organization'],
    [
      409,
      'MEDIA_LIMIT_REACHED: the listing already holds 50 media items; or LISTING_STATE_INVALID',
    ],
    [422, "propertyImageId is not a photo of this listing's property or unit"],
  )
  async fromGallery(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: AddGalleryPhotoRequestDto,
  ): Promise<MediaView> {
    return presentMedia(await this.addGalleryPhoto.execute(subject, listingId, body));
  }

  @Get('listings/:listingId/media')
  @ApiSession()
  @ApiOperation({
    summary: 'A listing’s media',
    description: 'Every status, oldest first. Members of its organization, and support.',
  })
  @ApiOkResponse({ type: MediaPageDto })
  @ApiErrors(NO_LISTING, [422, 'listingId is not a UUID, or an invalid cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<MediaView>> {
    const page = await this.listMedia.execute(subject, listingId, query);
    return { items: page.items.map(presentMedia), pageInfo: { ...page.pageInfo } };
  }

  @Delete('media/:mediaId')
  @ApiSession()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a media item',
    description:
      'Kept as a record, never deleted. A published listing left with no approved media leaves publication.',
  })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiErrors([404, 'No such media, or it is not your organization’s'], NOT_EDITOR)
  async remove(
    @CurrentUser() subject: UserSubject,
    @Param('mediaId', uuidParam('mediaId')) mediaId: string,
  ): Promise<void> {
    await this.removeMedia.execute(subject, mediaId);
  }

  @Get('media/:mediaId/variants/:name')
  @Public()
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: 'A served photo',
    description:
      'Public. A variant of an approved photo, only while its listing is published, its ' +
      'organization active, and neither is taken down. Never the original upload.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors([404, 'No such photo, or not public now'], [422, 'mediaId is not a UUID'])
  async variant(
    @Param('mediaId', uuidParam('mediaId')) mediaId: string,
    @Param('name') name: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const { content, contentType } = await this.serveVariant.execute(mediaId, name);
    // Not cached anywhere: a takedown or a suspension hides it at once (TRU-029, INV-D4).
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', contentType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(content);
  }
}
