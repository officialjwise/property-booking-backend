import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { JobsModule } from '@/common/jobs/jobs.module';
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
  ListingFeeBillingJob,
  ListingFeeLapseJob,
  ListingFeeStanding,
} from './application/fee-publication';
import {
  FeeSchedule,
  ListListingFeesUseCase,
  ScheduleListingFeeUseCase,
} from './application/fee-schedule.use-cases';

/**
 * Listing fees (ADR-0010): the schedule platform administrators set, the
 * invoices, payments and periods of each listing, and the fee's part in the
 * publish gate: standing, the first invoices of a new fee, and lapse. The platform's
 * revenue; it collects listing fees and nothing else (FEE-013).
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    JobsModule,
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
    ListingFeeStanding,
    ListingFeeLapseJob,
    ListingFeeBillingJob,
  ],
  exports: [FeeSchedule],
})
export class FeesModule {}
