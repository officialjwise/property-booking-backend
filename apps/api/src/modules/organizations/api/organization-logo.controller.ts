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
  ApiTags,
} from '@nestjs/swagger';
import type { ProfileImageView } from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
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
  IMAGE_UPLOAD_BODY,
  IMAGE_UPLOAD_CEILING_BYTES,
  ProfileImageViewDto,
  requireFile,
  sendImage,
} from '@/modules/identity/public';
import {
  PutOrganizationLogoUseCase,
  RemoveOrganizationLogoUseCase,
  ServeOrganizationLogoUseCase,
  presentLogo,
} from '../application/logos/organization-logo.use-cases';

interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
}

/** An organization's logo. */
@ApiTags('Organizations')
@Controller('organizations/:organizationId/logo')
export class OrganizationLogoController {
  constructor(
    private readonly putLogo: PutOrganizationLogoUseCase,
    private readonly removeLogo: RemoveOrganizationLogoUseCase,
    private readonly serveLogo: ServeOrganizationLogoUseCase,
  ) {}

  @Put()
  @ApiSession()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: IMAGE_UPLOAD_CEILING_BYTES, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(IMAGE_UPLOAD_BODY)
  @ApiOperation({
    summary: "Set or replace the organization's logo",
    description:
      'Administrators only. Multipart, one field `file`: a JPEG or PNG, checked by its content, stripped of ' +
      'metadata and malware-scanned before anything is stored. An infected file is refused; a file no scanner ' +
      'could clear is kept `quarantined` and served to nobody.',
  })
  @ApiOkResponse({ type: ProfileImageViewDto })
  @ApiErrors(
    [403, 'A member who is not an administrator'],
    [404, 'No such organization, or not one you belong to'],
    [409, 'ORGANIZATION_STATE_INVALID: the organization is closed'],
    [413, 'PAYLOAD_TOO_LARGE: over the configured maximum'],
    [422, 'MEDIA_REJECTED (unsupported_content, corrupted or infected), or VALIDATION_FAILED'],
  )
  async put(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<ProfileImageView> {
    return presentLogo(await this.putLogo.execute(subject, organizationId, requireFile(file)));
  }

  @Delete()
  @ApiSession()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Remove the organization's logo", description: 'Administrators only.' })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, 'A member who is not an administrator'],
    [404, 'No such organization, or not one you belong to'],
  )
  async remove(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<void> {
    await this.removeLogo.execute(subject, organizationId);
  }

  @Get()
  @Public()
  @OptionalSession()
  @ApiSession()
  @ApiProduces('image/jpeg', 'image/png')
  @ApiOperation({
    summary: "The organization's logo",
    description:
      'Public while the organization is active. Otherwise only its members and platform staff see it: send your ' +
      'access token to be recognised. Anyone else gets `404`.',
  })
  @ApiOkResponse({ description: 'The image.' })
  @ApiErrors(
    [401, 'An access token was sent but is not valid'],
    [404, 'No approved logo, or not one you may see'],
    [422, 'organizationId is not a UUID'],
  )
  async serve(
    @CurrentSubject() subject: Subject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return sendImage(response, await this.serveLogo.execute(subject, organizationId));
  }
}
