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
  ApiTags,
} from '@nestjs/swagger';
import {
  asIsoDateTime,
  type CursorPage,
  type MfaFactorActivationResponse,
  type MfaFactorView,
  type RecoveryCodesResponse,
  type TotpEnrolmentResponse,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { SensitiveRateLimit } from '@/common/throttling/sensitive-rate-limit';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import { ActivateMfaFactorUseCase } from '../application/mfa/activate-mfa-factor.use-case';
import { ListMfaFactorsUseCase } from '../application/mfa/list-mfa-factors.use-case';
import { RegenerateRecoveryCodesUseCase } from '../application/mfa/regenerate-recovery-codes.use-case';
import { RemoveMfaFactorUseCase } from '../application/mfa/remove-mfa-factor.use-case';
import { StartTotpEnrolmentUseCase } from '../application/mfa/start-totp-enrolment.use-case';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  MfaFactorActivationRequestDto,
  MfaFactorActivationResponseDto,
  MfaFactorPageDto,
  RecoveryCodesResponseDto,
  TotpEnrolmentResponseDto,
} from './dto/mfa.dto';
import { Origin } from './origin.decorator';
import { presentMfaFactor } from './presenters';

const STEP_UP_REQUIRED = [
  403,
  'STEP_UP_REQUIRED: confirm it is you at POST /me/step-ups first',
] as const;

@ApiTags('Two-step verification')
@ApiSession()
@Controller('me')
export class MeMfaController {
  constructor(
    private readonly listFactors: ListMfaFactorsUseCase,
    private readonly startEnrolment: StartTotpEnrolmentUseCase,
    private readonly activateFactor: ActivateMfaFactorUseCase,
    private readonly removeFactor: RemoveMfaFactorUseCase,
    private readonly regenerateCodes: RegenerateRecoveryCodesUseCase,
  ) {}

  @Get('mfa-factors')
  @ApiOperation({
    summary: 'Second factors',
    description: 'The active authenticator, and one being set up, newest first. Cursor paginated.',
  })
  @ApiOkResponse({ type: MfaFactorPageDto })
  @ApiErrors([422, 'Invalid cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<MfaFactorView>> {
    const page = await this.listFactors.execute(subject, query);
    return { items: page.items.map(presentMfaFactor), pageInfo: { ...page.pageInfo } };
  }

  @Post('mfa-factors')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Set up an authenticator app',
    description:
      'Creates a pending authenticator and shows its secret once, as a QR code URI and as text. Nothing changes ' +
      'until it is confirmed at POST /me/mfa-factors/{factorId}/activations. Starting again replaces a pending one. ' +
      'With an authenticator already active, this is how it is replaced: the new one takes over on confirmation.',
  })
  @ApiCreatedResponse({ type: TotpEnrolmentResponseDto })
  @ApiErrors(STEP_UP_REQUIRED)
  async enrol(
    @CurrentUser() subject: UserSubject,
    @Origin() origin: RequestOrigin,
  ): Promise<TotpEnrolmentResponse> {
    const enrolment = await this.startEnrolment.execute(subject, origin);
    return {
      factor: presentMfaFactor(enrolment.factor),
      secret: enrolment.secret,
      otpauthUri: enrolment.otpauthUri,
    };
  }

  @Post('mfa-factors/:factorId/activations')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Confirm an authenticator app',
    description:
      'The code the app shows now turns two-step verification on, replacing any earlier authenticator. Answers ten ' +
      'recovery codes, shown this once, which replace any earlier ones. Every other session on the account ends.',
  })
  @ApiCreatedResponse({ type: MfaFactorActivationResponseDto })
  @ApiErrors(
    [401, 'MFA_INVALID: the code is not right; check the device clock'],
    STEP_UP_REQUIRED,
    [404, 'No such authenticator of yours'],
    [409, 'Already active'],
    [422, 'factorId is not a UUID, or the code is not six digits'],
  )
  async activate(
    @CurrentUser() subject: UserSubject,
    @Param('factorId', uuidParam('factorId')) factorId: string,
    @Body() body: MfaFactorActivationRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<MfaFactorActivationResponse> {
    const activation = await this.activateFactor.execute(subject, factorId, body.code, origin);
    return {
      factor: presentMfaFactor(activation.factor),
      recoveryCodes: [...activation.recoveryCodes],
    };
  }

  @Delete('mfa-factors/:factorId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Remove an authenticator',
    description:
      'Removing the active authenticator turns two-step verification off: the recovery codes stop working and ' +
      'every other session ends. Removing a pending one abandons its setup. An account holding a staff role ' +
      'cannot remove its last authenticator; replace it instead.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, 'STEP_UP_REQUIRED; or FORBIDDEN for the last authenticator of a staff account'],
    [404, 'No such authenticator of yours'],
    [422, 'factorId is not a UUID'],
  )
  async remove(
    @CurrentUser() subject: UserSubject,
    @Param('factorId', uuidParam('factorId')) factorId: string,
    @Origin() origin: RequestOrigin,
  ): Promise<void> {
    await this.removeFactor.execute(subject, factorId, origin);
  }

  @Post('mfa-recovery-codes')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'New recovery codes',
    description: 'Ten new single-use codes, shown this once. Every earlier code stops working.',
  })
  @ApiCreatedResponse({ type: RecoveryCodesResponseDto })
  @ApiErrors(STEP_UP_REQUIRED, [409, 'Two-step verification is off'])
  async regenerate(
    @CurrentUser() subject: UserSubject,
    @Origin() origin: RequestOrigin,
  ): Promise<RecoveryCodesResponse> {
    const result = await this.regenerateCodes.execute(subject, origin);
    return {
      recoveryCodes: [...result.recoveryCodes],
      generatedAt: asIsoDateTime(result.generatedAt),
    };
  }
}
