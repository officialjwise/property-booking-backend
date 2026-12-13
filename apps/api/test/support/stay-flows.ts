import {
  BookingStatus,
  ChargeBasis,
  ListingIntent,
  OccupancyBasis,
  PlatformRole,
  PriceBasis,
  PropertyType,
  ReservationDecision,
  UnitType,
  VerificationSubjectType,
  asCurrencyCode,
  asIsoDate,
  asUuid,
  type CreateListingRequest,
  type CreateRatePlanRequest,
  type Money,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  CreateBookingUseCase,
  type BookingRecord,
} from '../../src/modules/bookings/application/booking.use-cases';
import {
  CompleteSandboxPaymentUseCase,
  type PaymentEventReceipt,
} from '../../src/modules/bookings/application/payment.use-cases';
import {
  CreateHoldUseCase,
  CreateQuoteUseCase,
} from '../../src/modules/bookings/application/quote-hold.use-cases';
import { DecideReservationUseCase } from '../../src/modules/bookings/application/reservation.use-cases';
import type {
  StayHoldEntity,
  StayQuoteEntity,
} from '../../src/modules/bookings/infrastructure/booking.entities';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import {
  CreateUnitUseCase,
  UpdateUnitUseCase,
} from '../../src/modules/properties/application/unit.use-cases';
import { UpdateAvailabilityUseCase } from '../../src/modules/rates/application/availability.use-cases';
import { CreateCancellationPolicyUseCase } from '../../src/modules/rates/application/cancellation-policy.use-cases';
import { CreateRatePlanUseCase } from '../../src/modules/rates/application/rate-plan.use-cases';
import { addDays, localDateAt } from '../../src/modules/rates/public';
import {
  DWELLING,
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from './catalogue-flows';
import type { ApplicationHarness } from './identity-harness';
import { person, staffPerson, type Person } from './organization-flows';
import { approve, submittedCase } from './verification-flows';

/** Accra keeps UTC all year: a local date and a UTC date agree, which keeps the arithmetic legible. */
export const STAY_ZONE = 'Africa/Accra';

/** Nine in the morning in Accra, early in 2027: inside every verification the world holds. */
export const STAY_START = '2027-03-01T09:00:00.000Z';

export const NIGHTLY = 450_00;
export const CLEANING = 100_00;

/** A full refund two weeks out, half from three days out, nothing after. */
export const FLEXIBLE_POLICY = {
  name: 'Flexible',
  text:
    'Cancel at least 14 days before arrival for a full refund, or at least 3 days before ' +
    'arrival for half. After that nothing is refunded.',
  tiers: [
    { daysBeforeArrival: 14, refundPercent: 100 },
    { daysBeforeArrival: 3, refundPercent: 50 },
  ],
};

export interface StayWorld extends CatalogueWorld {
  readonly moderator: Person;
  /** Someone who books: a verified account with no organization. */
  readonly guest: Person;
  /** The owner organization's policy, version 1. */
  readonly policyId: string;
  /** The dwelling unit's one active plan: `NIGHTLY` a night and `CLEANING` a stay. */
  readonly ratePlanId: string;
  /** The agency's published short stay of the dwelling's single unit. */
  readonly listingId: string;
}

/** The property's calendar date `days` after today on the harness clock. */
export function localDay(harness: ApplicationHarness, days: number): string {
  return addDays(localDateAt(harness.clock.now(), STAY_ZONE), days);
}

export function planRequest(
  harness: ApplicationHarness,
  policyId: string,
  changes: Partial<CreateRatePlanRequest> = {},
): CreateRatePlanRequest {
  return {
    name: 'Standard',
    currency: 'GHS',
    baseAmountMinor: NIGHTLY,
    occupancyBasis: OccupancyBasis.PerUnit,
    cancellationPolicyId: asUuid(policyId),
    activeFrom: asIsoDate(localDay(harness, 0)),
    activeUntil: null,
    overrides: [],
    charges: [
      {
        code: 'cleaning',
        label: 'Cleaning',
        basis: ChargeBasis.PerStay,
        amountMinor: CLEANING,
        basisPoints: null,
      },
    ],
    ...changes,
  };
}

/** Opens every night from `from` up to `until` (exclusive), with no restriction. */
export async function openNights(
  harness: ApplicationHarness,
  who: Person,
  unitId: string,
  from: string,
  until: string,
): Promise<void> {
  await harness.moduleRef.get(UpdateAvailabilityUseCase).execute(await who.subject(), unitId, {
    from: asIsoDate(from),
    until: asIsoDate(until),
    open: true,
    minStay: null,
    maxStay: null,
    closedToArrival: false,
    closedToDeparture: false,
  });
}

/**
 * The catalogue world with a short stay on sale: the owner's policy, a plan
 * and 120 open nights on the dwelling's unit, and the agency's listing of it
 * published, unless `publish` is false. The unit is single (capacity 1), so INV-A's exclusion
 * constraints apply to it.
 */
export async function stayWorld(
  harness: ApplicationHarness,
  options: { readonly publish?: boolean } = {},
): Promise<StayWorld> {
  const world = await catalogueWorld(harness);
  const moderator = await moderatorOf(harness);
  const owner = await world.owner.subject();
  await harness.moduleRef
    .get(UpdateUnitUseCase)
    .execute(owner, world.dwellingUnitId, { maxOccupancy: 4 });
  const policy = await harness.moduleRef
    .get(CreateCancellationPolicyUseCase)
    .execute(owner, world.ownerOrganization, FLEXIBLE_POLICY);
  const plan = await harness.moduleRef
    .get(CreateRatePlanUseCase)
    .execute(owner, world.dwellingUnitId, planRequest(harness, policy.policyId));
  await openNights(
    harness,
    world.owner,
    world.dwellingUnitId,
    localDay(harness, 0),
    localDay(harness, 120),
  );
  const listingId = await readyListing(
    harness,
    world,
    moderator,
    'agency',
    shortStayListing(world.dwellingUnitId),
  );
  // Left unpublished for a journey that must pay a listing fee first.
  if (options.publish !== false) {
    await publish(harness, world.agent, listingId);
  }
  const guest = await person(harness, 'guest@stay.test');
  return { ...world, moderator, guest, policyId: policy.policyId, ratePlanId: plan.id, listingId };
}

export function shortStayListing(
  unitId: string,
  changes: Partial<CreateListingRequest> = {},
): Partial<CreateListingRequest> {
  return {
    intent: ListingIntent.ShortStay,
    unitId: asUuid(unitId),
    title: 'Garden house near the airport, by the night',
    price: {
      amount: { amountMinor: NIGHTLY, currency: asCurrencyCode('GHS') },
      basis: PriceBasis.PerNight,
    },
    ...changes,
  };
}

export interface PoolWorld {
  readonly propertyId: string;
  /** One record pooling `capacity` identical rooms. */
  readonly unitId: string;
  readonly listingId: string;
}

/**
 * An apartment block of the owner's with one pooled room type of
 * `capacity` identical rooms, its ownership verified, priced, open for 120
 * nights and listed by the owner itself. INV-A3: the pool is bounded by its
 * per-date count, not by the exclusion constraint.
 */
export async function poolWorld(
  harness: ApplicationHarness,
  world: StayWorld,
  capacity: number,
): Promise<PoolWorld> {
  const owner = await world.owner.subject();
  const block = await harness.moduleRef
    .get(CreatePropertyUseCase)
    .execute(owner, world.ownerOrganization, {
      ...DWELLING,
      type: PropertyType.ApartmentBlock,
      address: { ...DWELLING.address, houseNumber: '22' },
    });
  const authority = await submittedCase(
    harness,
    world.owner,
    world.ownerOrganization,
    VerificationSubjectType.PropertyAuthority,
    block.id,
  );
  await approve(harness, world.officer, authority);
  const room = await harness.moduleRef.get(CreateUnitUseCase).execute(owner, block.id, {
    reference: 'Standard room',
    type: UnitType.Room,
    maxOccupancy: 2,
    capacity,
  });
  await harness.moduleRef
    .get(CreateRatePlanUseCase)
    .execute(owner, room.id, planRequest(harness, world.policyId, { name: 'Standard room' }));
  await openNights(harness, world.owner, room.id, localDay(harness, 0), localDay(harness, 120));
  const listingId = await readyListing(harness, world, world.moderator, 'owner', {
    ...shortStayListing(room.id, { title: 'Standard room in the Liberation Road block' }),
    propertyId: asUuid(block.id),
  });
  await publish(harness, world.owner, listingId);
  return { propertyId: block.id, unitId: room.id, listingId };
}

/** A finance operator, for tax rules and reconciliation. */
export function financeOf(harness: ApplicationHarness): Promise<Person> {
  return staffPerson(harness, 'finance@platform.test', [PlatformRole.FinanceOperator]);
}

/* ---------------------------------------------------------- the booking path */

export function quoteStay(
  harness: ApplicationHarness,
  guest: UserSubject,
  listingId: string,
  arrival: string,
  departure: string,
  guests = 2,
): Promise<StayQuoteEntity> {
  return harness.moduleRef.get(CreateQuoteUseCase).execute(guest, {
    listingId: asUuid(listingId),
    arrival: asIsoDate(arrival),
    departure: asIsoDate(departure),
    guests,
  });
}

export async function holdStay(
  harness: ApplicationHarness,
  guest: UserSubject,
  listingId: string,
  arrival: string,
  departure: string,
): Promise<StayHoldEntity> {
  const quote = await quoteStay(harness, guest, listingId, arrival, departure);
  return harness.moduleRef.get(CreateHoldUseCase).execute(guest, quote.id);
}

export function bookHold(
  harness: ApplicationHarness,
  guest: UserSubject,
  holdId: string,
  acknowledgedTotal?: Money,
): Promise<BookingRecord> {
  return harness.moduleRef.get(CreateBookingUseCase).execute(guest, {
    holdId: asUuid(holdId),
    ...(acknowledgedTotal ? { acknowledgedTotal } : {}),
  });
}

/** The sandbox checkout's outcome, delivered through the signed webhook path. */
export function paySandbox(
  harness: ApplicationHarness,
  guest: UserSubject,
  record: BookingRecord,
  outcome: 'processing' | 'succeeded' | 'failed' = 'succeeded',
): Promise<PaymentEventReceipt> {
  return harness.moduleRef
    .get(CompleteSandboxPaymentUseCase)
    .execute(guest, record.intent!.providerReference, outcome);
}

/** Quote, hold, book and pay: a confirmed stay. Returns the booking as it was before payment. */
export async function confirmedStay(
  harness: ApplicationHarness,
  guest: UserSubject,
  listingId: string,
  arrival: string,
  departure: string,
): Promise<BookingRecord> {
  const hold = await holdStay(harness, guest, listingId, arrival, departure);
  const record = await bookHold(harness, guest, hold.id);
  const receipt = await paySandbox(harness, guest, record);
  if (receipt.outcome !== 'confirmed') {
    throw new Error(`Expected the payment to confirm the stay, got ${receipt.outcome}`);
  }
  return record;
}

/**
 * Quote, hold and book with guest payments off (ADR-0010): a free request
 * that holds its nights while the listing organization decides (BOOK-043).
 */
export async function requestStay(
  harness: ApplicationHarness,
  guest: UserSubject,
  listingId: string,
  arrival: string,
  departure: string,
): Promise<BookingRecord> {
  const hold = await holdStay(harness, guest, listingId, arrival, departure);
  const record = await bookHold(harness, guest, hold.id);
  if (record.booking.status !== BookingStatus.Requested) {
    throw new Error(`Expected a requested booking, got ${record.booking.status}`);
  }
  return record;
}

/** The listing organization's answer to a request (BOOK-044). */
export function decideRequest(
  harness: ApplicationHarness,
  member: UserSubject,
  record: BookingRecord,
  decision: ReservationDecision,
  reason?: string,
): Promise<BookingRecord> {
  return harness.moduleRef.get(DecideReservationUseCase).execute(member, record.booking.id, {
    expectedVersion: record.booking.version,
    decision,
    ...(reason === undefined ? {} : { reason }),
  });
}

/**
 * A request accepted by a member of the listing organization's front desk:
 * the confirmed stay of the free-reservation lifecycle. Returns the booking
 * as it stands after acceptance.
 */
export async function acceptedStay(
  harness: ApplicationHarness,
  guest: UserSubject,
  member: UserSubject,
  listingId: string,
  arrival: string,
  departure: string,
): Promise<BookingRecord> {
  const record = await requestStay(harness, guest, listingId, arrival, departure);
  return decideRequest(harness, member, record, ReservationDecision.Accept);
}

/** Every night a unit's live allocations claim, by date: what INV-A counts. */
export async function claimedByDate(
  harness: ApplicationHarness,
  unitId: string,
): Promise<Map<string, number>> {
  const rows = await harness.dataSource.query<Array<{ date: string; claimed: string }>>(
    `SELECT d::date::text AS date, count(*)::text AS claimed
       FROM inventory_allocations a, generate_series(lower(a.stay), upper(a.stay) - 1, interval '1 day') d
      WHERE a.unit_id = $1 AND a.status <> 'released'
      GROUP BY 1 ORDER BY 1`,
    [unitId],
  );
  return new Map(rows.map((row) => [row.date, Number(row.claimed)]));
}

/** The count left to sell on each date, as the database holds it. */
export async function availableByDate(
  harness: ApplicationHarness,
  unitId: string,
): Promise<Map<string, { available: number; capacity: number }>> {
  const rows = await harness.dataSource.query<
    Array<{ date: string; available_count: number; capacity: number }>
  >(
    `SELECT date::text AS date, available_count, capacity FROM availability_days
      WHERE unit_id = $1 ORDER BY date`,
    [unitId],
  );
  return new Map(
    rows.map((row) => [row.date, { available: row.available_count, capacity: row.capacity }]),
  );
}
