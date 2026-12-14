import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  type PipeTransform,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import {
  ErrorCode,
  StorefrontAssetKind,
  type CursorPage,
  type PublicListing,
  type PublicStorefront,
  type StorefrontAssetView,
  type StorefrontContentStandardView,
  type StorefrontRevisionView,
  type StorefrontView,
} from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  IMAGE_UPLOAD_BODY,
  IMAGE_UPLOAD_CEILING_BYTES,
  requireFile,
  sendImage,
} from '@/modules/identity/public';
import {
  AddStorefrontContentStandardUseCase,
  GetStorefrontContentStandardUseCase,
} from '../application/content-standards';
import {
  GetPublicStorefrontUseCase,
  ListStorefrontListingsUseCase,
  ServePublicStorefrontAssetUseCase,
} from '../application/public-storefront.use-cases';
import {
  ServeStorefrontAssetUseCase,
  UploadStorefrontAssetUseCase,
} from '../application/storefront-assets.use-cases';
import {
  DecideStorefrontRevisionUseCase,
  ListStorefrontReviewsUseCase,
  SubmitStorefrontRevisionUseCase,
} from '../application/storefront-revisions.use-cases';
import {
  ChangeStorefrontSlugUseCase,
  CreateStorefrontUseCase,
  GetStorefrontUseCase,
} from '../application/storefront.use-cases';
import {
  presentAsset,
  presentContentStandard,
  presentPublicStorefront,
  presentRevision,
  presentStorefront,
} from './presenters';
import {
  CreateStorefrontContentStandardRequestDto,
  CreateStorefrontRequestDto,
  DecideStorefrontRevisionRequestDto,
  PublicStorefrontDto,
  StorefrontAssetViewDto,
  StorefrontContentStandardViewDto,
  StorefrontListingPageDto,
  StorefrontRevisionPageDto,
  StorefrontRevisionViewDto,
  StorefrontViewDto,
  SubmitStorefrontRevisionRequestDto,
  UpdateStorefrontRequestDto,
} from './storefronts.dto';

interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
}

/** A slug in a path: anything that could never be one is a validation failure, not a lookup. */
class SlugParamPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[a-z0-9-]{1,80}$/.test(value)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: [{ field: 'slug', rule: 'slug', message: 'slug is not a storefront slug' }],
      });
    }
    return value;
  }
}

const UPLOAD = FileInterceptor('file', {
  limits: { fileSize: IMAGE_UPLOAD_CEILING_BYTES, files: 1, fields: 0 },
});

const EDIT_ERRORS = [
  [403, 'A member who is not an administrator, or while impersonating'],
  [404, 'No such organization or storefront, or not one you belong to'],
  [409, 'ORGANIZATION_STATE_INVALID: the organization is closed'],
] as const;

