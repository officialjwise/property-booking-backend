import {
  asCurrencyCode,
  asIsoDate,
  asIsoDateTime,
  asTimeZoneId,
  asUuid,
  money,
  type BookingEventView,
  type BookingReceiptView,
  type BookingView,
  type CancellationTermsView,
  type HoldView,
  type Money,
  type PaymentEventReceiptView,
  type QuoteView,
  type ReconciliationItemView,
  type StayPriceLine,
  type StayPriceSnapshot,
} from '@officialjwise/property-booking-contracts';
import type { Clock } from '@/common/clock/clock';
import type { BookingFigures } from '@/modules/ledger/public';
import type { CancellationTerms } from '../domain/cancellation-terms';
import type { BookingRecord } from '../application/booking-records';
import type { PaymentEventReceipt } from '../application/payment.use-cases';
import type {
  BookingEntity,
  BookingEventEntity,
  ReconciliationItemEntity,
  StayHoldEntity,
  StayQuoteEntity,
} from '../infrastructure/booking.entities';

function amount(amountMinor: number | string, currency: string): Money {
  return money(Number(amountMinor), currency);
}

function presentLine(line: StayPriceLine): StayPriceLine {
  return {
    kind: line.kind,
    code: line.code,
    label: line.label,
    amount: amount(line.amount.amountMinor, line.amount.currency),
  };
}

/**
 * A stored snapshot, field by field: what the database holds is shown only
 * as far as the contract names it.
 */
export function presentSnapshot(snapshot: StayPriceSnapshot): StayPriceSnapshot {
  const policy = snapshot.cancellationPolicy;
  return {
    currency: asCurrencyCode(snapshot.currency),
    arrival: asIsoDate(snapshot.arrival),
    departure: asIsoDate(snapshot.departure),
    guests: snapshot.guests,
    timeZone: asTimeZoneId(snapshot.timeZone),
    nights: snapshot.nights.map((night) => ({
      date: asIsoDate(night.date),
      amount: amount(night.amount.amountMinor, night.amount.currency),
      source: night.source,
    })),
    lines: snapshot.lines.map(presentLine),
    includedTaxes: snapshot.includedTaxes.map(presentLine),
    total: amount(snapshot.total.amountMinor, snapshot.total.currency),
    ratePlan: {
      id: asUuid(snapshot.ratePlan.id),
      version: snapshot.ratePlan.version,
      name: snapshot.ratePlan.name,
    },
    cancellationPolicy: {
      id: asUuid(policy.id),
      organizationId: asUuid(policy.organizationId),
      version: policy.version,
      name: policy.name,
      text: policy.text,
      tiers: policy.tiers.map((tier) => ({
        daysBeforeArrival: tier.daysBeforeArrival,
        refundPercent: tier.refundPercent,
      })),
      createdAt: asIsoDateTime(policy.createdAt),
    },
    rounding: snapshot.rounding,
  };
}

export function presentQuote(quote: StayQuoteEntity): QuoteView {
  return {
    id: asUuid(quote.id),
    listingId: asUuid(quote.listingId),
    price: presentSnapshot(quote.snapshot),
    createdAt: asIsoDateTime(quote.createdAt),
    expiresAt: asIsoDateTime(quote.expiresAt),
  };
}

export function presentHold(hold: StayHoldEntity, clock: Clock): HoldView {
  const remainingMs = hold.expiresAt.getTime() - clock.nowMs();
  return {
    id: asUuid(hold.id),
    quoteId: asUuid(hold.quoteId),
    listingId: asUuid(hold.listingId),
    arrival: asIsoDate(hold.arrivalDate),
    departure: asIsoDate(hold.departureDate),
    status: hold.status,
    expiresAt: asIsoDateTime(hold.expiresAt),
    remainingSeconds:
      hold.status === 'active' && remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0,
  };
}

