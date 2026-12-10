import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { LedgerModule } from '@/modules/ledger/public';
import { ListingsModule } from '@/modules/listings/public';
import { MandatesModule } from '@/modules/mandates/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { RatesModule } from '@/modules/rates/public';
import { BookingsController } from './api/bookings.controller';
import { PaymentsController } from './api/payments.controller';
import { BookingAddressRelease } from './application/booking-address-release';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
  GetCancellationTermsUseCase,
  RecordStayProgressUseCase,
} from './application/booking-changes.use-cases';
import {
  Allocations,
  BookingTransitions,
  HoldEndings,
  Reconciliation,
} from './application/booking-support';
import {
  CreateBookingUseCase,
  GetBookingUseCase,
  GetReceiptUseCase,
  ListBookingEventsUseCase,
  ListMyBookingsUseCase,
  ListOrganizationBookingsUseCase,
} from './application/booking.use-cases';
import { ChannelInventoryEntry } from './application/channel-inventory';
import { HoldExpiryJob } from './application/hold-expiry.job';
import {
  CompleteSandboxPaymentUseCase,
  ReceivePaymentEventUseCase,
} from './application/payment.use-cases';
import {
  CreateHoldUseCase,
  CreateQuoteUseCase,
  GetHoldUseCase,
  GetQuoteUseCase,
  ReleaseHoldUseCase,
} from './application/quote-hold.use-cases';
import { ListReconciliationItemsUseCase } from './application/reconciliation.use-cases';
import { RefundSubmissionJob } from './application/refund-submission.job';
import { Refunds } from './application/refunds';
import { StayPostings } from './application/stay-postings';
import { PaymentsModule } from '@/modules/payments/public';
import { OutboxModule } from '@/modules/outbox/public';

/**
 * Quotes, holds, bookings and the payments that confirm them (BOOK-001 to
 * BOOK-042, INV-A, INV-B1, INV-B5). Inventory is consumed only by
 * allocation rows, which the database refuses when a night is gone; nothing
 * in this module decides that a night is free.
 *
 * The payment provider sits behind `PAYMENT_GATEWAY`. The only
 * implementation is the sandbox: deterministic, in-process, no credentials.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OrganizationsModule,
    ListingsModule,
    LedgerModule,
    MandatesModule,
    RatesModule,
    JobsModule,
    PaymentsModule,
    OutboxModule,
  ],
  controllers: [BookingsController, PaymentsController],
  providers: [
    BookingTransitions,
    Allocations,
    Reconciliation,
    HoldEndings,
    BookingAddressRelease,
    ChannelInventoryEntry,
    HoldExpiryJob,
    CreateQuoteUseCase,
    GetQuoteUseCase,
    CreateHoldUseCase,
    GetHoldUseCase,
    ReleaseHoldUseCase,
    CreateBookingUseCase,
    GetBookingUseCase,
    ListMyBookingsUseCase,
    ListOrganizationBookingsUseCase,
    ListBookingEventsUseCase,
    GetReceiptUseCase,
    GetCancellationTermsUseCase,
    CancelBookingUseCase,
    AmendBookingUseCase,
    RecordStayProgressUseCase,
    StayPostings,
    Refunds,
    RefundSubmissionJob,
    ReceivePaymentEventUseCase,
    CompleteSandboxPaymentUseCase,
    ListReconciliationItemsUseCase,
  ],
  exports: [ChannelInventoryEntry],
})
export class BookingsModule {}
