import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  ChannelAdapterView,
  CursorPage,
  IssuedPartnerCredential,
  PartnerAccessLogEntryView,
  PartnerCredentialView,
  PartnerScopeView,
  PartnerView,
} from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import { ListChannelAdaptersUseCase } from '../application/channel-adapters';
import {
  ApprovePartnerScopeUseCase,
  CreatePartnerUseCase,
  IssuePartnerCredentialUseCase,
  ListPartnerAccessLogUseCase,
  ListPartnerCredentialsUseCase,
  ReadPartnersUseCase,
  RevokePartnerCredentialUseCase,
  UpdatePartnerUseCase,
} from '../application/partner-registry.use-cases';
import {
  ApprovePartnerScopeRequestDto,
  ChannelAdapterPageDto,
  CreatePartnerRequestDto,
  IssuePartnerCredentialRequestDto,
  IssuedPartnerCredentialDto,
  PartnerAccessLogPageDto,
  PartnerCredentialPageDto,
  PartnerPageDto,
  PartnerScopeViewDto,
  PartnerViewDto,
  UpdatePartnerRequestDto,
} from './partners.dto';
import {
  presentAccessLogEntry,
  presentCredential,
  presentPartner,
  presentScope,
} from './presenters';

const INVALID = [422, 'VALIDATION_FAILED'] as const;
const ADMINS = [403, 'FORBIDDEN for anyone but a platform administrator'] as const;
const ADMIN_IN_PERSON = [
  403,
  'FORBIDDEN for anyone but a platform administrator in person; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
] as const;
const NO_PARTNER = [404, 'NOT_FOUND: no such partner'] as const;

/**
 * The partner registry (PRT-001 to PRT-007). Platform administrators only.
 * Creating a partner, changing it, approving a scope, and issuing or
 * revoking a credential are made in person, freshly re-authenticated, and
 * audited (PRT-006).
 */
