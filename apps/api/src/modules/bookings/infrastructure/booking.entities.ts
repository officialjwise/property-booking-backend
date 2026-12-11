import type {
  BookingActor,
  BookingEventType,
  BookingStatus,
  HoldStatus,
  PaymentCollection,
  PaymentIntentStatus,
  PaymentState,
  ReconciliationReason,
  RefundStatus,
  StayPriceSnapshot,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A price for a window, on the server's word (BOOK-003, BOOK-005). It
 * holds no inventory. The snapshot is the price, frozen (RATE-031); the
 * row never changes.
 */
@Entity({ name: 'stay_quotes' })
export class StayQuoteEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'guest_user_id', type: 'uuid' })
  guestUserId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ name: 'rate_plan_id', type: 'uuid' })
  ratePlanId!: string;

  @Column({ name: 'rate_plan_version', type: 'integer' })
  ratePlanVersion!: number;

  /** The policy version's own row: the words the guest is shown. */
  @Column({ name: 'cancellation_policy_id', type: 'uuid' })
  cancellationPolicyId!: string;

  @Column({ name: 'arrival_date', type: 'date' })
  arrivalDate!: string;

  @Column({ name: 'departure_date', type: 'date' })
  departureDate!: string;

  @Column({ type: 'smallint' })
  guests!: number;

  @Column({ type: 'text' })
  currency!: string;

  /** bigint, as a string: an amount is never a float. */
  @Column({ name: 'total_minor', type: 'bigint' })
  totalMinor!: string;

  @Column({ type: 'jsonb' })
  snapshot!: StayPriceSnapshot;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
}

/**
 * Inventory set aside for a short while (BOOK-009 to BOOK-016). Not a
 * booking. Once ended it is never active again (BOOK-013).
 */
@Entity({ name: 'stay_holds' })
export class StayHoldEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'quote_id', type: 'uuid' })
  quoteId!: string;

  @Column({ name: 'guest_user_id', type: 'uuid' })
  guestUserId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ name: 'arrival_date', type: 'date' })
  arrivalDate!: string;

  @Column({ name: 'departure_date', type: 'date' })
  departureDate!: string;

  @Column({ type: 'text' })
  status!: HoldStatus;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}

/**
 * A short-stay booking. Two organizations: the one that sold it (the
 * listing's) and the one whose unit it is. ADR-0002's exclusion constraint
 * keeps a single unit's confirmed stays apart; `exclusive` is the
 * database's reading of the unit, set by trigger, never by this class.
 */
@Entity({ name: 'bookings' })
export class BookingEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  reference!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'host_organization_id', type: 'uuid' })
  hostOrganizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ name: 'guest_user_id', type: 'uuid' })
  guestUserId!: string;

  @Column({ name: 'hold_id', type: 'uuid' })
  holdId!: string;

  @Column({ name: 'quote_id', type: 'uuid' })
  quoteId!: string;

  @Column({ type: 'text' })
  status!: BookingStatus;

  /** Set by the database from the unit's capacity; whatever is written here is replaced. */
  @Column({ type: 'boolean' })
  exclusive!: boolean;

  @Column({ name: 'arrival_date', type: 'date' })
  arrivalDate!: string;

  @Column({ name: 'departure_date', type: 'date' })
  departureDate!: string;

  @Column({ type: 'smallint' })
  guests!: number;

  @Column({ name: 'time_zone', type: 'text' })
  timeZone!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'total_minor', type: 'bigint' })
  totalMinor!: string;

  @Column({ name: 'paid_minor', type: 'bigint' })
  paidMinor!: string;

  @Column({ name: 'refunded_minor', type: 'bigint' })
  refundedMinor!: string;

  @Column({ name: 'payment_state', type: 'text' })
  paymentState!: PaymentState;

  @Column({ name: 'price_snapshot', type: 'jsonb' })
  priceSnapshot!: StayPriceSnapshot;

  @Column({ name: 'listing_title', type: 'text' })
  listingTitle!: string;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ name: 'cancelled_by', type: 'text', nullable: true })
  cancelledBy!: BookingActor | null;

  @Column({ name: 'cancelled_by_user_id', type: 'uuid', nullable: true })
  cancelledByUserId!: string | null;

  @Column({ name: 'cancellation_reason', type: 'text', nullable: true })
  cancellationReason!: string | null;

  /** The date it was on the property's clock when the booking was cancelled. */
  @Column({ name: 'cancelled_on', type: 'date', nullable: true })
  cancelledOn!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ type: 'integer' })
  version!: number;

  /** Who collects the price: the platform (dormant guest payments) or nobody here (ADR-0010). */
  @Column({ type: 'text' })
  collection!: PaymentCollection;

  /** A free reservation's deadline for an answer; null on the guest-payment path. Never changes. */
  @Column({ name: 'respond_by', type: 'timestamptz', nullable: true })
  respondBy!: Date | null;

  /** When the request was accepted, declined or expired. */
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decided_by_user_id', type: 'uuid', nullable: true })
  decidedByUserId!: string | null;

  /** The listing organization's reason for declining. */
  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;
}

