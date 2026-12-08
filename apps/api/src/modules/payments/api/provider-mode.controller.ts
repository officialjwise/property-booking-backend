import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { PaymentProviderModeView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { GetPaymentProviderModeUseCase } from '../application/provider-mode';

class PaymentProviderModeDto implements PaymentProviderModeView {
  @ApiProperty({ enum: ['sandbox'] }) provider!: 'sandbox';
  @ApiProperty({ enum: ['sandbox'] }) mode!: 'sandbox';
  @ApiProperty() enabled!: boolean;
}
@ApiTags('Payments (sandbox)')
@ApiSession()
@Controller('admin/payment-provider')
export class PaymentProviderModeController {
  constructor(private readonly mode: GetPaymentProviderModeUseCase) {}
  @Get()
  @ApiOperation({
    summary: 'Payment provider and operating mode',
    description: 'Sandbox simulation. No real money is collected.',
  })
  @ApiOkResponse({ type: PaymentProviderModeDto })
  @ApiErrors([403, 'Finance staff only'])
  get(@CurrentUser() subject: UserSubject): PaymentProviderModeView {
    return this.mode.execute(subject);
  }
}
