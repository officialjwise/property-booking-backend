/**
 * Short stays: rate plans, availability, quotes, holds and bookings.
 * RATE-001 to RATE-034, BOOK-001 to BOOK-042, INV-A.
 *
 * Every amount is integer minor units with an ISO 4217 code. Every stay
 * date and every cancellation deadline is a local calendar date on the
 * property's clock (`IsoDate`), never an instant. A quote and a hold are
 * never a booking: only a booking is, and only once `confirmed`.
 */
import type { CurrencyCode, IsoDate, IsoDateTime, TimeZoneId, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { BookingStatus, ChargeBasis, HoldStatus, RefundStatus } from './enums';

/* ----------------------------------------------------------------- enums */

/** RATE-001, RATE-012: what a night's amount is for. */
export const OccupancyBasis = {
  /** The amount is for the unit, however many stay. */
  PerUnit: 'per_unit',
  /** The amount is for each guest. */
  PerGuest: 'per_guest',
} as const;
export type OccupancyBasis = (typeof OccupancyBasis)[keyof typeof OccupancyBasis];

/** RATE-004, RATE-005: in precedence order, most specific first. */
export const RateOverrideKind = {
  Date: 'date',
  Weekday: 'weekday',
  Season: 'season',
} as const;
export type RateOverrideKind = (typeof RateOverrideKind)[keyof typeof RateOverrideKind];

/** Where a night's amount came from: an override, or the plan's base amount. */
export const NightSource = { Base: 'base', ...RateOverrideKind } as const;
export type NightSource = (typeof NightSource)[keyof typeof NightSource];

/** RATE-011: a tax already inside the price, or one added on top. */
export const TaxMode = { Inclusive: 'inclusive', Additive: 'additive' } as const;
export type TaxMode = (typeof TaxMode)[keyof typeof TaxMode];

/** RATE-011: what a tax is levied on. */
export const TaxBase = {
  Accommodation: 'accommodation',
  AccommodationAndCharges: 'accommodation_and_charges',
} as const;
export type TaxBase = (typeof TaxBase)[keyof typeof TaxBase];

export const RatePlanStatus = { Active: 'active', Retired: 'retired' } as const;
export type RatePlanStatus = (typeof RatePlanStatus)[keyof typeof RatePlanStatus];

export const StayLineKind = {
  Accommodation: 'accommodation',
  Charge: 'charge',
  Tax: 'tax',
} as const;
export type StayLineKind = (typeof StayLineKind)[keyof typeof StayLineKind];

/** BOOK-025: who moved a booking. */
export const BookingActor = {
  Guest: 'guest',
  Organization: 'organization',
  Platform: 'platform',
  System: 'system',
  PaymentProvider: 'payment_provider',
} as const;
export type BookingActor = (typeof BookingActor)[keyof typeof BookingActor];

export const BookingEventType = {
  Created: 'created',
  Confirmed: 'confirmed',
  /** The listing organization accepted a requested reservation. */
  Accepted: 'accepted',
  Declined: 'declined',
  Expired: 'expired',
  Amended: 'amended',
  Cancelled: 'cancelled',
  StayStarted: 'stay_started',
  StayCompleted: 'stay_completed',
  NoShow: 'no_show',
} as const;
export type BookingEventType = (typeof BookingEventType)[keyof typeof BookingEventType];

/** What the organization records of a stay once it is due. BOOK-027. */
export const StayProgress = {
  InStay: 'in_stay',
  Completed: 'completed',
  NoShow: 'no_show',
} as const;
export type StayProgress = (typeof StayProgress)[keyof typeof StayProgress];

/**
 * Who collects the stay's price (ADR-0010). A free reservation is
 * `off_platform`: the guest and the listing organization settle it between
 * them, and the platform records no money for it. `platform` is the dormant
 * guest-payment path, behind `FEATURE_GUEST_PAYMENTS`.
 */
export const PaymentCollection = {
  Platform: 'platform',
  OffPlatform: 'off_platform',
} as const;
export type PaymentCollection = (typeof PaymentCollection)[keyof typeof PaymentCollection];

/** The listing organization's answer to a requested reservation (BOOK-044). */
export const ReservationDecision = {
  Accept: 'accept',
  Decline: 'decline',
} as const;
export type ReservationDecision = (typeof ReservationDecision)[keyof typeof ReservationDecision];

export const PaymentState = {
  /** Nothing verified yet. A client's word is never enough (BOOK-020). */
  AwaitingPayment: 'awaiting_payment',
  /** The provider says it is under way. Uncertain: a cancellation reconciles, never refunds (BOOK-041). */
  Processing: 'processing',
  Paid: 'paid',
  Failed: 'failed',
  /** The booking ended before any payment was verified. */
  NotTaken: 'not_taken',
} as const;
export type PaymentState = (typeof PaymentState)[keyof typeof PaymentState];

export const ReconciliationReason = {
  UnmatchedPayment: 'unmatched_payment',
  OlderCapture: 'older_capture',
  /** INV-B5, BOOK-013: money arrived for a hold that had already ended. */
  PaymentAfterHoldEnded: 'payment_after_hold_ended',
  /** RATE-030: the stay broke a restriction by the time the payment arrived. */
  RestrictionFailedAtConfirmation: 'restriction_failed_at_confirmation',
  /** The verified amount differed from the booking's total. */
  AmountMismatch: 'amount_mismatch',
  /** Money for a booking that was no longer awaiting it. */
  PaymentForEndedBooking: 'payment_for_ended_booking',
  /** BOOK-041: cancelled while payment was uncertain; nothing refunded. */
  CancelledWithUncertainPayment: 'cancelled_with_uncertain_payment',
  /** A verified refund outcome for no refund the platform asked for. */
  UnmatchedRefund: 'unmatched_refund',
} as const;
export type ReconciliationReason = (typeof ReconciliationReason)[keyof typeof ReconciliationReason];

/* ---------------------------------------------------- cancellation policy */

/** Cancel at least `daysBeforeArrival` days before arrival, on the property's calendar, for this share back. */
export interface CancellationTier {
  readonly daysBeforeArrival: number;
  /** Whole percent, 0 to 100. */
  readonly refundPercent: number;
}

export interface CreateCancellationPolicyRequest {
  readonly name: string;
  /** The words a guest reads, in full. */
  readonly text: string;
  readonly tiers: readonly CancellationTier[];
}

export interface CreateCancellationPolicyVersionRequest {
  readonly text: string;
  readonly tiers: readonly CancellationTier[];
}

/** One version of a policy. A version never changes; a change is a new version (BOOK-007). */
export interface CancellationPolicyView {
  /** The policy: the same for every version. */
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly version: number;
  readonly name: string;
  readonly text: string;
  readonly tiers: readonly CancellationTier[];
  readonly createdAt: IsoDateTime;
}

/* -------------------------------------------------------------- rate plan */

export interface RateOverride {
  readonly kind: RateOverrideKind;
  /** First night covered. */
  readonly startsOn: IsoDate;
  /** The night after the last covered. A `date` override covers one night. */
  readonly endsBefore: IsoDate;
  /** ISO weekdays, 1 Monday to 7 Sunday: `weekday` overrides only, otherwise null. */
  readonly weekdays: readonly number[] | null;
  /** The nightly amount, in the plan's currency's minor units. */
  readonly amountMinor: number;
}

export interface RateCharge {
  /** Stable within the plan, for example `cleaning`. */
  readonly code: string;
  readonly label: string;
  readonly basis: ChargeBasis;
  /** Minor units, for every basis but a percentage; otherwise null. */
  readonly amountMinor: number | null;
  /** Hundredths of a percent of the accommodation, for `percentage_of_accommodation`; otherwise null. */
  readonly basisPoints: number | null;
}

export interface CreateRatePlanRequest {
  readonly name: string;
  readonly currency: string;
  readonly baseAmountMinor: number;
  readonly occupancyBasis: OccupancyBasis;
  readonly cancellationPolicyId: Uuid;
  readonly activeFrom: IsoDate;
  /** Exclusive; null for no end. */
  readonly activeUntil: IsoDate | null;
  readonly overrides: readonly RateOverride[];
  readonly charges: readonly RateCharge[];
}

/** RATE-007, RATE-008: a change makes a new version; nothing already quoted, held or booked moves. */
export interface UpdateRatePlanRequest {
  readonly expectedVersion: number;
  readonly name?: string;
  readonly baseAmountMinor?: number;
  readonly cancellationPolicyId?: Uuid;
  readonly activeUntil?: IsoDate | null;
  readonly overrides?: readonly RateOverride[];
  readonly charges?: readonly RateCharge[];
  /** `retired` ends the plan: it prices nothing more, and is never active again. */
  readonly status?: typeof RatePlanStatus.Retired;
}

export interface RatePlanView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly unitId: Uuid;
  readonly name: string;
  readonly currency: CurrencyCode;
  readonly baseAmountMinor: number;
  readonly occupancyBasis: OccupancyBasis;
  readonly cancellationPolicyId: Uuid;
  readonly activeFrom: IsoDate;
  readonly activeUntil: IsoDate | null;
  readonly status: RatePlanStatus;
  readonly overrides: readonly RateOverride[];
  readonly charges: readonly RateCharge[];
  readonly version: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}

