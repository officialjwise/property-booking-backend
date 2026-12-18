import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { LedgerModule } from '@/modules/ledger/public';
import { ListingsModule } from '@/modules/listings/public';
import { MandatesModule } from '@/modules/mandates/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { RatesModule } from '@/modules/rates/public';
import { IdentityModule } from '@/modules/identity/public';
import { AdminBookingsController } from './api/admin-bookings.controller';
import { ReservationNotifications } from './application/reservation-notifications';
import { ReservationCounts } from './application/reservation-counts';
import { StaffBookings } from './application/staff-bookings';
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
import { BookingRecords } from './application/booking-records';
import { BookingDirectory } from './application/booking-directory';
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
import { ReservationExpiryJob } from './application/reservation-expiry.job';
import {
  LapsedClaims,
  ReservationEndings,
  ReservationNotices,
} from './application/reservation-support';
import { DecideReservationUseCase } from './application/reservation.use-cases';
import { Refunds } from './application/refunds';
import { StayPostings } from './application/stay-postings';
import { PaymentsModule } from '@/modules/payments/public';
import { SettingsModule } from '@/modules/settings/public';
import { OutboxModule } from '@/modules/outbox/public';

/**
 * Quotes, holds and bookings of short stays (BOOK-001 to BOOK-046, INV-A,
 * INV-B1). A booking is a free reservation the listing organization accepts
 * or declines (ADR-0010). Inventory is consumed only by allocation rows,
 * which the database refuses when a night is gone; nothing in this module
 * decides that a night is free.
 *
 * The guest-payment path, and the payments that confirmed it, are kept
 * behind `FEATURE_GUEST_PAYMENTS`, off everywhere. The payment provider sits
 * behind `PAYMENT_GATEWAY`; the only implementation is the sandbox:
 * deterministic, in-process, no credentials.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    IdentityModule,
    OrganizationsModule,
    ListingsModule,
    LedgerModule,
    MandatesModule,
    RatesModule,
    JobsModule,
    PaymentsModule,
    OutboxModule,
    SettingsModule,
  ],
  controllers: [AdminBookingsController, BookingsController, PaymentsController],
  providers: [
    ReservationCounts,
    StaffBookings,
    BookingTransitions,
    Allocations,
    Reconciliation,
    HoldEndings,
    ReservationNotices,
    ReservationNotifications,
    ReservationEndings,
    LapsedClaims,
    BookingAddressRelease,
    BookingDirectory,
    BookingRecords,
    ChannelInventoryEntry,
    HoldExpiryJob,
    ReservationExpiryJob,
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
    DecideReservationUseCase,
    StayPostings,
    Refunds,
    RefundSubmissionJob,
    ReceivePaymentEventUseCase,
    CompleteSandboxPaymentUseCase,
    ListReconciliationItemsUseCase,
  ],
  exports: [BookingDirectory, ChannelInventoryEntry, ReservationCounts, StaffBookings],
})
export class BookingsModule {}
