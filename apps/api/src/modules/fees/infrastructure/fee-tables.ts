import { TenantScopedRepository } from '@/modules/authorization/public';
import { ListingFeeInvoiceEntity } from './fee.entities';
import { OrganizationSubscriptionEntity, SubscriptionInvoiceEntity } from './subscription.entities';

/** The only handle on this module's organization-owned tables. ORG-006, ADR-0008. */
export const FeeTables = {
  invoices: new TenantScopedRepository(ListingFeeInvoiceEntity),
  subscriptions: new TenantScopedRepository(OrganizationSubscriptionEntity),
  subscriptionInvoices: new TenantScopedRepository(SubscriptionInvoiceEntity),
} as const;
