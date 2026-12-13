import {
  asCurrencyCode,
  asIsoDate,
  asIsoDateTime,
  type ListingFeeInvoiceView,
  type ListingFeeReceiptView,
  type ListingFeeView,
  type Money,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { ScheduledFeeRecord } from '../application/fee-schedule.use-cases';
import type { FeeReceipt } from '../application/fee-invoice.use-cases';
import { receiptLines, standingOf } from '../domain/fee-rules';
import type { ListingFeeInvoiceEntity } from '../infrastructure/fee.entities';

const money = (amountMinor: string | number, currency: string): Money => ({
  amountMinor: Number(amountMinor),
  currency: asCurrencyCode(currency),
});

export function presentFee({ fee, at, peers }: ScheduledFeeRecord): ListingFeeView {
  return {
    id: fee.id as Uuid,
    intent: fee.intent,
    fee: money(fee.amountMinor, fee.currency),
    taxTreatment: fee.taxTreatment,
    effectiveFrom: asIsoDateTime(fee.effectiveFrom),
    standing: standingOf(fee, peers, at),
    recordedAt: asIsoDateTime(fee.createdAt),
  };
}

function periodOf(invoice: ListingFeeInvoiceEntity): ListingFeeInvoiceView['period'] {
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

export function presentReceipt({
  invoice,
  postingId,
  paidAt,
  revenueMinor,
}: FeeReceipt): ListingFeeReceiptView {
  const lines = receiptLines({
    intent: invoice.intent,
    periodStart: invoice.periodStart,
    periodEnd: invoice.periodEnd,
    feeMinor: Number(invoice.feeAmountMinor),
    taxMinor: Number(invoice.taxAmountMinor),
  });
  return {
    invoiceId: invoice.id as Uuid,
    listingId: invoice.listingId as Uuid,
    organizationId: invoice.organizationId as Uuid,
    period: periodOf(invoice),
    lines: lines.map((line) => ({
      description: line.description,
      amount: money(line.amountMinor, invoice.currency),
    })),
    total: money(revenueMinor, invoice.currency),
    paidAt: asIsoDateTime(paidAt),
    ledgerPostingId: postingId as Uuid,
    providerReference: invoice.providerReference,
  };
}
