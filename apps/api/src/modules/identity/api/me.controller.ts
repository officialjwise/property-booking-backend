import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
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
import { CloseAccountUseCase } from '../application/closure/close-account.use-case';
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
    private readonly closeAccount: CloseAccountUseCase,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'The signed-in account',
    description:
      'Profile, accepted notice versions, the platform roles held on the account, and whether two-step ' +
      'verification is on.',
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
      'Opens a five-minute window for sensitive operations: changing the password or two-step verification, ending ' +
      'another session, staff role changes. Send exactly one proof: `password` for an account without two-step ' +
      'verification; `code` from the authenticator app, or a `recoveryCode`, for one with it. Signing in opens the ' +
      'same window. Failures count towards the sign-in lock.',
  })
  @ApiCreatedResponse({ type: StepUpResponseDto })
  @ApiErrors(
    [401, 'INVALID_CREDENTIALS for a wrong password; MFA_INVALID for a wrong code'],
    [422, 'Not exactly one proof, or the wrong kind for this account'],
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

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Close the account',
    description:
      'Needs a step-up within the last five minutes. Refused with every reason while anything stands in the way, ' +
      'such as a staff role or, once those exist, an active booking, an open payment or an open dispute. ' +
      'Otherwise every session ends at once, marketing consent is withdrawn, and the profile is anonymised: the ' +
      'email address, name and phone number are erased and the address can register again as a new account. ' +
      'Booking, payment, consent and audit records are kept, without those details. An email telling the ' +
      'person their account was closed is sent to the erased address after the closure commits. ' +
      'This cannot be undone.',
  })
  @ApiNoContentResponse({ description: 'Closed. The access token stops working at once.' })
  @ApiErrors(
    [403, 'STEP_UP_REQUIRED: confirm it is you at POST /me/step-ups first'],
    [409, 'ACCOUNT_CLOSURE_BLOCKED: unmetConditions lists every reason'],
  )
  async close(@CurrentUser() subject: UserSubject, @Origin() origin: RequestOrigin): Promise<void> {
    await this.closeAccount.execute(subject, origin);
  }
}