/** RATE-006: how one night's amount was decided. */
export interface NightResolutionView {
  readonly date: IsoDate;
  readonly ratePlanId: Uuid;
  readonly ratePlanVersion: number;
  readonly amount: Money;
  readonly source: NightSource;
  /** The winning override's position in the plan's list, or null for the base amount. */
  readonly overrideIndex: number | null;
  /** Every override, in the plan's order: whether it covered the night, and whether it was chosen. */
  readonly considered: ReadonlyArray<{
    readonly index: number;
    readonly kind: RateOverrideKind;
    readonly covers: boolean;
    readonly chosen: boolean;
  }>;
  /** The precedence rule, in words. */
  readonly precedence: string;
}

/* ------------------------------------------------------------------ taxes */

export interface CreateTaxRuleRequest {
  /** ISO 3166-1 alpha-2: the jurisdiction is the property's country. */
  readonly countryCode: string;
  readonly name: string;
  readonly basisPoints: number;
  readonly mode: TaxMode;
  readonly base: TaxBase;
  readonly activeFrom: IsoDate;
  readonly activeUntil: IsoDate | null;
}

export interface RetireTaxRuleRequest {
  /** The first arrival date it no longer applies to. */
  readonly activeUntil: IsoDate;
}

export interface TaxRuleView extends CreateTaxRuleRequest {
  readonly id: Uuid;
  readonly createdAt: IsoDateTime;
}

