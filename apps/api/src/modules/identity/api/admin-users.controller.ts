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
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformRole,
  type AccountStatusChangeResponse,
  type AccountWarningView,
  type CursorPage,
  type MfaResetView,
  type PersonDetailView,
  type PersonView,
  type PlatformRoleAssignmentView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { enumParam } from '@/common/validation/enum.pipe';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentUser,
  RequireStepUp,
  Roles,
  type UserSubject,
} from '@/modules/authorization/public';
import { GrantPlatformRoleUseCase } from '../application/administration/grant-platform-role.use-case';
import { RequestMfaResetUseCase } from '../application/administration/mfa-resets';
import { PeopleDirectory } from '../application/administration/people-directory';
import { ReinstateAccountUseCase } from '../application/administration/reinstate-account.use-case';
import { RevokePlatformRoleUseCase } from '../application/administration/revoke-platform-role.use-case';
import { SuspendAccountUseCase } from '../application/administration/suspend-account.use-case';
import { WarnAccountUseCase } from '../application/administration/warnings';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  AccountStatusChangeRequestDto,
  AccountStatusChangeResponseDto,
  AccountWarningRequestDto,
  AccountWarningViewDto,
  MfaResetRequestDto,
  MfaResetViewDto,
  PeopleQueryDto,
  PersonDetailViewDto,
  PersonPageDto,
  PlatformRoleAssignmentViewDto,
  PlatformRoleGrantRequestDto,
} from './dto/administration.dto';
import { Origin } from './origin.decorator';
import {
  presentAccountStatusChange,
  presentMfaReset,
  presentPerson,
  presentPersonDetail,
  presentRoleAssignment,
  presentWarning,
} from './presenters';

/**
 * The `role` path parameter's type, under a name with no runtime value. Typed
 * as `PlatformRole` directly, the parameter's emitted metadata can name the
 * `PlatformRole` object, and the global validation pipe would then try to
 * validate a string as an instance of it.
 */
type StaffRoleParam = PlatformRole;

