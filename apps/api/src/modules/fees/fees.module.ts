import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuthorizationModule } from '@/modules/authorization/public';
import { LedgerModule } from '@/modules/ledger/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PaymentsModule } from '@/modules/payments/public';
import { PropertiesModule } from '@/modules/properties/public';
import { SettingsModule } from '@/modules/settings/public';
import {
  ListingFeeFinanceController,
  ListingFeeInvoicesController,
  ListingFeesController,
} from './api/fees.controller';
import {
  OrganizationSubscriptionController,
  SubscriptionPlansController,
} from './api/subscriptions.controller';
import { OrganizationEntitlements } from './application/subscriptions/entitlements';
import { FeeCollectionPauses } from './application/fee-collection-pauses';
import { SubscriptionLifecycle } from './application/subscriptions/subscription-lifecycle';
import { SubscriptionNoticeHandler } from './application/subscriptions/subscription-notices';
import {
  ApplySubscriptionPaymentUseCase,
  PaySubscriptionInSandboxUseCase,
  SubscriptionBillingJob,
} from './application/subscriptions/subscription-payments';
import {
  CreateSubscriptionPlanUseCase,
  ListSubscriptionPlansUseCase,
  PublishSubscriptionPlanVersionUseCase,
  SubscriptionCatalogue,
} from './application/subscriptions/subscription-plans.use-cases';
import {
  ChangeSubscriptionUseCase,
  GetEntitlementsUseCase,
  GetSubscriptionInvoiceUseCase,
  GetSubscriptionUseCase,
  ListSubscriptionInvoicesUseCase,
  SubscribeUseCase,
  SubscriptionReader,
} from './application/subscriptions/subscriptions.use-cases';
import {
  ApplyListingFeeDisputeUseCase,
  GetListingFeeDisputeUseCase,
  ListListingFeeDisputesUseCase,
  ReportListingFeeDisputeInSandboxUseCase,
  SubmitListingFeeDisputeEvidenceUseCase,
} from './application/fee-disputes.use-cases';
import { ListingFeeNoticeHandler, ListingFeeReminderJob } from './application/fee-notices';
import {
  FeeReconciliationJob,
  FeeReconciliationQueue,
  ListFeeReconciliationItemsUseCase,
  ResolveFeeReconciliationItemUseCase,
  RunFeeReconciliationUseCase,
} from './application/fee-reconciliation.use-cases';
import { GetListingFeeStandingUseCase } from './application/fee-standing.use-cases';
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
 * publish gate: standing, the first invoices of a new fee, and lapse; and,
 * for finance, disputes, chargebacks and reconciliation with the provider,
 * and the fee notices. Beside them, subscriptions (ADS-020 to ADS-026):
 * plans, invoices, payments, dunning and the entitlements they grant, which
 * share the provider, the ledger and the finance queue. The platform's
 * revenue; it holds nobody's money (FEE-013).
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    JobsModule,
    LedgerModule,
    ListingsModule,
    OrganizationsModule,
    OutboxModule,
    PaymentsModule,
    PropertiesModule,
    SettingsModule,
  ],
  controllers: [
    ListingFeesController,
    ListingFeeInvoicesController,
    ListingFeeFinanceController,
    SubscriptionPlansController,
    OrganizationSubscriptionController,
  ],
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
    GetListingFeeStandingUseCase,
    FeeReconciliationQueue,
    ApplyListingFeeDisputeUseCase,
    ListListingFeeDisputesUseCase,
    GetListingFeeDisputeUseCase,
    SubmitListingFeeDisputeEvidenceUseCase,
    ReportListingFeeDisputeInSandboxUseCase,
    RunFeeReconciliationUseCase,
    ListFeeReconciliationItemsUseCase,
    ResolveFeeReconciliationItemUseCase,
    FeeReconciliationJob,
    ListingFeeNoticeHandler,
    ListingFeeReminderJob,
    OrganizationEntitlements,
    FeeCollectionPauses,
    SubscriptionCatalogue,
    SubscriptionLifecycle,
    SubscriptionReader,
    CreateSubscriptionPlanUseCase,
    PublishSubscriptionPlanVersionUseCase,
    ListSubscriptionPlansUseCase,
    SubscribeUseCase,
    ChangeSubscriptionUseCase,
    GetSubscriptionUseCase,
    GetEntitlementsUseCase,
    ListSubscriptionInvoicesUseCase,
    GetSubscriptionInvoiceUseCase,
    ApplySubscriptionPaymentUseCase,
    PaySubscriptionInSandboxUseCase,
    SubscriptionBillingJob,
    SubscriptionNoticeHandler,
  ],
  exports: [FeeSchedule, OrganizationEntitlements],
})
export class FeesModule {}
