import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import type { AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';

/** The database constraint that refused a write, when a constraint did. */
export function databaseRefusal(error: unknown): string | null {
  const driverError = (error as { driverError?: { code?: unknown; constraint?: unknown } } | null)
    ?.driverError;
  const code = driverError?.code;
  if (code !== '23505' && code !== '23514' && code !== '23P01') return null;
  return typeof driverError?.constraint === 'string' ? driverError.constraint : null;
}

/**
 * `FEATURE_PAYMENTS` says whether the platform may collect at all; listing
 * fees are what it collects (ADR-0010). Off, nothing is invoiced or paid.
 */
export function ensureFeeCollectionEnabled(config: AppConfig): void {
  if (!config.features.payments) {
    throw new AppError(ErrorCode.FEATURE_DISABLED, 'Listing fee collection is switched off.');
  }
}

/** A listing organization's invoices, reached for work already authorized on it. */
export function invoicesOf(organizationId: string): OrganizationScope {
  return OrganizationScope.forSystem('fee-billing', [organizationId]);
}

/**
 * Every organization's invoices: to find one by its id or its provider
 * reference before deciding who may see it, or to apply a verified event.
 */
export function anyInvoice(): OrganizationScope {
  return OrganizationScope.forSystem('fee-billing');
}

/** The ledger source a fee payment posts under: one `listing_fee_paid` per invoice. */
export function invoiceSource(invoiceId: string): { type: string; id: string } {
  return { type: 'listing_fee_invoice', id: invoiceId };
}
