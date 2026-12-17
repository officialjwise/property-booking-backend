import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PlatformRole,
  type CursorPage,
  type OrganizationListItem,
  type OrganizationNoticeView,
  type OrganizationStatusChangeResponse,
  type OrganizationView,
  type PublicOrganizationProfile,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, Roles, type UserSubject } from '@/modules/authorization/public';
import { ListOrganizationNoticesUseCase } from '../application/notices/organization-notices';
import { CreateOrganizationUseCase } from '../application/organizations/create-organization.use-case';
import {
  CloseOrganizationUseCase,
  ReinstateOrganizationUseCase,
  SuspendOrganizationUseCase,
} from '../application/organizations/organization-status-changer';
import { GetPublicOrganizationProfileUseCase } from '../application/organizations/public-profile.use-case';
import { OrganizationDirectory } from '../application/organizations/organization-directory';
import {
  GetOrganizationUseCase,
  ListMyOrganizationsUseCase,
} from '../application/organizations/read-organizations.use-cases';
import {
  CreateOrganizationRequestDto,
  OrganizationListPageDto,
  OrganizationNoticePageDto,
  OrganizationPageDto,
  OrganizationStatusChangeRequestDto,
  OrganizationStatusChangeResponseDto,
  OrganizationViewDto,
  OrganizationsQueryDto,
  PublicOrganizationProfileDto,
} from './dto/organization.dto';
import {
  presentListItem,
  presentNotice,
  presentOrganization,
  presentPublicProfile,
  presentStatusChange,
} from './presenters';

const CONCEALED = [404, 'No such organization, or you are not a member of it'] as const;

