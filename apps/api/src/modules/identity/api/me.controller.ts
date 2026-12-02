import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Put } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  CurrentUserResponse,
  StepUpResponse,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { SensitiveRateLimit } from '@/common/throttling/sensitive-rate-limit';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import { GetCurrentUserUseCase } from '../application/account/get-current-user.use-case';
import { UpdateProfileUseCase } from '../application/account/update-profile.use-case';
import { ChangePasswordUseCase } from '../application/credentials/change-password.use-case';
import { StepUpUseCase } from '../application/sessions/step-up.use-case';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  CurrentUserResponseDto,
  PasswordChangeRequestDto,
  StepUpRequestDto,
  StepUpResponseDto,
  UpdateProfileRequestDto,
} from './dto/account.dto';
import { Origin } from './origin.decorator';
import { presentAccount } from './presenters';

@ApiTags('Accounts')
@ApiSession()
@Controller('me')
export class MeController {
  constructor(
    private readonly getCurrentUser: GetCurrentUserUseCase,
    private readonly updateProfile: UpdateProfileUseCase,
    private readonly stepUpSession: StepUpUseCase,
    private readonly changePassword: ChangePasswordUseCase,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'The signed-in account',
    description: 'Profile, accepted notice versions and the platform roles held on the account.',
  })
  @ApiOkResponse({ type: CurrentUserResponseDto })
  async me(@CurrentUser() subject: UserSubject): Promise<CurrentUserResponse> {
    return presentAccount(await this.getCurrentUser.execute(subject));
  }

  @Patch()
  @ApiOperation({
    summary: 'Update the profile',
    description:
      'Absent fields are unchanged; `phone: null` removes the number. The email address is not editable here.',
  })
  @ApiOkResponse({ type: CurrentUserResponseDto })
  @ApiErrors([422, 'Validation failed'])
  async update(
    @CurrentUser() subject: UserSubject,
    @Body() body: UpdateProfileRequestDto,
  ): Promise<CurrentUserResponse> {
    return presentAccount(await this.updateProfile.execute(subject, body));
  }

  @Post('step-ups')
  @HttpCode(HttpStatus.CREATED)
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Confirm it is you',
    description:
      'Re-enter the password to open a five-minute window for sensitive operations: changing the password, ending ' +
      'another session. Signing in opens the same window. Failures count towards the sign-in lock.',
  })
  @ApiCreatedResponse({ type: StepUpResponseDto })
  @ApiErrors(
    [401, 'INVALID_CREDENTIALS for a wrong password'],
    [423, 'ACCOUNT_LOCKED after repeated failures'],
    [429, 'RATE_LIMITED; Retry-After says when'],
  )
  stepUp(
    @CurrentUser() subject: UserSubject,
    @Body() body: StepUpRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<StepUpResponse> {
    return this.stepUpSession.execute(subject, body, origin);
  }

  @Put('password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireStepUp()
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Change the password',
    description:
      'Needs a step-up within the last five minutes and the current password. Every other session on the account is ' +
      'ended; this one continues. The person is told by email.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    [401, 'INVALID_CREDENTIALS when the current password is wrong'],
    [403, 'STEP_UP_REQUIRED: confirm it is you at POST /me/step-ups first'],
    [422, 'VALIDATION_FAILED: the new password breaks the policy'],
    [423, 'ACCOUNT_LOCKED after repeated failures'],
  )
  async replacePassword(
    @CurrentUser() subject: UserSubject,
    @Body() body: PasswordChangeRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<void> {
    await this.changePassword.execute(subject, body, origin);
  }
}
