import { Controller, Post, Headers, HttpCode, HttpStatus, Req } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import type {
  IsoDateTime,
  PaymentWebhookAcknowledgement,
  SandboxPaymentEvent,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors } from '@/common/http/openapi';
import { Public } from '@/modules/authorization/public';
import { MoneyDto } from '@/modules/rates/public';
import { PaymentInbox } from '../application/payment-inbox';
import { SANDBOX_SIGNATURE_HEADER } from '../infrastructure/sandbox-payment-gateway';

/** Documentation only: the webhook reads its raw, signed bytes, never a parsed body. */
export class SandboxPaymentEventDto implements SandboxPaymentEvent {
  @ApiProperty({
    example: 'sbx_evt_0001',
    description: 'Unique per event: a repeat has no second effect.',
  })
  id!: string;
  @ApiProperty({ enum: ['payment.processing', 'payment.succeeded', 'payment.failed'] })
  type!: SandboxPaymentEvent['type'];
  @ApiProperty({ example: 'sbx_5f2b9c1d7e3a4b6c8d0e1f2a' }) providerReference!: string;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) occurredAt!: IsoDateTime;
}

class PaymentWebhookAcknowledgementDto implements PaymentWebhookAcknowledgement {
  @ApiProperty({ enum: ['accepted'] }) outcome!: 'accepted';
  @ApiProperty() duplicate!: boolean;
}

@ApiTags('Payments (sandbox)')
@Controller()
export class PaymentWebhookController {
  constructor(private readonly inbox: PaymentInbox) {}

  @Post('payment-webhooks/sandbox')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'The sandbox provider’s payment events',
    description:
      'Durably queued before acknowledgement. Signed over the timestamp, a period and the raw body. Applied once per event id, ' +
      'however often delivered. Only `payment.succeeded`, for a booking’s exact total while its hold ' +
      'holds, confirms it; money that cannot become a stay goes to reconciliation (INV-B5).',
  })
  @ApiHeader({
    name: SANDBOX_SIGNATURE_HEADER,
    required: true,
    description: 't=<Unix seconds>,v1=<hex HMAC-SHA256>. Five-minute delivery window.',
  })
  @ApiBody({ type: SandboxPaymentEventDto })
  @ApiAcceptedResponse({ type: PaymentWebhookAcknowledgementDto })
  @ApiErrors(
    [401, 'WEBHOOK_SIGNATURE_INVALID'],
    [403, 'FEATURE_DISABLED while payments are switched off'],
    [422, 'VALIDATION_FAILED when the signed body is not a payment event'],
  )
  async receiveSandboxEvent(
    @Req() request: { body?: unknown },
    @Headers(SANDBOX_SIGNATURE_HEADER) signature: string | undefined,
  ): Promise<PaymentWebhookAcknowledgement> {
    const receipt = await this.inbox.accept(
      Buffer.isBuffer(request.body) ? request.body : undefined,
      signature,
    );
    return { outcome: 'accepted', duplicate: receipt.duplicate };
  }
}
