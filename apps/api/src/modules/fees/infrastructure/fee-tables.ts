import { TenantScopedRepository } from '@/modules/authorization/public';
import { ListingFeeInvoiceEntity } from './fee.entities';

/** The only handle on this module's organization-owned table. ORG-006, ADR-0008. */
export const FeeTables = {
  invoices: new TenantScopedRepository(ListingFeeInvoiceEntity),
} as const;
