import {
  asCurrencyCode,
  asIsoDate,
  asIsoDateTime,
  type ListingFeeInvoiceView,
  type Money,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { ListingFeeInvoiceEntity } from '../infrastructure/fee.entities';

/**
 * An invoice as the contract shows it, from its stored figures alone: for
 * the API, and for a dispute's evidence, which must be what the API shows.
 */
export const money = (amountMinor: string | number, currency: string): Money => ({
  amountMinor: Number(amountMinor),
  currency: asCurrencyCode(currency),
});

export function periodOf(invoice: ListingFeeInvoiceEntity): ListingFeeInvoiceView['period'] {
  return {
    start: asIsoDate(invoice.periodStart),
    end: asIsoDate(invoice.periodEnd),
    timeZone: invoice.timeZone,
  };
}

/** Every figure as stored when the invoice was issued. Nothing is recomputed. */
export function presentInvoice(invoice: ListingFeeInvoiceEntity): ListingFeeInvoiceView {
  return {
    id: invoice.id as Uuid,
    listingId: invoice.listingId as Uuid,
    organizationId: invoice.organizationId as Uuid,
    intent: invoice.intent,
    status: invoice.status,
    period: periodOf(invoice),
    listingFeeId: invoice.listingFeeId as Uuid,
    fee: money(invoice.feeAmountMinor, invoice.currency),
    taxTreatment: invoice.taxTreatment,
    tax: money(invoice.taxAmountMinor, invoice.currency),
    total: money(invoice.totalAmountMinor, invoice.currency),
    payment: { provider: invoice.provider, providerReference: invoice.providerReference },
    issuedAt: asIsoDateTime(invoice.issuedAt),
    paidAt: invoice.paidAt === null ? null : asIsoDateTime(invoice.paidAt),
    voidedAt: invoice.voidedAt === null ? null : asIsoDateTime(invoice.voidedAt),
  };
}
