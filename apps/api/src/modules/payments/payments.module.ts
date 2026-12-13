import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { OutboxModule } from '@/modules/outbox/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { PaymentWebhookController } from './api/payment-webhook.controller';
import { PaymentProviderModeController } from './api/provider-mode.controller';
import { GetPaymentProviderModeUseCase } from './application/provider-mode';
import { PaymentEventRouter } from './application/payment-event-router';
import { PaymentInbox } from './application/payment-inbox';
import { PaymentPollJob } from './application/payment-poll.job';
import { PAYMENT_GATEWAY } from './domain/payment-gateway';
import { SandboxPaymentGateway } from './infrastructure/sandbox-payment-gateway';

@Module({
  imports: [AuditModule, OutboxModule, JobsModule, AuthorizationModule],
  controllers: [PaymentProviderModeController, PaymentWebhookController],
  providers: [
    SandboxPaymentGateway,
    { provide: PAYMENT_GATEWAY, useExisting: SandboxPaymentGateway },
    PaymentInbox,
    PaymentEventRouter,
    PaymentPollJob,
    GetPaymentProviderModeUseCase,
  ],
  exports: [PAYMENT_GATEWAY, SandboxPaymentGateway, PaymentInbox, PaymentEventRouter],
})
export class PaymentsModule {}
