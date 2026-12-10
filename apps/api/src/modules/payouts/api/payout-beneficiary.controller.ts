import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PayoutBeneficiaryView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import {
  GetPayoutBeneficiaryUseCase,
  SetPayoutBeneficiaryUseCase,
} from '../application/beneficiaries';
import { PayoutBeneficiaryViewDto, SetPayoutBeneficiaryRequestDto } from './payouts.dto';
import { presentBeneficiary } from './presenters';

const CONCEALED = [404, 'NOT_FOUND: no such organization, or not yours to see'] as const;

/** Where an organization's payouts go (PAY-049). */
@ApiTags('Payouts')
@ApiSession()
@Controller('organizations/:organizationId/payout-beneficiary')
export class PayoutBeneficiaryController {
  constructor(
    private readonly getBeneficiary: GetPayoutBeneficiaryUseCase,
    private readonly setBeneficiary: SetPayoutBeneficiaryUseCase,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Where the organization is paid out to',
    description:
      'Administrators and finance members of the organization, and platform finance staff. The ' +
      'account number is never shown: the platform keeps only its last four digits.',
  })
  @ApiOkResponse({ type: PayoutBeneficiaryViewDto })
  @ApiErrors([403, 'FORBIDDEN: a member without the administrator or finance role'], CONCEALED)
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<PayoutBeneficiaryView> {
    return presentBeneficiary(await this.getBeneficiary.execute(subject, organizationId));
  }

  @Put()
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Change where the organization is paid out to',
    description:
      'PAY-049: an administrator, freshly re-authenticated. The new details are a new version; payouts ' +
      'are suspended until a payout verification is approved after the change, and every administrator ' +
      'is told by email. The account number goes to the payment provider and is not kept here. Audited.',
  })
  @ApiOkResponse({ type: PayoutBeneficiaryViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN for anyone but an administrator; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
    ],
    CONCEALED,
    [422, 'VALIDATION_FAILED'],
  )
  async put(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: SetPayoutBeneficiaryRequestDto,
  ): Promise<PayoutBeneficiaryView> {
    return presentBeneficiary(await this.setBeneficiary.execute(subject, organizationId, body));
  }
}
