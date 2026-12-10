import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PaymentsModule } from '@/modules/payments/public';
import { VerificationModule } from '@/modules/verification/public';
import { PayoutBeneficiaryController } from './api/payout-beneficiary.controller';
import {
  GetPayoutBeneficiaryUseCase,
  PayoutBeneficiaries,
  SetPayoutBeneficiaryUseCase,
} from './application/beneficiaries';

/**
 * Paying organizations what the platform owes them (PAY-044 to PAY-049,
 * INV-B9). Phase 7 slice 5a: where the money goes, and the verification it
 * waits on.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OrganizationsModule,
    OutboxModule,
    PaymentsModule,
    VerificationModule,
  ],
  controllers: [PayoutBeneficiaryController],
  providers: [PayoutBeneficiaries, GetPayoutBeneficiaryUseCase, SetPayoutBeneficiaryUseCase],
  exports: [PayoutBeneficiaries],
})
export class PayoutsModule {}