/* ----------------------------------------------------------- availability */

/**
 * RATE-019: open, close or restrict every date in a range at once, or none.
 * Opening sets the date's capacity to the unit's, less what is already
 * allocated; closing sells nothing more and keeps what is booked.
 */
export interface UpdateAvailabilityRequest {
  readonly from: IsoDate;
  /** Exclusive. */
  readonly until: IsoDate;
  readonly open: boolean;
  readonly minStay: number | null;
  readonly maxStay: number | null;
  readonly closedToArrival: boolean;
  readonly closedToDeparture: boolean;
}

/** The host's view of a date. */
export interface AvailabilityDayView {
  readonly date: IsoDate;
  /** False for a date the host has never opened or closed: it is not offered (RATE-024). */
  readonly maintained: boolean;
  readonly capacity: number;
  readonly available: number;
  readonly closed: boolean;
  readonly minStay: number | null;
  readonly maxStay: number | null;
  readonly closedToArrival: boolean;
  readonly closedToDeparture: boolean;
}

export interface UnitAvailabilityView {
  readonly unitId: Uuid;
  readonly timeZone: TimeZoneId;
  /** The last date anyone may stay: later dates are never offered (RATE-023, RATE-024). */
  readonly horizonEnd: IsoDate;
  /** Every date in the range, maintained or not: an unmaintained date is closed with nothing available. */
  readonly days: readonly AvailabilityDayView[];
}

/** The most the public is told are left. Above it, `unitsLeft` is null: there are plenty. */
export const UNITS_LEFT_SHOWN_MAX = 5;

/**
 * RATE-018: the public sees available or not, never why. `unitsLeft` is set
 * on an available date of a unit with a `capacity` above one, when
 * `UNITS_LEFT_SHOWN_MAX` or fewer are left that night; otherwise null.
 */
export interface PublicAvailabilityView {
  readonly listingId: Uuid;
  readonly timeZone: TimeZoneId;
  readonly days: ReadonlyArray<{
    readonly date: IsoDate;
    readonly available: boolean;
    readonly unitsLeft: number | null;
  }>;
}

/* ------------------------------------------------------------------ price */

export interface StayPriceLine {
  readonly kind: StayLineKind;
  readonly code: string;
  readonly label: string;
  readonly amount: Money;
}

/**
 * RATE-031: everything a price was made from, frozen. A receipt, an invoice
 * or a dispute response is reproducible from this alone (RATE-033).
 */
export interface StayPriceSnapshot {
  readonly currency: CurrencyCode;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly guests: number;
  readonly timeZone: TimeZoneId;
  readonly nights: ReadonlyArray<{
    readonly date: IsoDate;
    readonly amount: Money;
    readonly source: NightSource;
  }>;
  /** Added together, these are `total`, exactly. */
  readonly lines: readonly StayPriceLine[];
  /** Tax already inside a line above: shown, never added. */
  readonly includedTaxes: readonly StayPriceLine[];
  readonly total: Money;
  readonly ratePlan: { readonly id: Uuid; readonly version: number; readonly name: string };
  readonly cancellationPolicy: CancellationPolicyView;
  /** How amounts were rounded, in words (RATE-013). */
  readonly rounding: string;
}

