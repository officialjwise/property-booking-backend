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
  type AccountWarningView,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  ListWarningsUseCase,
  WithdrawWarningUseCase,
} from '../application/administration/warnings';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  AccountWarningPageDto,
  AccountWarningViewDto,
  AccountWarningWithdrawalRequestDto,
  AccountWarningsQueryDto,
} from './dto/administration.dto';
import { Origin } from './origin.decorator';
import { presentWarning } from './presenters';

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/**
 * Warnings given to people (ADM-019, ADM-023). A warning is given at
 * `POST /admin/users/{userId}/warnings`.
 */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/warnings')
export class AdminWarningsController {
  constructor(
    private readonly listWarnings: ListWarningsUseCase,
    private readonly withdrawWarning: WithdrawWarningUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Warnings',
    description:
      'Newest first, withdrawn ones included unless `withdrawn=false`. Administrators and support agents.',
  })
  @ApiOkResponse({ type: AccountWarningPageDto })
  @ApiErrors(STAFF_REFUSALS, [
    422,
    'A userId that is not a UUID, a bad withdrawn flag, or a bad cursor',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: AccountWarningsQueryDto,
  ): Promise<CursorPage<AccountWarningView>> {
    const page = await this.listWarnings.execute(subject, query);
    return { items: page.items.map(presentWarning), pageInfo: { ...page.pageInfo } };
  }

  @Post(':warningId/withdrawals')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Withdraw a warning',
    description:
      'ADM-023: the warning stays in the record, marked withdrawn, with who withdrew it and why. Anyone who ' +
      'could have given it, the one who did included; never the person warned. The person is told.',
  })
  @ApiParam({ name: 'warningId', format: 'uuid' })
  @ApiCreatedResponse({ type: AccountWarningViewDto })
  @ApiErrors(
    [
      403,
      `${STAFF_REFUSALS[1]}; FORBIDDEN for a warning on one's own account, or on a staff account unless an administrator`,
    ],
    [404, 'No such warning'],
    [409, 'Already withdrawn'],
    [422, 'warningId is not a UUID, or the reason is missing'],
  )
  async withdraw(
    @CurrentUser() subject: UserSubject,
    @Param('warningId', uuidParam('warningId')) warningId: string,
    @Body() body: AccountWarningWithdrawalRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AccountWarningView> {
    return presentWarning(
      await this.withdrawWarning.execute(subject, warningId, body.reason, origin),
    );
  }
}
