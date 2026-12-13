import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { LedgerModule } from '@/modules/ledger/public';
import { ListingsModule } from '@/modules/listings/public';
import { PaymentsModule } from '@/modules/payments/public';
import { PropertiesModule } from '@/modules/properties/public';
import { ListingFeeInvoicesController, ListingFeesController } from './api/fees.controller';
import {
  GetListingFeeInvoiceUseCase,
  GetListingFeeReceiptUseCase,
  IssueListingFeeInvoiceUseCase,
  ListingFeeInvoiceReader,
  ListListingFeeInvoicesUseCase,
} from './application/fee-invoice.use-cases';
import {
  ApplyListingFeePaymentUseCase,
  PayListingFeeInSandboxUseCase,
} from './application/fee-payment.use-cases';
import {
  FeeSchedule,
  ListListingFeesUseCase,
  ScheduleListingFeeUseCase,
} from './application/fee-schedule.use-cases';

/**
 * Listing fees (ADR-0010): the schedule platform administrators set, and
 * the invoices, payments and periods of each listing. The platform's
 * revenue; it collects listing fees and nothing else (FEE-013).
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    LedgerModule,
    ListingsModule,
    PaymentsModule,
    PropertiesModule,
  ],
  controllers: [ListingFeesController, ListingFeeInvoicesController],
  providers: [
    FeeSchedule,
    ScheduleListingFeeUseCase,
    ListListingFeesUseCase,
    ListingFeeInvoiceReader,
    IssueListingFeeInvoiceUseCase,
    GetListingFeeInvoiceUseCase,
    ListListingFeeInvoicesUseCase,
    GetListingFeeReceiptUseCase,
    ApplyListingFeePaymentUseCase,
    PayListingFeeInSandboxUseCase,
  ],
  exports: [FeeSchedule],
})
export class FeesModule {}
