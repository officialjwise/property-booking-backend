import {
  ListingFeeStandingState,
  asIsoDate,
  asIsoDateTime,
  type FeeReconciliationItemView,
  type FeeReconciliationRunView,
  type ListingFeeDisputeDetailView,
  type ListingFeeDisputeView,
  type ListingFeeReceiptView,
  type ListingFeeStandingView,
  type ListingFeeView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { ListingFeeDisputeRecord } from '../application/fee-disputes.use-cases';
import type {
  FeeReconciliationItemRow,
  FeeReconciliationRunRecord,
} from '../application/fee-reconciliation.use-cases';
import type { ListingFeeStandingRecord } from '../application/fee-standing.use-cases';
import type { ScheduledFeeRecord } from '../application/fee-schedule.use-cases';
import type { FeeReceipt } from '../application/fee-invoice.use-cases';
import { money, periodOf, presentInvoice } from '../application/fee-views';
import { receiptLines, standingOf } from '../domain/fee-rules';

export { presentInvoice };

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

/* ------------------------------------------------------------ fee standing */

export function presentStanding(record: ListingFeeStandingRecord): ListingFeeStandingView {
  return {
    listingId: record.listingId as Uuid,
    asOf: asIsoDateTime(record.asOf),
    standing: record.standing,
    owed: record.standing !== ListingFeeStandingState.NotOwed,
    fee: record.fee ? money(record.fee.amountMinor, record.fee.currency) : null,
    currentPeriod:
      record.currentPeriod && record.timeZone
        ? {
            start: asIsoDate(record.currentPeriod.start),
            end: asIsoDate(record.currentPeriod.end),
            timeZone: record.timeZone,
            invoiceId: record.currentPeriod.invoiceId as Uuid,
          }
        : null,
    paidUntil: record.paidUntil === null ? null : asIsoDate(record.paidUntil),
    responseWindow: record.responseWindow
      ? {
          endsOn: asIsoDate(record.responseWindow.endsOn),
          endsAt: asIsoDateTime(record.responseWindow.endsAt),
          secondsLeft: record.responseWindow.secondsLeft,
          paused: record.responseWindow.paused,
          timeZone: record.responseWindow.timeZone,
        }
      : null,
    overdue: record.overdue
      ? {
          coverEndedOn: asIsoDate(record.overdue.coverEndedOn),
          lapsesAt: asIsoDateTime(record.overdue.lapsesAt),
          secondsLeft: record.overdue.secondsLeft,
          paused: record.overdue.paused,
          timeZone: record.overdue.timeZone,
        }
      : null,
    openInvoice: record.openInvoice
      ? {
          id: record.openInvoice.id as Uuid,
          total: money(record.openInvoice.totalAmountMinor, record.openInvoice.currency),
          period: periodOf(record.openInvoice),
        }
      : null,
  };
}

/* ---------------------------------------------------------------- disputes */

export function presentDispute({
  dispute,
  listingId,
  organizationId,
  reversalPostingId,
}: ListingFeeDisputeRecord): ListingFeeDisputeView {
  return {
    id: dispute.id as Uuid,
    invoiceId: dispute.invoice_id as Uuid,
    listingId: listingId as Uuid,
    organizationId: organizationId as Uuid,
    status: dispute.status,
    amount: money(dispute.amount_minor, dispute.currency),
    payment: { provider: dispute.provider, providerReference: dispute.provider_reference },
    openedAt: asIsoDateTime(dispute.opened_at),
    evidenceSubmittedAt:
      dispute.evidence_submitted_at === null ? null : asIsoDateTime(dispute.evidence_submitted_at),
    decidedAt: dispute.decided_at === null ? null : asIsoDateTime(dispute.decided_at),
    chargeback:
      dispute.chargeback_ends_on === null || dispute.charged_back_at === null
        ? null
        : {
            reversalPostingId: (reversalPostingId as Uuid | null) ?? null,
            periodEndedOn: asIsoDate(dispute.chargeback_ends_on),
            chargedBackAt: asIsoDateTime(dispute.charged_back_at),
          },
  };
}

export function presentDisputeDetail(record: ListingFeeDisputeRecord): ListingFeeDisputeDetailView {
  const { evidence, evidence_digest: digest } = record.dispute;
  return {
    ...presentDispute(record),
    evidence: evidence === null || digest === null ? null : { ...evidence, digest },
  };
}

/* ---------------------------------------------------------- reconciliation */

export function presentRun(run: FeeReconciliationRunRecord): FeeReconciliationRunView {
  return {
    id: run.id as Uuid,
    provider: run.provider,
    settlementDate: asIsoDate(run.settlementDate),
    matched: run.matched,
    mismatched: run.mismatched,
    missing: run.missing,
    unexpected: run.unexpected,
    resultDigest: run.resultDigest,
    ranAt: asIsoDateTime(run.ranAt),
    replayed: run.replayed,
  };
}

export function presentItem(row: FeeReconciliationItemRow): FeeReconciliationItemView {
  const amount = (minor: string | null) =>
    minor === null || row.currency === null ? null : money(minor, row.currency);
  return {
    id: row.id as Uuid,
    origin: row.origin,
    outcome: row.outcome,
    kind: row.kind,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    providerReference: row.provider_reference,
    invoiceId: (row.invoice_id as Uuid | null) ?? null,
    subscriptionInvoiceId: (row.subscription_invoice_id as Uuid | null) ?? null,
    settlementDate: row.settlement_date === null ? null : asIsoDate(row.settlement_date),
    platformAmount: amount(row.platform_amount_minor),
    providerAmount: amount(row.provider_amount_minor),
    note: row.note,
    foundAt: asIsoDateTime(row.found_at),
    ageDays: row.age_days,
    resolution:
      row.resolved_at === null || row.resolved_by === null || row.resolution_note === null
        ? null
        : {
            resolvedAt: asIsoDateTime(row.resolved_at),
            resolvedBy: row.resolved_by as Uuid,
            note: row.resolution_note,
          },
  };
}