@ApiTags('Partners')
@ApiSession()
@Controller('admin')
export class PartnersAdminController {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly createPartner: CreatePartnerUseCase,
    private readonly updatePartner: UpdatePartnerUseCase,
    private readonly approveScope: ApprovePartnerScopeUseCase,
    private readonly issueCredential: IssuePartnerCredentialUseCase,
    private readonly revokeCredential: RevokePartnerCredentialUseCase,
    private readonly readPartners: ReadPartnersUseCase,
    private readonly listCredentials: ListPartnerCredentialsUseCase,
    private readonly listAccessLog: ListPartnerAccessLogUseCase,
    private readonly listChannelAdapters: ListChannelAdaptersUseCase,
  ) {}

  @Post('partners')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Register a partner',
    description:
      'PRT-001, PRT-005: legal name, type, contact and limits. Born with no contract and an empty scope, ' +
      'so it can read nothing until both are recorded. Audited.',
  })
  @ApiCreatedResponse({ type: PartnerViewDto })
  @ApiErrors(ADMIN_IN_PERSON, INVALID)
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreatePartnerRequestDto,
  ): Promise<PartnerView> {
    return presentPartner(await this.createPartner.execute(subject, body));
  }

  @Get('partners')
  @ApiOperation({ summary: 'Every partner, newest first', description: 'PRT-001.' })
  @ApiOkResponse({ type: PartnerPageDto })
  @ApiErrors(ADMINS, INVALID)
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PartnerView>> {
    const page = await this.readPartners.list(subject, query);
    return { items: page.items.map(presentPartner), pageInfo: page.pageInfo };
  }

  @Get('partners/:partnerId')
  @ApiOperation({
    summary: 'One partner, its scope, and whether it may read now',
    description: 'PRT-001, PRT-005, PRT-007.',
  })
  @ApiOkResponse({ type: PartnerViewDto })
  @ApiErrors(ADMINS, NO_PARTNER)
  async one(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
  ): Promise<PartnerView> {
    return presentPartner(await this.readPartners.one(subject, partnerId));
  }

  @Patch('partners/:partnerId')
  @RequireStepUp()
  @ApiOperation({
    summary: 'Record a partner’s contract, limits, contact or state',
    description:
      'PRT-001, PRT-007: the contract is a reference and two instants, together. From its end, every ' +
      'credential of the partner is refused, with nobody acting. `suspended` refuses them from the next ' +
      'request. Against the version last read. Audited.',
  })
  @ApiOkResponse({ type: PartnerViewDto })
  @ApiErrors(ADMIN_IN_PERSON, NO_PARTNER, [409, 'STALE_VERSION'], INVALID)
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Body() body: UpdatePartnerRequestDto,
  ): Promise<PartnerView> {
    return presentPartner(await this.updatePartner.execute(subject, partnerId, body));
  }

  @Post('partners/:partnerId/scopes')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Approve a partner’s scope',
    description:
      'PRT-005, PRT-006, PRT-008: the listing fields, from the closed catalogue, and the intents it may ' +
      'read. A new version replacing the last; empty lists take everything away. Takes effect at the ' +
      'partner’s next read. Audited with the reason.',
  })
  @ApiCreatedResponse({ type: PartnerScopeViewDto })
  @ApiErrors(ADMIN_IN_PERSON, NO_PARTNER, INVALID)
  async approve(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Body() body: ApprovePartnerScopeRequestDto,
  ): Promise<PartnerScopeView> {
    return presentScope(await this.approveScope.execute(subject, partnerId, body));
  }

  @Post('partners/:partnerId/credentials')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Issue a partner credential',
    description:
      'PRT-002, PRT-003, PRT-006: for one environment and one integration, belonging to no user account. ' +
      'The key is in this response alone and is stored only as a hash. To rotate, name the live ' +
      'credential replaced: it keeps working for the overlap, then stops. Not replayed by ' +
      '`Idempotency-Key`, so no copy of the key is kept. Audited with the key id.',
  })
  @ApiCreatedResponse({ type: IssuedPartnerCredentialDto })
  @ApiErrors(
    ADMIN_IN_PERSON,
    NO_PARTNER,
    [
      409,
      'PARTNER_CREDENTIAL_STATE_INVALID when a live credential exists for the environment and integration and is not named as replaced, or the one named is not live',
    ],
    INVALID,
  )
  async issue(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Body() body: IssuePartnerCredentialRequestDto,
  ): Promise<IssuedPartnerCredential> {
    const issued = await this.issueCredential.execute(subject, partnerId, body);
    return { credential: presentCredential(issued.credential, this.clock.now()), key: issued.key };
  }

  @Get('partners/:partnerId/credentials')
  @ApiOperation({
    summary: 'A partner’s credentials, never a secret',
    description: 'PRT-002, PRT-003: newest first, with each one’s state.',
  })
  @ApiOkResponse({ type: PartnerCredentialPageDto })
  @ApiErrors(ADMINS, NO_PARTNER, INVALID)
  async credentials(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PartnerCredentialView>> {
    const page = await this.listCredentials.execute(subject, partnerId, query);
    const now = this.clock.now();
    return {
      items: page.items.map((credential) => presentCredential(credential, now)),
      pageInfo: page.pageInfo,
    };
  }

  @Delete('partners/:partnerId/credentials/:credentialId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Revoke a partner credential',
    description:
      'PRT-002, PRT-006: refused from the next request. The record is kept, never deleted. Revoking a ' +
      'revoked credential changes nothing. Audited.',
  })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiErrors(ADMIN_IN_PERSON, [404, 'NOT_FOUND: no such credential of this partner'])
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Param('credentialId', uuidParam('credentialId')) credentialId: string,
  ): Promise<void> {
    await this.revokeCredential.execute(subject, partnerId, credentialId);
  }

  @Get('partners/:partnerId/access-log')
  @ApiOperation({
    summary: 'Every request the partner was identified on',
    description:
      'PRT-004: served and refused, newest first. Kept for the audit period: nothing purges it.',
  })
  @ApiOkResponse({ type: PartnerAccessLogPageDto })
  @ApiErrors(ADMINS, NO_PARTNER, INVALID)
  async accessLog(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<PartnerAccessLogEntryView>> {
    const page = await this.listAccessLog.execute(subject, partnerId, query);
    return { items: page.items.map(presentAccessLogEntry), pageInfo: page.pageInfo };
  }

  @Get('channel-adapters')
  @ApiOperation({
    summary: 'Channel adapters, and their state',
    description:
      'PRT-023, PRT-024, INV-E4: no adapter for any external marketplace is built. Every slot reports ' +
      '`unconfigured`, with the switch on or off, and nothing here can report connected, pending or syncing.',
  })
  @ApiOkResponse({ type: ChannelAdapterPageDto })
  @ApiErrors(ADMINS, INVALID)
  channelAdapters(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ChannelAdapterView>> {
    return this.listChannelAdapters.execute(subject, query);
  }
}
