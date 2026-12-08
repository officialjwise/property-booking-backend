import {
  asCurrencyCode,
  asIsoDateTime,
  money,
  type CurrencyConversionView,
  type FinanceAlertView,
  type LedgerPostingView,
  type TrialBalanceView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { detailValues, type PostingDetail, type TrialBalance } from '../application/ledger-queries';
import type { FinanceAlertEntity, LedgerConversionEntity } from '../infrastructure/ledger.entities';

/** A sum from the ledger as a safe integer: past that it is a fault, never a rounded figure. */
function minor(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('A ledger figure is beyond a safe integer');
  }
  return Number(value);
}

export function presentPosting(detail: PostingDetail): LedgerPostingView {
  const { posting } = detail;
  return {
    id: posting.id as Uuid,
    kind: posting.kind,
    currency: asCurrencyCode(posting.currency),
    source: { type: posting.sourceType, id: posting.sourceId },
    bookingId: posting.bookingId as Uuid | null,
    externalReference: posting.externalReference,
    reversesPostingId: posting.reversesPostingId as Uuid | null,
    reversedByPostingId: detail.reversedByPostingId as Uuid | null,
    reason: posting.reason,
    details: detailValues(posting.details),
    effectiveAt: asIsoDateTime(posting.effectiveAt),
    recordedAt: asIsoDateTime(posting.recordedAt),
    recordedBy: posting.recordedBy as Uuid | null,
    lines: detail.lines.map((line) => ({
      account: {
        type: line.accountType,
        currency: asCurrencyCode(line.currency),
        organizationId: line.organizationId as Uuid | null,
      },
      side: line.amountMinor > 0 ? 'debit' : 'credit',
      amount: money(Math.abs(line.amountMinor), line.currency),
    })),
  };
}

export function presentTrialBalance(balance: TrialBalance): TrialBalanceView {
  const currencies = balance.currencies.map((entry) => ({
    currency: asCurrencyCode(entry.currency),
    totalDebits: money(minor(entry.totalDebits), entry.currency),
    totalCredits: money(minor(entry.totalCredits), entry.currency),
    balanced: entry.totalDebits === entry.totalCredits,
    lines: entry.lines.map((line) => ({
      accountType: line.accountType,
      debits: money(minor(line.debits), entry.currency),
      credits: money(minor(line.credits), entry.currency),
      balance: money(minor(line.debits - line.credits), entry.currency),
    })),
  }));
  return {
    asOf: asIsoDateTime(balance.asOf),
    postingCount: balance.postingCount,
    balanced: currencies.every((entry) => entry.balanced),
    currencies,
  };
}

export function presentConversion(conversion: LedgerConversionEntity): CurrencyConversionView {
  return {
    id: conversion.id as Uuid,
    from: money(Number(conversion.fromAmountMinor), conversion.fromCurrency),
    to: money(Number(conversion.toAmountMinor), conversion.toCurrency),
    rate: normalisedRate(conversion.rate),
    rateQuotedAt: asIsoDateTime(conversion.rateQuotedAt),
    rateSource: conversion.rateSource,
    fromPostingId: conversion.fromPostingId as Uuid,
    toPostingId: conversion.toPostingId as Uuid,
    recordedAt: asIsoDateTime(conversion.recordedAt),
  };
}

export function presentAlert(alert: FinanceAlertEntity): FinanceAlertView {
  return {
    id: alert.id as Uuid,
    kind: alert.kind,
    subjectType: alert.subjectType,
    subjectId: alert.subjectId,
    summary: alert.summary,
    details: detailValues(alert.details),
    raisedAt: asIsoDateTime(alert.raisedAt),
    acknowledgedAt: alert.acknowledgedAt ? asIsoDateTime(alert.acknowledgedAt) : null,
    acknowledgedBy: alert.acknowledgedBy as Uuid | null,
  };
}

/** `numeric(24,12)` comes back with all twelve places: shown as the decimal it is. */
function normalisedRate(rate: string): string {
  if (!rate.includes('.')) {
    return rate;
  }
  const trimmed = rate.replace(/0+$/, '');
  return trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
}
