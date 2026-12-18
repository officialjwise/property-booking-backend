import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformRole,
  type CursorPage,
  type MfaResetView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentUser,
  RequireStepUp,
  Roles,
  type UserSubject,
} from '@/modules/authorization/public';
import {
  ApproveMfaResetUseCase,
  ListMfaResetsUseCase,
  RefuseMfaResetUseCase,
} from '../application/administration/mfa-resets';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  MfaResetApprovalDto,
  MfaResetPageDto,
  MfaResetRefusalDto,
  MfaResetsQueryDto,
  MfaResetViewDto,
} from './dto/administration.dto';
import { Origin } from './origin.decorator';
import { presentMfaReset } from './presenters';

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/**
 * Resets of two-step verification waiting for, or decided by, a second
 * person (ACC-030). A request is made at `POST /admin/users/{userId}/mfa-resets`.
 */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/mfa-resets')
export class AdminMfaResetsController {
  constructor(
    private readonly listResets: ListMfaResetsUseCase,
    private readonly approveReset: ApproveMfaResetUseCase,
    private readonly refuseReset: RefuseMfaResetUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Reset requests',
    description:
      'Oldest first. `status=pending` is the second administrator’s queue; a request nobody completed within ' +
      'a day is `expired`. Administrators and support agents.',
  })
  @ApiOkResponse({ type: MfaResetPageDto })
  @ApiErrors(STAFF_REFUSALS, [
    422,
    'An unknown status, a userId that is not a UUID, or a bad cursor',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: MfaResetsQueryDto,
  ): Promise<CursorPage<MfaResetView>> {
    const page = await this.listResets.execute(subject, query);
    return { items: page.items.map(presentMfaReset), pageInfo: { ...page.pageInfo } };
  }

  @Post(':resetId/approvals')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Complete a reset, having checked who the person is',
    description:
      'ACC-030, the second person: a platform administrator who did not ask for it, with a fresh step-up, ' +
      'having checked the person’s identity by a route other than this account. Removes every second factor ' +
      'and recovery code on the account and ends every session on it, at once. The person is told at the ' +
      'account’s own address, signs in with their password, and sets up two-step verification again.',
  })
  @ApiParam({ name: 'resetId', format: 'uuid' })
  @ApiCreatedResponse({ type: MfaResetViewDto })
  @ApiErrors(
    [
      403,
      `${STAFF_REFUSALS[1]}; FORBIDDEN for the administrator who asked, or for one's own account; STEP_UP_REQUIRED without a fresh step-up`,
    ],
    [404, 'No such request'],
    [409, 'Already completed or refused, lapsed, or the account now holds a staff role'],
    [422, 'resetId is not a UUID, or identityCheck is missing'],
  )
  async approve(
    @CurrentUser() subject: UserSubject,
    @Param('resetId', uuidParam('resetId')) resetId: string,
    @Body() body: MfaResetApprovalDto,
    @Origin() origin: RequestOrigin,
  ): Promise<MfaResetView> {
    return presentMfaReset(
      await this.approveReset.execute(subject, resetId, body.identityCheck, origin),
    );
  }

  @Post(':resetId/refusals')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Refuse or withdraw a reset',
    description:
      'Any administrator, or a support agent for an ordinary account, the one who asked included. Nothing on ' +
      'the account changes; the person is told.',
  })
  @ApiParam({ name: 'resetId', format: 'uuid' })
  @ApiCreatedResponse({ type: MfaResetViewDto })
  @ApiErrors(
    [403, `${STAFF_REFUSALS[1]}; FORBIDDEN for one's own account`],
    [404, 'No such request'],
    [409, 'Already completed or refused, or lapsed'],
    [422, 'resetId is not a UUID, or the reason is missing'],
  )
  async refuse(
    @CurrentUser() subject: UserSubject,
    @Param('resetId', uuidParam('resetId')) resetId: string,
    @Body() body: MfaResetRefusalDto,
    @Origin() origin: RequestOrigin,
  ): Promise<MfaResetView> {
    return presentMfaReset(await this.refuseReset.execute(subject, resetId, body.reason, origin));
  }
}