/* ------------------------------------------------------------------ quote */

export interface CreateQuoteRequest {
  readonly listingId: Uuid;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly guests: number;
}

/** A price for a window. It holds no inventory (BOOK-003, BOOK-006). */
export interface QuoteView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly price: StayPriceSnapshot;
  readonly createdAt: IsoDateTime;
  /** After this, it can become neither a hold nor a booking. */
  readonly expiresAt: IsoDateTime;
}

/* ------------------------------------------------------------------- hold */

export interface CreateHoldRequest {
  readonly quoteId: Uuid;
}

/** Inventory set aside for a short while. It is not a booking (BOOK-006, BOOK-016). */
export interface HoldView {
  readonly id: Uuid;
  readonly quoteId: Uuid;
  readonly listingId: Uuid;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly status: HoldStatus;
  readonly expiresAt: IsoDateTime;
  /** Seconds left, on the server's clock; zero once it has lapsed. */
  readonly remainingSeconds: number;
}

/* ---------------------------------------------------------------- booking */

export interface CreateBookingRequest {
  readonly holdId: Uuid;
  /**
   * Optional: the total the guest was shown. The server's total is the
   * only one used. A different value is refused and logged (BOOK-005, INV-B1).
   */
  readonly acknowledgedTotal?: Money;
}

export interface BookingPaymentView {
  /**
   * `off_platform` for a free reservation: the price below is settled
   * between the guest and the listing organization, and the platform takes
   * nothing, so `paid`, `refunded` and `refundPending` stay zero.
   */
  readonly collection: PaymentCollection;
  readonly state: PaymentState;
  /** The stay's price as quoted. Collected by the platform only when `collection` is `platform`. */
  readonly amountDue: Money;
  /** Captured for the booking, as the ledger records it (PAY-056). */
  readonly paid: Money;
  /**
   * Given back: refunds the provider verified it returned (PAY-034). A
   * refund decided but not yet returned is in `refundPending`, never here.
   * `refunded` and `refundPending` together are never more than `paid`.
   */
  readonly refunded: Money;
  /** Refunds owed to the guest, by cancellation or a cheaper amendment, not yet returned. */
  readonly refundPending: Money;
  /** The provider's reference for the payment the guest completes with it. */
  readonly providerReference: string | null;
  readonly provider: string | null;
}

export interface BookingCancellationView {
  readonly at: IsoDateTime;
  readonly by: BookingActor;
  readonly reason: string;
  /** The date it was on the property's clock. */
  readonly localDate: IsoDate;
  /** What the cancellation decided to give back; null when nothing. */
  readonly refund: Money | null;
  /**
   * Where that refund stands (PAY-034): only `settled` means the provider
   * verified it returned the money. Null when there is no refund.
   */
  readonly refundStatus: RefundStatus | null;
}

/** A free reservation's request: when it must be answered, and the answer (BOOK-043 to BOOK-045). */
export interface BookingReservationView {
  /** The listing organization must answer by then, or the request expires and its nights go back. */
  readonly respondBy: IsoDateTime;
  /** When it was accepted, declined or expired; null while it is still requested. */
  readonly decidedAt: IsoDateTime | null;
  /** The organization's reason for declining; null otherwise. */
  readonly declineReason: string | null;
}

export interface BookingView {
  readonly id: Uuid;
  /** Human-readable, non-sequential, safe to read out on the phone (BOOK-022). */
  readonly reference: string;
  readonly status: BookingStatus;
  readonly listingId: Uuid;
  readonly listingTitle: string;
  readonly guestUserId: Uuid;
  /** The guest's name as their account has it now; null once the account is closed. */
  readonly guestName: string | null;
  /** The organization that listed the stay and answers for it. */
  readonly organizationId: Uuid;
  readonly organizationName: string;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly guests: number;
  readonly timeZone: TimeZoneId;
  readonly price: StayPriceSnapshot;
  readonly payment: BookingPaymentView;
  /** The request and its answer, for a free reservation; null on the guest-payment path. */
  readonly reservation: BookingReservationView | null;
  readonly cancellation: BookingCancellationView | null;
  readonly createdAt: IsoDateTime;
  readonly confirmedAt: IsoDateTime | null;
  readonly version: number;
}