/** An organization's storefront, as its organization manages it. ADS-001 to ADS-006. */
@ApiTags('Storefronts')
@ApiSession()
@Controller('organizations/:organizationId/storefront')
export class StorefrontsController {
  constructor(
    private readonly create: CreateStorefrontUseCase,
    private readonly changeSlug: ChangeStorefrontSlugUseCase,
    private readonly getStorefront: GetStorefrontUseCase,
    private readonly submit: SubmitStorefrontRevisionUseCase,
    private readonly upload: UploadStorefrontAssetUseCase,
    private readonly serveAsset: ServeStorefrontAssetUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create the organization’s storefront',
    description:
      'Administrators only. Claims the slug. The storefront is public only once a moderator approves its ' +
      'content, and only while the organization is active and its legal verification is in date.',
  })
  @ApiCreatedResponse({ type: StorefrontViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [409, 'CONFLICT: the organization already has a storefront'],
    [409, 'STOREFRONT_SLUG_UNAVAILABLE: held by another organization, or released by one lately'],
    [422, 'VALIDATION_FAILED: a malformed or reserved slug'],
  )
  async createStorefront(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateStorefrontRequestDto,
  ): Promise<StorefrontView> {
    return presentStorefront(await this.create.execute(subject, organizationId, body.slug));
  }

  @Get()
  @ApiOperation({
    summary: 'The organization’s storefront',
    description:
      'Members, and moderators, support and administrators. Whether it is public now, and if not, every ' +
      'reason.',
  })
  @ApiOkResponse({ type: StorefrontViewDto })
  @ApiErrors([404, 'No storefront, or not one you may see'], [422, 'organizationId is not a UUID'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<StorefrontView> {
    return presentStorefront(await this.getStorefront.execute(subject, organizationId));
  }

  @Patch()
  @ApiOperation({
    summary: 'Change the storefront’s slug',
    description:
      'Administrators only. The old slug is released: no other organization can take it for 90 days.',
  })
  @ApiOkResponse({ type: StorefrontViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [409, 'STOREFRONT_SLUG_UNAVAILABLE: held by another organization, or released by one lately'],
    [422, 'VALIDATION_FAILED: a malformed or reserved slug'],
  )
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: UpdateStorefrontRequestDto,
  ): Promise<StorefrontView> {
    return presentStorefront(await this.changeSlug.execute(subject, organizationId, body.slug));
  }

  @Post('revisions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Submit the storefront’s content for review',
    description:
      'Administrators only. The whole content of the next revision: an omitted field is empty in it. ' +
      'Screened for wording implying the platform’s endorsement or an affiliation, and for the claims the ' +
      'content standard in force names; then it waits for a moderator, superseding any revision already ' +
      'waiting. The public page does not change until a moderator approves it.',
  })
  @ApiCreatedResponse({ type: StorefrontRevisionViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [422, 'STOREFRONT_CLAIM_REFUSED: every finding is in details, with its field, rule and phrase'],
    [422, 'STOREFRONT_ASSET_INVALID: not a scanned asset of that kind on this storefront'],
    [422, 'VALIDATION_FAILED'],
    [503, 'SERVICE_UNAVAILABLE: no reviewed content standard is configured'],
  )
  async submitRevision(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: SubmitStorefrontRevisionRequestDto,
  ): Promise<StorefrontRevisionView> {
    return presentRevision(
      await this.submit.execute(subject, organizationId, {
        tagline: body.tagline ?? null,
        about: body.about ?? null,
        accentColour: body.accentColour ?? null,
        logoAssetId: body.logoAssetId ?? null,
        bannerAssetId: body.bannerAssetId ?? null,
      }),
    );
  }

  @Post('logos')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(UPLOAD)
  @ApiConsumes('multipart/form-data')
  @ApiBody(IMAGE_UPLOAD_BODY)
  @ApiOperation({
    summary: 'Upload a storefront logo',
    description:
      'Administrators only. Multipart, one field `file`: a JPEG or PNG, checked by its content, stripped of ' +
      'metadata and malware-scanned before it is stored. Name it in a revision to use it.',
  })
  @ApiCreatedResponse({ type: StorefrontAssetViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [413, 'PAYLOAD_TOO_LARGE: over the configured maximum'],
    [422, 'MEDIA_REJECTED (unsupported_content, corrupted or infected), or VALIDATION_FAILED'],
  )
  async uploadLogo(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<StorefrontAssetView> {
    return presentAsset(
      await this.upload.execute(
        subject,
        organizationId,
        StorefrontAssetKind.Logo,
        requireFile(file),
      ),
    );
  }

  @Post('banners')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(UPLOAD)
  @ApiConsumes('multipart/form-data')
  @ApiBody(IMAGE_UPLOAD_BODY)
  @ApiOperation({
    summary: 'Upload a storefront banner',
    description:
      'Administrators only. As a logo: JPEG or PNG, checked, stripped and scanned. Name it in a revision ' +
      'to use it.',
  })
  @ApiCreatedResponse({ type: StorefrontAssetViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [413, 'PAYLOAD_TOO_LARGE: over the configured maximum'],
    [422, 'MEDIA_REJECTED (unsupported_content, corrupted or infected), or VALIDATION_FAILED'],
  )
  async uploadBanner(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<StorefrontAssetView> {
    return presentAsset(
      await this.upload.execute(
        subject,
        organizationId,
        StorefrontAssetKind.Banner,
        requireFile(file),
      ),
    );
  }

  @Get('assets/:assetId')
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: 'A storefront asset, as its organization and moderators see it',
    description: 'Members, and moderators, support and administrators, before it is ever public.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors(
    [404, 'No such scanned asset, or not one you may see'],
    [422, 'organizationId or assetId is not a UUID'],
  )
  async asset(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('assetId', uuidParam('assetId')) assetId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return sendImage(response, await this.serveAsset.execute(subject, organizationId, assetId));
  }
}

/** Storefronts as the public sees them. ADS-001 to ADS-004. */
@ApiTags('Storefronts')
@Controller('storefronts/:slug')
export class PublicStorefrontsController {
  constructor(
    private readonly getPublic: GetPublicStorefrontUseCase,
    private readonly listings: ListStorefrontListingsUseCase,
    private readonly serveAsset: ServePublicStorefrontAssetUseCase,
  ) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A storefront',
    description:
      'Public, only while the organization is active and its legal verification is in date, its content ' +
      'approved, its profile not taken down, and, where the market licenses agents, with a valid licence ' +
      'to show. Otherwise 404, from the moment any of those lapses.',
  })
  @ApiOkResponse({ type: PublicStorefrontDto })
  @ApiErrors([404, 'No such storefront, or not public now'], [422, 'slug is not a slug'])
  async get(@Param('slug', new SlugParamPipe()) slug: string): Promise<PublicStorefront> {
    return presentPublicStorefront(await this.getPublic.execute(slug));
  }

  @Get('listings')
  @Public()
  @ApiOperation({
    summary: 'A storefront’s listings',
    description:
      'Public, while the storefront is. The organization’s published listings, newest first, exactly as ' +
      '`GET /published-listings/{listingId}` shows each. A page may hold fewer items than its limit: follow ' +
      '`nextCursor` until it is null.',
  })
  @ApiOkResponse({ type: StorefrontListingPageDto })
  @ApiErrors(
    [404, 'No such storefront, or not public now'],
    [422, 'slug is not a slug, or a malformed cursor or limit'],
  )
  async listListings(
    @Param('slug', new SlugParamPipe()) slug: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PublicListing>> {
    return this.listings.execute(slug, query);
  }

  @Get('assets/:assetId')
  @Public()
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: 'A storefront’s logo or banner',
    description:
      'Public, only while the storefront is, and only an image its approved content shows.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors(
    [404, 'No such image on a public storefront'],
    [422, 'slug is not a slug, or assetId is not a UUID'],
  )
  async asset(
    @Param('slug', new SlugParamPipe()) slug: string,
    @Param('assetId', uuidParam('assetId')) assetId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return sendImage(response, await this.serveAsset.execute(slug, assetId));
  }
}

/** Moderators reviewing storefront content before it is public. ADS-003. */
@ApiTags('Storefronts')
@ApiSession()
@Controller()
export class StorefrontReviewsController {
  constructor(
    private readonly queue: ListStorefrontReviewsUseCase,
    private readonly decide: DecideStorefrontRevisionUseCase,
  ) {}

  @Get('storefront-reviews')
  @ApiOperation({
    summary: 'Storefront content waiting for review',
    description: 'Moderators only. Oldest first.',
  })
  @ApiOkResponse({ type: StorefrontRevisionPageDto })
  @ApiErrors([403, 'Not a moderator'], [422, 'A malformed cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<StorefrontRevisionView>> {
    const page = await this.queue.execute(subject, query);
    return { items: page.items.map(presentRevision), pageInfo: page.pageInfo };
  }

  @Post('storefront-revisions/:revisionId/decisions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Approve or reject storefront content',
    description:
      'Moderators only, in person, and never on content they submitted. Approving it makes it the content ' +
      'the public sees.',
  })
  @ApiCreatedResponse({ type: StorefrontRevisionViewDto })
  @ApiErrors(
    [403, 'Not a moderator, impersonating, or the person who submitted it'],
    [404, 'No such revision'],
    [409, 'STOREFRONT_REVISION_STATE_INVALID: already decided or superseded'],
    [422, 'revisionId is not a UUID, or VALIDATION_FAILED'],
  )
  async decideRevision(
    @CurrentUser() subject: UserSubject,
    @Param('revisionId', uuidParam('revisionId')) revisionId: string,
    @Body() body: DecideStorefrontRevisionRequestDto,
  ): Promise<StorefrontRevisionView> {
    return presentRevision(await this.decide.execute(subject, revisionId, body));
  }
}

/** The storefront content standard (ADS-006, `[GATE-LEGAL]`). */
@ApiTags('Storefronts')
@Controller()
export class StorefrontContentStandardController {
  constructor(
    private readonly getStandard: GetStorefrontContentStandardUseCase,
    private readonly addStandard: AddStorefrontContentStandardUseCase,
  ) {}

  @Get('storefront-content-standard')
  @Public()
  @ApiOperation({
    summary: 'The storefront content standard in force',
    description:
      'Public. The rules on claims about price, yield, guaranteed return and legal status that storefront ' +
      'content is screened and reviewed against. Show it to anyone writing a storefront.',
  })
  @ApiOkResponse({ type: StorefrontContentStandardViewDto })
  @ApiErrors([503, 'SERVICE_UNAVAILABLE: no reviewed content standard is configured'])
  async current(): Promise<StorefrontContentStandardView> {
    return presentContentStandard(await this.getStandard.execute());
  }

  @Post('admin/storefront-content-standards')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a storefront content standard',
    description:
      'A platform administrator records counsel’s wording as a new version. Versions are never edited; the ' +
      'deployment chooses the version in force with STOREFRONT_CONTENT_STANDARD_VERSION.',
  })
  @ApiCreatedResponse({ type: StorefrontContentStandardViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: not a platform administrator, or while impersonating'],
    [409, 'CONFLICT: that version exists'],
    [422, 'VALIDATION_FAILED'],
  )
  async add(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateStorefrontContentStandardRequestDto,
  ): Promise<StorefrontContentStandardView> {
    return presentContentStandard(await this.addStandard.execute(subject, body));
  }
}
