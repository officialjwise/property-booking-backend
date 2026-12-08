import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PaymentEventReceiptView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { CompleteSandboxPaymentUseCase } from '../application/payment.use-cases';
import { PaymentEventReceiptViewDto, SandboxPaymentOutcomeRequestDto } from './bookings.dto';
import { presentPaymentReceipt } from './presenters';

/**
 * The payment provider's side. Only the sandbox exists: a deterministic
 * fake behind the payment port, with no credentials and no money. No real
 * provider is connected or claimed.
 */
@ApiTags('Payments (sandbox)')
@Controller()
export class PaymentsController {
  constructor(private readonly sandbox: CompleteSandboxPaymentUseCase) {}

  @Post('sandbox-payments/:providerReference/outcomes')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Complete a sandbox payment',
    description:
      'What the sandbox checkout page does when the guest pays: it signs an event and delivers it to the ' +
      'webhook above, which alone confirms. Sandbox only; there is no such route with a real provider.',
  })
  @ApiCreatedResponse({ type: PaymentEventReceiptViewDto })
  @ApiErrors(
    [404, 'No such sandbox payment, or not yours'],
    [403, 'FEATURE_DISABLED while payments are switched off'],
    [422, 'VALIDATION_FAILED'],
  )
  async completeSandboxPayment(
    @CurrentUser() subject: UserSubject,
    @Param('providerReference') providerReference: string,
    @Body() body: SandboxPaymentOutcomeRequestDto,
  ): Promise<PaymentEventReceiptView> {
    return presentPaymentReceipt(
      await this.sandbox.execute(subject, providerReference, body.outcome),
    );
  }
}