export function presentBooking(record: BookingRecord): BookingView {
  const { booking, intent } = record;
  return {
    id: asUuid(booking.id),
    reference: booking.reference,
    status: booking.status,
    listingId: asUuid(booking.listingId),
    listingTitle: booking.listingTitle,
    guestUserId: asUuid(booking.guestUserId),
    guestName: record.guestName,
    organizationId: asUuid(booking.organizationId),
    organizationName: record.organizationName,
    arrival: asIsoDate(booking.arrivalDate),
    departure: asIsoDate(booking.departureDate),
    guests: booking.guests,
    timeZone: asTimeZoneId(booking.timeZone),
    price: presentSnapshot(booking.priceSnapshot),
    payment: {
      collection: booking.collection,
      state: booking.paymentState,
      amountDue: amount(booking.totalMinor, booking.currency),
      ...ledgerMoney(record.figures, booking.currency),
      providerReference: intent?.providerReference ?? null,
      provider: intent?.provider ?? null,
    },
    reservation:
      booking.respondBy === null
        ? null
        : {
            respondBy: asIsoDateTime(booking.respondBy),
            decidedAt: booking.decidedAt === null ? null : asIsoDateTime(booking.decidedAt),
            declineReason: booking.decisionReason,
          },
    cancellation:
      booking.cancelledAt !== null &&
      booking.cancelledBy !== null &&
      booking.cancellationReason !== null &&
      booking.cancelledOn !== null
        ? {
            at: asIsoDateTime(booking.cancelledAt),
            by: booking.cancelledBy,
            reason: booking.cancellationReason,
            localDate: asIsoDate(booking.cancelledOn),
            refund:
              record.cancellationRefundMinor === null
                ? null
                : amount(record.cancellationRefundMinor, booking.currency),
            refundStatus: record.cancellationRefundStatus,
          }
        : null,
    createdAt: asIsoDateTime(booking.createdAt),
    confirmedAt: booking.confirmedAt === null ? null : asIsoDateTime(booking.confirmedAt),
    version: booking.version,
  };
}

export function presentBookingEvent(event: BookingEventEntity): BookingEventView {
  return {
    type: event.type,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actor: event.actor,
    reason: event.reason,
    version: event.bookingVersion,
    at: asIsoDateTime(event.occurredAt),
  };
}

export function presentCancellationTerms(
  booking: BookingEntity,
  terms: CancellationTerms,
): CancellationTermsView {
  const policy = booking.priceSnapshot.cancellationPolicy;
  const tier = (value: { daysBeforeArrival: number; refundPercent: number }) => ({
    daysBeforeArrival: value.daysBeforeArrival,
    refundPercent: value.refundPercent,
  });
  return {
    bookingId: asUuid(booking.id),
    policy: {
      id: asUuid(policy.id),
      version: policy.version,
      name: policy.name,
      text: policy.text,
    },
    localDate: asIsoDate(terms.localDate),
    daysBeforeArrival: terms.daysBeforeArrival,
    paid: amount(terms.refundBaseMinor, booking.currency),
    refundable: amount(terms.refundableMinor, booking.currency),
    retained: amount(terms.retainedMinor, booking.currency),
    appliedTier: terms.tier === null ? null : tier(terms.tier),
    deadlines: terms.deadlines.map((deadline) => ({
      tier: tier(deadline.tier),
      lastDay: asIsoDate(deadline.lastDay),
    })),
    override: terms.override,
  };
}

/**
 * PAY-056, PAY-034: paid and given back as the ledger records them, with a
 * refund owed but not yet returned shown apart from one that was.
 */
function ledgerMoney(
  figures: BookingFigures,
  currency: string,
): Pick<BookingReceiptView, 'paid' | 'refunded' | 'refundPending'> {
  return {
    paid: amount(figures.paidMinor, currency),
    refunded: amount(figures.refundSettledMinor, currency),
    refundPending: amount(figures.refundOwedMinor - figures.refundSettledMinor, currency),
  };
}

/** RATE-033: the stay from the booking's own snapshot; its money from the ledger. */
export function presentReceipt({
  booking,
  figures,
}: {
  booking: BookingEntity;
  figures: BookingFigures;
}): BookingReceiptView {
  const snapshot = presentSnapshot(booking.priceSnapshot);
  return {
    reference: booking.reference,
    listingTitle: booking.listingTitle,
    status: booking.status,
    arrival: snapshot.arrival,
    departure: snapshot.departure,
    guests: snapshot.guests,
    timeZone: snapshot.timeZone,
    nights: snapshot.nights,
    lines: snapshot.lines,
    includedTaxes: snapshot.includedTaxes,
    total: snapshot.total,
    ...ledgerMoney(figures, booking.currency),
    cancellationPolicy: {
      name: snapshot.cancellationPolicy.name,
      version: snapshot.cancellationPolicy.version,
      text: snapshot.cancellationPolicy.text,
    },
    rounding: snapshot.rounding,
  };
}

export function presentPaymentReceipt(receipt: PaymentEventReceipt): PaymentEventReceiptView {
  return { outcome: receipt.outcome, duplicate: receipt.duplicate };
}

export function presentReconciliationItem(item: ReconciliationItemEntity): ReconciliationItemView {
  return {
    id: asUuid(item.id),
    reason: item.reason,
    bookingId: item.bookingId === null ? null : asUuid(item.bookingId),
    amount:
      item.amountMinor === null || item.currency === null
        ? null
        : amount(item.amountMinor, item.currency),
    note: item.note,
    createdAt: asIsoDateTime(item.createdAt),
  };
}