const ROLE_REFUSALS = [
  403,
  'FORBIDDEN without the role, or for your own account; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/**
 * Staff acting on other people's accounts. ADM-001. `@Roles` rejects early;
 * each use-case decides, against the account in question.
 */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/users')
export class AdminUsersController {
  constructor(
    private readonly people: PeopleDirectory,
    private readonly suspendAccount: SuspendAccountUseCase,
    private readonly reinstateAccount: ReinstateAccountUseCase,
    private readonly grantRole: GrantPlatformRoleUseCase,
    private readonly revokeRole: RevokePlatformRoleUseCase,
    private readonly requestMfaReset: RequestMfaResetUseCase,
    private readonly warnAccount: WarnAccountUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Find people',
    description:
      'Every account, newest first, by part of a name or address, status or staff role. Cursor paginated. ' +
      'Platform administrators and support agents.',
  })
  @ApiOkResponse({ type: PersonPageDto })
  @ApiErrors(STAFF_REFUSALS, [422, 'A query under two characters, or an unknown status or role'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: PeopleQueryDto,
  ): Promise<CursorPage<PersonView>> {
    const page = await this.people.list(subject, query);
    return { items: page.items.map(presentPerson), pageInfo: { ...page.pageInfo } };
  }

  @Get(':userId')
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'One person',
    description:
      'One account, with when it last signed in and how many sessions it has open, for a page that survives ' +
      'a reload. The same staff as the list. Its organizations are `GET /admin/organizations?memberId=`, its ' +
      'reservations `GET /admin/bookings?guestUserId=`, and what it did `GET /admin/audit-events?actorId=`.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: PersonDetailViewDto })
  @ApiErrors(STAFF_REFUSALS, [404, 'No such account'], [422, 'userId is not a UUID'])
  async findOne(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
  ): Promise<PersonDetailView> {
    return presentPersonDetail(await this.people.findOne(subject, userId));
  }

  @Post(':userId/suspensions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Suspend an account',
    description:
      'Ends every session on the account at once and refuses sign-in until reinstated. Support agents may ' +
      'suspend ordinary accounts; a staff account needs an administrator. The person is told by email; the reason ' +
      'goes to the audit trail only.',
  })
  @ApiCreatedResponse({ type: AccountStatusChangeResponseDto })
  @ApiErrors(
    ROLE_REFUSALS,
    [404, 'No such account'],
    [409, 'The account is not active'],
    [422, 'userId is not a UUID, or the reason is missing'],
  )
  async suspend(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: AccountStatusChangeRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AccountStatusChangeResponse> {
    return presentAccountStatusChange(
      await this.suspendAccount.execute(subject, userId, body.reason, origin),
    );
  }

  @Post(':userId/reinstatements')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Reinstate a suspended account',
    description: 'The person can sign in again. They are told by email.',
  })
  @ApiCreatedResponse({ type: AccountStatusChangeResponseDto })
  @ApiErrors(
    ROLE_REFUSALS,
    [404, 'No such account'],
    [409, 'The account is not suspended'],
    [422, 'userId is not a UUID, or the reason is missing'],
  )
  async reinstate(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: AccountStatusChangeRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AccountStatusChangeResponse> {
    return presentAccountStatusChange(
      await this.reinstateAccount.execute(subject, userId, body.reason, origin),
    );
  }

  @Post(':userId/platform-roles')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Give a person a staff role',
    description:
      'Administrators only, with a fresh step-up, never to themselves. The person must already have two-step ' +
      'verification on, and the role takes effect only in their multi-factor sessions.',
  })
  @ApiCreatedResponse({ type: PlatformRoleAssignmentViewDto })
  @ApiErrors(
    [403, `${ROLE_REFUSALS[1]}; STEP_UP_REQUIRED without a fresh step-up`],
    [404, 'No such account'],
    [409, 'Already held, the account is not active, or two-step verification is off'],
    [422, 'userId is not a UUID, or role is not a staff role'],
  )
  async grant(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: PlatformRoleGrantRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<PlatformRoleAssignmentView> {
    return presentRoleAssignment(await this.grantRole.execute(subject, userId, body.role, origin));
  }

  @Delete(':userId/platform-roles/:role')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(PlatformRole.Administrator)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Take a staff role away',
    description:
      'Administrators only, with a fresh step-up, never from themselves. Takes effect on the person’s next request.',
  })
  @ApiParam({ name: 'role', enum: Object.values(PlatformRole) })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, `${ROLE_REFUSALS[1]}; STEP_UP_REQUIRED without a fresh step-up`],
    [404, 'No such account, or the role is not held'],
    [422, 'userId is not a UUID, or role is not a staff role'],
  )
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Param('role', enumParam('role', Object.values(PlatformRole))) role: StaffRoleParam,
    @Origin() origin: RequestOrigin,
  ): Promise<void> {
    await this.revokeRole.execute(subject, userId, role, origin);
  }

  @Post(':userId/mfa-resets')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Ask for a person’s two-step verification to be reset',
    description:
      'ACC-030, the first of two people. For someone who lost their authenticator and their recovery codes. ' +
      'Administrators and support agents, with a fresh step-up, never for themselves. Nothing on the account ' +
      'changes yet: a different administrator completes it, having checked the person’s identity out of band, ' +
      'at `POST /admin/mfa-resets/{resetId}/approvals`, within a day. The person is told at once, at the ' +
      'account’s own address. A staff account is refused: take its staff roles away first.',
  })
  @ApiCreatedResponse({ type: MfaResetViewDto })
  @ApiErrors(
    [403, `${ROLE_REFUSALS[1]}; STEP_UP_REQUIRED without a fresh step-up`],
    [404, 'No such account'],
    [
      409,
      'The account is not active, has no two-step verification, holds a staff role, or already has a reset waiting',
    ],
    [422, 'userId is not a UUID, or the reason is missing'],
  )
  async requestReset(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: MfaResetRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<MfaResetView> {
    return presentMfaReset(
      await this.requestMfaReset.execute(subject, userId, body.reason, origin),
    );
  }

  @Post(':userId/warnings')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Warn a person',
    description:
      'ADM-019: the lightest enforcement action, a warning in the account’s record with a reason code. Nothing ' +
      'on the account is restricted. Administrators and support agents, never for themselves; a staff account ' +
      'only by an administrator. The person is told the category and how to appeal (ADM-022), in the app and ' +
      'by email, and reads the reason at `GET /me/warnings`. Withdrawn at ' +
      '`POST /admin/warnings/{warningId}/withdrawals`.',
  })
  @ApiCreatedResponse({ type: AccountWarningViewDto })
  @ApiErrors(
    ROLE_REFUSALS,
    [404, 'No such account'],
    [409, 'The account is closed'],
    [422, 'userId is not a UUID, an unknown reasonCode, or the reason is missing'],
  )
  async warn(
    @CurrentUser() subject: UserSubject,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: AccountWarningRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AccountWarningView> {
    return presentWarning(
      await this.warnAccount.execute(
        subject,
        userId,
        { reasonCode: body.reasonCode, reason: body.reason },
        origin,
      ),
    );
  }
}