@ApiTags('Organizations')
@ApiSession()
@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly createOrganization: CreateOrganizationUseCase,
    private readonly getOrganization: GetOrganizationUseCase,
    private readonly listMyOrganizations: ListMyOrganizationsUseCase,
    private readonly listNotices: ListOrganizationNoticesUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create an organization',
    description:
      'Starts as `draft`, with you as its first administrator. It becomes `active` when a verification ' +
      'officer approves an `organization_legal` verification of it; only an active organization can act ' +
      'for anyone. An organization is a boundary of data and employment, never by itself authority over a ' +
      'property: that takes ownership or a mandate.',
  })
  @ApiCreatedResponse({ type: OrganizationViewDto })
  @ApiErrors([
    422,
    'VALIDATION_FAILED, including ownerKind given for a non-owner or missing for an owner',
  ])
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateOrganizationRequestDto,
  ): Promise<OrganizationView> {
    return presentOrganization(await this.createOrganization.execute(subject, body));
  }

  @Get()
  @ApiOperation({
    summary: 'Organizations you belong to',
    description: 'Newest first, with your role in each. Cursor paginated.',
  })
  @ApiOkResponse({ type: OrganizationPageDto })
  @ApiErrors([422, 'Invalid cursor or limit'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<OrganizationView>> {
    const page = await this.listMyOrganizations.execute(subject, query);
    return { items: page.items.map(presentOrganization), pageInfo: { ...page.pageInfo } };
  }

  @Get(':organizationId')
  @ApiOperation({
    summary: 'An organization',
    description:
      'Its members can read it, and so can platform staff who support, verify or police organizations. To ' +
      'anyone else it does not exist.',
  })
  @ApiOkResponse({ type: OrganizationViewDto })
  @ApiErrors(CONCEALED, [422, 'organizationId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<OrganizationView> {
    return presentOrganization(await this.getOrganization.execute(subject, organizationId));
  }

  @Get(':organizationId/notices')
  @ApiOperation({
    summary: 'What the organization has been told',
    description:
      'Every change to its standing or authority, with the reason: a suspension, a revoked or expired ' +
      'mandate, an expired verification. Members only. Newest first, cursor paginated.',
  })
  @ApiOkResponse({ type: OrganizationNoticePageDto })
  @ApiErrors(CONCEALED, [422, 'organizationId is not a UUID, or an invalid cursor or limit'])
  async notices(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<OrganizationNoticeView>> {
    const page = await this.listNotices.execute(subject, organizationId, query);
    return { items: page.items.map(presentNotice), pageInfo: { ...page.pageInfo } };
  }
}

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/** Platform staff acting on an organization as a whole. ORG-003, ORG-005. */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/organizations')
export class AdminOrganizationsController {
  constructor(
    private readonly directory: OrganizationDirectory,
    private readonly suspendOrganization: SuspendOrganizationUseCase,
    private readonly reinstateOrganization: ReinstateOrganizationUseCase,
    private readonly closeOrganization: CloseOrganizationUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent, PlatformRole.VerificationOfficer)
  @ApiOperation({
    summary: 'Find organizations',
    description:
      'Every organization, newest first, by part of a name, status, type or member. Cursor paginated. ' +
      'Platform administrators, support agents and verification officers.',
  })
  @ApiOkResponse({ type: OrganizationListPageDto })
  @ApiErrors(STAFF_REFUSALS, [
    422,
    'A query under two characters, or an unknown status, type or member id',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: OrganizationsQueryDto,
  ): Promise<CursorPage<OrganizationListItem>> {
    const page = await this.directory.list(subject, query);
    return { items: page.items.map(presentListItem), pageInfo: { ...page.pageInfo } };
  }

  @Post(':organizationId/suspensions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Suspend an organization',
    description:
      'It can no longer act: nothing new is published or paid out, and from phase 3 its listings leave public ' +
      'view. What it already owes and is owed stays intact and visible to both parties. Its members are told, ' +
      'with the reason.',
  })
  @ApiCreatedResponse({ type: OrganizationStatusChangeResponseDto })
  @ApiErrors(
    STAFF_REFUSALS,
    [404, 'No such organization'],
    [409, 'ORGANIZATION_STATE_INVALID: it is not active'],
    [422, 'organizationId is not a UUID, or the reason is missing'],
  )
  async suspend(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: OrganizationStatusChangeRequestDto,
  ): Promise<OrganizationStatusChangeResponse> {
    return presentStatusChange(
      await this.suspendOrganization.execute(subject, organizationId, body.reason),
    );
  }

  @Post(':organizationId/reinstatements')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Reinstate a suspended organization',
    description: 'It is active again. Its members are told.',
  })
  @ApiCreatedResponse({ type: OrganizationStatusChangeResponseDto })
  @ApiErrors(
    STAFF_REFUSALS,
    [404, 'No such organization'],
    [409, 'ORGANIZATION_STATE_INVALID: it is not suspended'],
    [422, 'organizationId is not a UUID, or the reason is missing'],
  )
  async reinstate(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: OrganizationStatusChangeRequestDto,
  ): Promise<OrganizationStatusChangeResponse> {
    return presentStatusChange(
      await this.reinstateOrganization.execute(subject, organizationId, body.reason),
    );
  }

  @Post(':organizationId/closures')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Close an organization',
    description:
      'Final. Administrators only. Nothing is deleted: members keep read access to its record, and its ' +
      'membership and history stay attributable.',
  })
  @ApiCreatedResponse({ type: OrganizationStatusChangeResponseDto })
  @ApiErrors(
    STAFF_REFUSALS,
    [404, 'No such organization'],
    [409, 'ORGANIZATION_STATE_INVALID: it is already closed'],
    [422, 'organizationId is not a UUID, or the reason is missing'],
  )
  async close(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: OrganizationStatusChangeRequestDto,
  ): Promise<OrganizationStatusChangeResponse> {
    return presentStatusChange(
      await this.closeOrganization.execute(subject, organizationId, body.reason),
    );
  }
}

/** What anyone may see of an organization. TRU-022 to TRU-025. */
@ApiTags('Organizations')
@Controller('organizations')
export class PublicOrganizationProfilesController {
  constructor(private readonly getProfile: GetPublicOrganizationProfileUseCase) {}

  @Get(':organizationId/public-profile')
  @Public()
  @ApiOperation({
    summary: 'An organization’s public profile',
    description:
      'Public. Only an active organization has one, and not while it is taken down: anything else is 404. ' +
      'Its trust signals are the verifications in force when asked, so one that lapses or ends is gone at ' +
      'once; each is a kind, a level and an end of validity, and nothing about the evidence behind it.',
  })
  @ApiOkResponse({ type: PublicOrganizationProfileDto })
  @ApiErrors(
    [404, 'No such organization, not active, or taken down'],
    [422, 'organizationId is not a UUID'],
  )
  async read(
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<PublicOrganizationProfile> {
    return presentPublicProfile(await this.getProfile.execute(organizationId));
  }
}
