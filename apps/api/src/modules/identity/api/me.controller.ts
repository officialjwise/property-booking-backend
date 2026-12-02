import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import type { CurrentUserResponse } from '@officialjwise/property-booking-contracts';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { GetCurrentUserUseCase } from '../application/account/get-current-user.use-case';
import { UpdateProfileUseCase } from '../application/account/update-profile.use-case';
import { CurrentUserResponseDto, UpdateProfileRequestDto } from './dto/account.dto';
import { presentAccount } from './presenters';

@ApiTags('Accounts')
@ApiSession()
@Controller('me')
export class MeController {
  constructor(
    private readonly getCurrentUser: GetCurrentUserUseCase,
    private readonly updateProfile: UpdateProfileUseCase,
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
}
