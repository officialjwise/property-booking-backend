import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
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
  asIsoDateTime,
  asUuid,
  type ImpersonationConsentView,
  type ImpersonationView,
  type StartedImpersonation,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentUser,
  RequireStepUp,
  Roles,
  type UserSubject,
} from '@/modules/authorization/public';
import { Origin, type RequestOrigin } from '@/modules/identity/public';
import {
  EndImpersonationUseCase,
  GetImpersonationConsentUseCase,
  GrantImpersonationConsentUseCase,
  StartImpersonationUseCase,
  WithdrawImpersonationConsentUseCase,
} from '../application/impersonation';
import type {
  SupportImpersonationConsentEntity,
  SupportImpersonationEntity,
} from '../infrastructure/support-impersonation.entity';
import {
  ImpersonationConsentViewDto,
  StartImpersonationRequestDto,
  StartedImpersonationDto,
} from './impersonation.dto';

const presentConsent = (consent: SupportImpersonationConsentEntity): ImpersonationConsentView => ({
  caseId: asUuid(consent.caseId),
  grantedAt: asIsoDateTime(consent.grantedAt),
});

const presentImpersonation = (impersonation: SupportImpersonationEntity): ImpersonationView => ({
  id: asUuid(impersonation.id),
  caseId: asUuid(impersonation.caseId),
  userId: asUuid(impersonation.userId),
  startedBy: asUuid(impersonation.startedBy),
  startedAt: asIsoDateTime(impersonation.startedAt),
  expiresAt: asIsoDateTime(impersonation.expiresAt),
  endedAt: impersonation.endedAt ? asIsoDateTime(impersonation.endedAt) : null,
});

/**
 * Viewing the site as a user, from a support case (ADM-025 to ADM-027). The
 * requester agrees on the case; support staff then view the site as them,
 * read-only, for a limited time, every request audited as support's.
 */
@ApiTags('Support')
@ApiSession()
@Controller('support-cases')
export class SupportCaseImpersonationController {
  constructor(
    private readonly grantConsent: GrantImpersonationConsentUseCase,
    private readonly getConsent: GetImpersonationConsentUseCase,
    private readonly withdrawConsent: WithdrawImpersonationConsentUseCase,
    private readonly startImpersonation: StartImpersonationUseCase,
  ) {}

  @Post(':caseId/impersonation-consent')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Let support view the site as you, for this case',
    description:
      'ADM-025. The case’s requester alone, in person. Support may then view the site as you, read-only, for ' +
      'up to 30 minutes at a time, while the case is open and until you withdraw it. You are emailed each time ' +
      'it starts. Asked again while it stands, it answers the consent already given.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiCreatedResponse({ type: ImpersonationConsentViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating'],
    [404, 'No such case, or not yours'],
    [409, 'The case is resolved'],
  )
  async grant(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<ImpersonationConsentView> {
    return presentConsent(await this.grantConsent.execute(subject, caseId));
  }

  @Get(':caseId/impersonation-consent')
  @ApiOperation({
    summary: 'The consent in force on a case',
    description: 'ADM-025. The requester, or support staff. 404 when none is in force.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiOkResponse({ type: ImpersonationConsentViewDto })
  @ApiErrors([404, 'No such case, not yours, or no consent in force'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<ImpersonationConsentView> {
    return presentConsent(await this.getConsent.execute(subject, caseId));
  }

  @Delete(':caseId/impersonation-consent')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Withdraw that consent',
    description:
      'ADM-025. At once: any impersonation under it stops on its next request. Withdrawing a consent not in ' +
      'force changes nothing.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors([403, 'FORBIDDEN while impersonating'], [404, 'No such case, or not yours'])
  async withdraw(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<void> {
    await this.withdrawConsent.execute(subject, caseId);
  }

  @Post(':caseId/impersonations')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @RequireStepUp()
  @ApiOperation({
    summary: 'View the site as the case’s requester',
    description:
      'ADM-025 to ADM-027. Administrators and support agents, in person, with a fresh step-up, never on their ' +
      'own case and never as a member of staff; only while the case is open and its requester’s consent is in ' +
      'force. For `minutes` (at most 30), with a reason in the audit trail; the requester is emailed. The ' +
      'token answered only reads, and every request made with it is audited as support’s, never the user’s.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiCreatedResponse({ type: StartedImpersonationDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN without the role, on your own case, or for a requester who is staff; STEP_UP_REQUIRED without a fresh step-up',
    ],
    [404, 'No such case'],
    [409, 'The case is resolved, the requester’s account is not active, or no consent is in force'],
    [422, 'A reason missing or out of length, or minutes outside 1 to 30'],
  )
  async start(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Body() body: StartImpersonationRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<StartedImpersonation> {
    const started = await this.startImpersonation.execute(
      subject,
      caseId,
      { reason: body.reason, minutes: body.minutes },
      origin,
    );
    return { ...presentImpersonation(started.impersonation), accessToken: started.accessToken };
  }
}

/** Ending an impersonation early (ADM-025). */
@ApiTags('Support')
@ApiSession()
@Controller('impersonations')
export class ImpersonationsController {
  constructor(private readonly endImpersonation: EndImpersonationUseCase) {}

  @Delete(':impersonationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'End an impersonation',
    description:
      'ADM-025. Whoever started it, or an administrator, with their own session. Its token stops working on ' +
      'the next request. Ending one already over changes nothing.',
  })
  @ApiParam({ name: 'impersonationId', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, 'FORBIDDEN without the role, or for someone else’s'],
    [404, 'No such impersonation'],
  )
  async end(
    @CurrentUser() subject: UserSubject,
    @Param('impersonationId', uuidParam('impersonationId')) impersonationId: string,
  ): Promise<void> {
    await this.endImpersonation.execute(subject, impersonationId);
  }
}