export interface BookingEventView {
  readonly type: BookingEventType;
  readonly fromStatus: BookingStatus | null;
  readonly toStatus: BookingStatus;
  readonly actor: BookingActor;
  readonly reason: string;
  readonly version: number;
  readonly at: IsoDateTime;
}

/** BOOK-035: what cancelling now would refund, itemised, before anyone confirms. */
export interface CancellationTermsView {
  readonly bookingId: Uuid;
  readonly policy: {
    readonly id: Uuid;
    readonly version: number;
    readonly name: string;
    readonly text: string;
  };
  /** Today on the property's clock. */
  readonly localDate: IsoDate;
  readonly daysBeforeArrival: number;
  /** What a refund could still come from: captured, less every refund already owed. */
  readonly paid: Money;
  readonly refundable: Money;
  readonly retained: Money;
  readonly appliedTier: CancellationTier | null;
  /** Each tier, with the last local date that still earns it. */
  readonly deadlines: ReadonlyArray<{ readonly tier: CancellationTier; readonly lastDay: IsoDate }>;
  /** Why the policy does not apply: a host or the platform refunds in full. Null for the guest. */
  readonly override: string | null;
}

export interface CreateCancellationRequest {
  readonly expectedVersion: number;
  readonly reason: string;
}

export interface CreateAmendmentRequest {
  readonly expectedVersion: number;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
}

/**
 * `POST /bookings/{bookingId}/decisions`: the listing organization accepts
 * or declines a requested reservation (BOOK-044). A reason is required to
 * decline and refused with an acceptance.
 */
export interface CreateReservationDecisionRequest {
  readonly expectedVersion: number;
  readonly decision: ReservationDecision;
  readonly reason?: string;
}

export interface RecordStayProgressRequest {
  readonly expectedVersion: number;
  readonly status: StayProgress;
}

/** RATE-033: rebuilt from the booking's snapshots and nothing else. */
export interface BookingReceiptView {
  readonly reference: string;
  readonly listingTitle: string;
  readonly status: BookingStatus;
  readonly arrival: IsoDate;
  readonly departure: IsoDate;
  readonly guests: number;
  readonly timeZone: TimeZoneId;
  readonly nights: StayPriceSnapshot['nights'];
  readonly lines: readonly StayPriceLine[];
  readonly includedTaxes: readonly StayPriceLine[];
  readonly total: Money;
  /** Captured, from the ledger. */
  readonly paid: Money;
  /** Returned to the guest, verified by the provider. */
  readonly refunded: Money;
  /** Owed back to the guest, not yet returned. */
  readonly refundPending: Money;
  readonly cancellationPolicy: {
    readonly name: string;
    readonly version: number;
    readonly text: string;
  };
  readonly rounding: string;
}

/* ---------------------------------------------------------------- payment */

/**
 * The sandbox provider's event, as it posts it to
 * `POST /payment-webhooks/sandbox`, signed in `X-Sandbox-Signature` with
 * a timestamp and HMAC-SHA256 over the timestamp, a period and the raw bytes. A deterministic fake: no money moves.
 */
export interface SandboxPaymentEvent {
  readonly id: string;
  readonly type: 'payment.processing' | 'payment.succeeded' | 'payment.failed';
  readonly providerReference: string;
  readonly amount: Money;
  readonly occurredAt: IsoDateTime;
}

/**
 * The result of the interactive sandbox checkout. A delivery repeated has no second effect and says so.
 */
export interface PaymentEventReceiptView {
  readonly outcome: 'confirmed' | 'recorded' | 'reconciliation' | 'ignored' | 'pending';
  readonly duplicate: boolean;
}

export interface ReconciliationItemView {
  readonly id: Uuid;
  readonly reason: ReconciliationReason;
  readonly bookingId: Uuid | null;
  readonly amount: Money | null;
  readonly note: string;
  readonly createdAt: IsoDateTime;
}

/**
 * `POST /sandbox-payments/{providerReference}/outcomes`: what the sandbox
 * provider's checkout page would have done. The sandbox then posts a signed
 * event to its own webhook, which is the only thing that confirms a booking.
 * There is no such route with a real provider.
 */
export interface SandboxPaymentOutcomeRequest {
  readonly outcome: 'processing' | 'succeeded' | 'failed' | 'timeout';
}

/** Durable acceptance of a signed provider event. Booking state is available on the booking. */
export interface PaymentWebhookAcknowledgement {
  readonly outcome: 'accepted';
  readonly duplicate: boolean;
}

export interface PaymentProviderModeView {
  readonly provider: 'sandbox';
  readonly mode: 'sandbox';
  readonly enabled: boolean;
}