/**
 * The consumption record (RATE-020): what a unit has given to one stay. A
 * hold's, then its booking's; or an external channel's (INV-A7). The
 * availability count moves with these rows, by trigger, and a single
 * unit's rows never overlap, by exclusion constraint.
 */
@Entity({ name: 'inventory_allocations' })
export class InventoryAllocationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  /** `[arrival,departure)`, a PostgreSQL daterange. */
  @Column({ type: 'daterange' })
  stay!: string;

  @Column({ type: 'boolean' })
  exclusive!: boolean;

  @Column({ type: 'text' })
  status!: 'held' | 'booked' | 'released';

  @Column({ name: 'hold_id', type: 'uuid', nullable: true })
  holdId!: string | null;

  @Column({ name: 'booking_id', type: 'uuid', nullable: true })
  bookingId!: string | null;

  @Column({ name: 'channel_reference', type: 'text', nullable: true })
  channelReference!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'released_at', type: 'timestamptz', nullable: true })
  releasedAt!: Date | null;
}

/** One transition of a booking: who, why, when, at which version (BOOK-025). Append-only. */
@Entity({ name: 'booking_events' })
export class BookingEventEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'booking_id', type: 'uuid' })
  bookingId!: string;

  @Column({ name: 'booking_version', type: 'integer' })
  bookingVersion!: number;

  @Column({ type: 'text' })
  type!: BookingEventType;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: BookingStatus | null;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: BookingStatus;

  @Column({ type: 'text' })
  actor!: BookingActor;

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'jsonb' })
  details!: Record<string, unknown>;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;
}

@Entity({ name: 'payment_intents' })
export class PaymentIntentEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'booking_id', type: 'uuid' })
  bookingId!: string;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ type: 'text' })
  status!: PaymentIntentStatus;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** A provider's event, once: a repeated delivery is the same row (one effect). Append-only. */
@Entity({ name: 'payment_events' })
export class PaymentEventEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'provider_event_id', type: 'text' })
  providerEventId!: string;

  @Column({ type: 'text' })
  type!: string;

  @Column({ name: 'provider_reference', type: 'text' })
  providerReference!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ name: 'booking_id', type: 'uuid', nullable: true })
  bookingId!: string | null;

  @Column({ type: 'text' })
  outcome!: 'confirmed' | 'recorded' | 'reconciliation' | 'ignored';
}

/** A refund initiated by a cancellation or amendment. Settled by phase 7's payments. */
@Entity({ name: 'refunds' })
export class RefundEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'booking_id', type: 'uuid' })
  bookingId!: string;

  @Column({ name: 'booking_event_id', type: 'uuid' })
  bookingEventId!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ type: 'text' })
  status!: RefundStatus;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Submissions to the provider so far (PAY-035). */
  @Column({ type: 'integer' })
  attempts!: number;

  /** When the refund is next submitted; set exactly while it is owed and not with the provider. */
  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt!: Date | null;

  @Column({ name: 'provider_reference', type: 'text', nullable: true })
  providerReference!: string | null;

  /** The provider's or the platform's reason the last attempt failed. Never a payload. */
  @Column({ name: 'failure_code', type: 'text', nullable: true })
  failureCode!: string | null;

  /** When the provider settled it, by its verified event. */
  @Column({ name: 'settled_at', type: 'timestamptz', nullable: true })
  settledAt!: Date | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** Money and bookings that disagree, for finance to settle by hand (BOOK-013, BOOK-041). */
@Entity({ name: 'reconciliation_items' })
export class ReconciliationItemEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  reason!: ReconciliationReason;

  @Column({ name: 'booking_id', type: 'uuid', nullable: true })
  bookingId!: string | null;

  @Column({ name: 'hold_id', type: 'uuid', nullable: true })
  holdId!: string | null;

  @Column({ name: 'payment_event_id', type: 'uuid', nullable: true })
  paymentEventId!: string | null;

  @Column({ name: 'amount_minor', type: 'bigint', nullable: true })
  amountMinor!: string | null;

  @Column({ type: 'text', nullable: true })
  currency!: string | null;

  @Column({ type: 'text' })
  note!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

// Exported as values: the data source registry needs the constructors.
export const BOOKINGS_ENTITIES = [
  StayQuoteEntity,
  StayHoldEntity,
  BookingEntity,
  InventoryAllocationEntity,
  BookingEventEntity,
  PaymentIntentEntity,
  PaymentEventEntity,
  RefundEntity,
  ReconciliationItemEntity,
] as const;
