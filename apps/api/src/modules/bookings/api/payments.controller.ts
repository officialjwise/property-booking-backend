import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { PaymentEventReceiptView } from '@officialjwise/property-booking-contracts';
import type { Request } from 'express';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  CompleteSandboxPaymentUseCase,
  ReceivePaymentEventUseCase,
} from '../application/payment.use-cases';
import { SANDBOX_SIGNATURE_HEADER } from '../infrastructure/sandbox-payment-gateway';
import {
  PaymentEventReceiptViewDto,
  SandboxPaymentEventDto,
  SandboxPaymentOutcomeRequestDto,
} from './bookings.dto';
import { presentPaymentReceipt } from './presenters';

/**
 * The payment provider's side. Only the sandbox exists: a deterministic
 * fake behind the payment port, with no credentials and no money. No real
 * provider is connected or claimed.
 */
@ApiTags('Payments (sandbox)')
@Controller()
export class PaymentsController {
  constructor(
    private readonly receiver: ReceivePaymentEventUseCase,
    private readonly sandbox: CompleteSandboxPaymentUseCase,
  ) {}

  @Post('payment-webhooks/sandbox')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The sandbox provider’s payment events',
    description:
      'Signed in `X-Sandbox-Signature` with HMAC-SHA256 of the exact body. Applied once per event id, ' +
      'however often delivered. Only `payment.succeeded`, for a booking’s exact total while its hold ' +
      'holds, confirms it; money that cannot become a stay goes to reconciliation (INV-B5).',
  })
  @ApiHeader({
    name: SANDBOX_SIGNATURE_HEADER,
    required: true,
    description: 'Hex HMAC-SHA256 of the body.',
  })
  @ApiBody({ type: SandboxPaymentEventDto })
  @ApiOkResponse({ type: PaymentEventReceiptViewDto })
  @ApiErrors(
    [401, 'WEBHOOK_SIGNATURE_INVALID'],
    [403, 'FEATURE_DISABLED while payments are switched off'],
    [422, 'VALIDATION_FAILED when the signed body is not a payment event'],
  )
  async receiveSandboxEvent(
    @Req() request: RawBodyRequest<Request>,
    @Headers(SANDBOX_SIGNATURE_HEADER) signature: string | undefined,
  ): Promise<PaymentEventReceiptView> {
    return presentPaymentReceipt(await this.receiver.receive(request.rawBody, signature));
  }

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
