import type { Type } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AddressReleaseGround,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  ListingStatus,
  PaymentCollection,
  PaymentState,
  PlatformRole,
  ReconciliationReason,
  RefundStatus,
  StayProgress,
  asCurrencyCode,
  asIsoDate,
  asUuid,
} from '@officialjwise/property-booking-contracts';
import type { AppConfig } from '../../src/config/app-config';
import { AuditService } from '../../src/modules/audit/public';
import { AuthorizationService } from '../../src/modules/authorization/application/authorization.service';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
  GetCancellationTermsUseCase,
  RecordStayProgressUseCase,
} from '../../src/modules/bookings/application/booking-changes.use-cases';
import { Allocations } from '../../src/modules/bookings/application/booking-support';
import {
  LapsedClaims,
  ReservationNotices,
} from '../../src/modules/bookings/application/reservation-support';
import { BookingRecords } from '../../src/modules/bookings/application/booking-records';
import {
  CreateBookingUseCase,
  GetBookingUseCase,
  GetReceiptUseCase,
  ListBookingEventsUseCase,
  ListMyBookingsUseCase,
  ListOrganizationBookingsUseCase,
  type BookingRecord,
} from '../../src/modules/bookings/application/booking.use-cases';
import { ReceivePaymentEventUseCase } from '../../src/modules/bookings/application/payment.use-cases';
import {
  CreateHoldUseCase,
  GetHoldUseCase,
  GetQuoteUseCase,
  ReleaseHoldUseCase,
} from '../../src/modules/bookings/application/quote-hold.use-cases';
import { ListReconciliationItemsUseCase } from '../../src/modules/bookings/application/reconciliation.use-cases';
import type { VerifiedPaymentEvent } from '../../src/modules/payments/public';
import { PaymentInbox, SandboxPaymentGateway } from '../../src/modules/payments/public';
import { ListingDirectory } from '../../src/modules/listings/application/listing-directory';
import { ReleasePreciseAddressUseCase } from '../../src/modules/listings/application/public-listings';
import { RevokeMandateUseCase } from '../../src/modules/mandates/application/mandate.use-cases';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { UpdateAvailabilityUseCase } from '../../src/modules/rates/application/availability.use-cases';
import { AddCancellationPolicyVersionUseCase } from '../../src/modules/rates/application/cancellation-policy.use-cases';
import { UpdateRatePlanUseCase } from '../../src/modules/rates/application/rate-plan.use-cases';
import { StayUnits } from '../../src/modules/rates/application/rate-support';
import { PlatformSettings } from '../../src/modules/settings/application/platform-settings';
import { StayCheck } from '../../src/modules/rates/application/stay-pricer';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire } from '../support/lead-flows';
import { person, staffPerson } from '../support/organization-flows';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  bookHold,
  claimedByDate,
  confirmedStay,
  financeOf,
  holdStay,
  localDay,
  paySandbox,
  quoteStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

const DAY_SECONDS = 24 * 60 * 60;
const REFERENCE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;

/**
 * Quotes, holds, bookings, payments, cancellations, amendments and the
 * stay itself, through the use-cases against the real schema. INV-A's
 * concurrency proofs are in `stay-inventory.spec.ts`; this suite is every
 * state transition, refusal and record, one caller at a time.
 *
 * The owner's organization owns the unit (the host); the agency listed it
 * (the seller). `day(n)` is the property's date n days after today.
 */
describe('bookings (BOOK-001 to BOOK-042, RATE-030, RATE-033, PROP-037, LEAD-001, INV-D4, ORG-023)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  let owner: UserSubject;
  let agent: UserSubject;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const day = (days: number) => localDay(harness, days);
  const query = <T>(sql: string, parameters: unknown[] = []) =>
    harness.dataSource.query<T>(sql, parameters);
  const threeNights = 3 * NIGHTLY + CLEANING;

  /** A provider event for the booking's payment, applied as if verified. */
  const deliver = (
    record: BookingRecord,
    type: VerifiedPaymentEvent['type'],
    amountMinor = Number(record.booking.totalMinor),
  ) =>
    use(ReceivePaymentEventUseCase).process({
      provider: 'sandbox',
      id: `evt_${randomUUID()}`,
      type,
      providerReference: record.intent!.providerReference,
      amountMinor,
      currency: record.booking.currency,
      occurredAt: harness.clock.now(),
    });

  const bookingRow = async (bookingId: string) => {
    const [row] = await query<
      Array<{
        status: string;
        payment_state: string;
        total_minor: string;
        paid_minor: string;
        refunded_minor: string;
        version: number;
        cancelled_by: string | null;
        cancelled_on: string | null;
      }>
    >(
      `SELECT status, payment_state, total_minor::text, paid_minor::text, refunded_minor::text,
              version, cancelled_by, cancelled_on::text
         FROM bookings WHERE id = $1`,
      [bookingId],
    );
    return row!;
  };
  const events = async (bookingId: string) =>
    (await use(ListBookingEventsUseCase).execute(guest, bookingId, {})).items.map((event) => [
      event.bookingVersion,
      event.type,
      event.actor,
    ]);
  const refunds = (bookingId: string) =>
    query<Array<{ amount_minor: string; status: string; event_type: string }>>(
      `SELECT r.amount_minor::text, r.status, e.type AS event_type
         FROM refunds r JOIN booking_events e ON e.id = r.booking_event_id
        WHERE r.booking_id = $1 ORDER BY r.created_at`,
      [bookingId],
    );
  const reconciliation = () =>
    query<Array<{ reason: string; booking_id: string | null; amount_minor: string | null }>>(
      `SELECT reason, booking_id, amount_minor::text FROM reconciliation_items ORDER BY created_at, id`,
    );
  const allocationOf = async (holdId: string) => {
    const [row] = await query<Array<{ status: string; booking_id: string | null }>>(
      `SELECT status, booking_id FROM inventory_allocations WHERE hold_id = $1`,
      [holdId],
    );
    return row;
  };
  const cancel = (who: UserSubject, record: BookingRecord, expectedVersion: number) =>
    use(CancelBookingUseCase).execute(who, record.booking.id, {
      expectedVersion,
      reason: 'Plans changed.',
    });

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    harness = await bootApplication(STAY_START, { guestPayments: true });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    guest = await world.guest.subject();
    owner = await world.owner.subject();
    agent = await world.agent.subject();
  });

  describe('quotes and holds (BOOK-001 to BOOK-015)', () => {
    it('prices a stay on the server, sets nothing aside, and lapses (BOOK-001 to BOOK-004)', async () => {
      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(13));
      expect(quote.snapshot).toMatchObject({
        currency: 'GHS',
        arrival: day(10),
        departure: day(13),
        guests: 2,
        timeZone: 'Africa/Accra',
        total: { amountMinor: threeNights, currency: 'GHS' },
      });
      expect(quote.snapshot.lines.reduce((sum, line) => sum + line.amount.amountMinor, 0)).toBe(
        quote.snapshot.total.amountMinor,
      );
      expect(quote.expiresAt.getTime() - harness.clock.nowMs()).toBe(
        harness.config.domain.quoteTtlSeconds * 1000,
      );
      // A quote holds no inventory.
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      expect(await use(GetQuoteUseCase).execute(guest, quote.id)).toMatchObject({ id: quote.id });
      await expect(use(GetQuoteUseCase).execute(owner, quote.id)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });

      harness.clock.advanceSeconds(harness.config.domain.quoteTtlSeconds);
      await expect(use(CreateHoldUseCase).execute(guest, quote.id)).rejects.toMatchObject({
        code: ErrorCode.QUOTE_EXPIRED,
      });
    });

    it('holds the nights for a fixed time, once per quote, and no more than three holds at once (BOOK-009 to BOOK-014)', async () => {
      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(12));
      const hold = await use(CreateHoldUseCase).execute(guest, quote.id);
      expect(hold).toMatchObject({ status: HoldStatus.Active, arrivalDate: day(10) });
      expect(hold.expiresAt.getTime() - harness.clock.nowMs()).toBe(
        harness.config.domain.holdTtlSeconds * 1000,
      );
      expect([...(await claimedByDate(harness, world.dwellingUnitId))]).toEqual([
        [day(10), 1],
        [day(11), 1],
      ]);
      await expect(use(CreateHoldUseCase).execute(guest, quote.id)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });

      await holdStay(harness, guest, world.listingId, day(20), day(22));
      await holdStay(harness, guest, world.listingId, day(30), day(32));
      await expect(
        holdStay(harness, guest, world.listingId, day(40), day(42)),
      ).rejects.toMatchObject({ code: ErrorCode.HOLD_LIMIT_REACHED });

      // Someone else's hold is not theirs to see or let go.
      const other = await (await person(harness, 'other@stay.test')).subject();
      await expect(use(GetHoldUseCase).execute(other, hold.id)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      await expect(use(ReleaseHoldUseCase).execute(other, hold.id)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });

      // Letting one go gives its nights back at once, and makes room for another.
      await use(ReleaseHoldUseCase).execute(guest, hold.id);
      expect(await use(GetHoldUseCase).execute(guest, hold.id)).toMatchObject({
        status: HoldStatus.Released,
      });
      expect((await claimedByDate(harness, world.dwellingUnitId)).has(day(10))).toBe(false);
      await expect(use(ReleaseHoldUseCase).execute(guest, hold.id)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      await holdStay(harness, guest, world.listingId, day(40), day(42));

      // A lapsed hold stops counting towards the limit.
      harness.clock.advanceSeconds(harness.config.domain.holdTtlSeconds);
      await holdStay(harness, guest, world.listingId, day(50), day(52));
    });

    it('lets a hold a booking waits on end only through the booking (BOOK-015)', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(10), day(13));
      const record = await bookHold(harness, guest, hold.id);
      await expect(use(ReleaseHoldUseCase).execute(guest, hold.id)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });

      await cancel(guest, record, 1);
      expect(await use(GetHoldUseCase).execute(guest, hold.id)).toMatchObject({
        status: HoldStatus.Released,
      });
      expect(await allocationOf(hold.id)).toMatchObject({ status: 'released' });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.CancelledByGuest,
        payment_state: PaymentState.NotTaken,
        refunded_minor: '0',
      });
      expect(await refunds(record.booking.id)).toEqual([]);
    });

    // Until ADR-0010 this proved that a hold and a booking were refused with
    // payments off. A hold and a booking no longer take money: with payments
    // off, a hold is taken and the booking is a free request (BOOK-043). What
    // still needs payments, and guest payments, is the checkout itself.
    it('holds, and books as a free request, while payments are switched off (FEATURE_PAYMENTS, ADR-0010)', async () => {
      const off: AppConfig = {
        ...harness.config,
        features: { ...harness.config.features, payments: false },
      };
      // A hold reads no switch: only the booking is built with payments off.
      const holds = new CreateHoldUseCase(
        harness.dataSource,
        harness.clock,
        use(AuthorizationService),
        use(ListingDirectory),
        use(StayUnits),
        use(StayCheck),
        use(Allocations),
        use(LapsedClaims),
        use(PlatformSettings),
      );
      const bookings = new CreateBookingUseCase(
        harness.dataSource,
        harness.clock,
        off,
        use(SandboxPaymentGateway),
        use(AuthorizationService),
        use(AuditService),
        use(ListingDirectory),
        use(StayUnits),
        use(Allocations),
        use(ReservationNotices),
        use(BookingRecords),
        use(PlatformSettings),
      );
      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(13));
      const hold = await holds.execute(guest, quote.id);
      expect(hold.status).toBe(HoldStatus.Active);
      const record = await bookings.execute(guest, { holdId: asUuid(hold.id) });
      expect(record.intent).toBeNull();
      expect(record.booking).toMatchObject({
        status: BookingStatus.Requested,
        paymentState: PaymentState.NotTaken,
        collection: PaymentCollection.OffPlatform,
      });
      expect(await query(`SELECT 1 FROM payment_intents`)).toEqual([]);
    });
  });

  describe('bookings and payments (BOOK-016 to BOOK-025, RATE-030)', () => {
    it('waits for its payment, and is confirmed by a verified payment and nothing else (BOOK-019 to BOOK-023)', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(10), day(13));
      const record = await bookHold(harness, guest, hold.id);
      expect(record.booking).toMatchObject({
        status: BookingStatus.PendingPayment,
        paymentState: PaymentState.AwaitingPayment,
        organizationId: world.agency,
        hostOrganizationId: world.ownerOrganization,
        totalMinor: String(threeNights),
        version: 1,
      });
      expect(record.booking.reference).toMatch(REFERENCE);
      expect(record.intent).toMatchObject({
        provider: 'sandbox',
        amountMinor: String(threeNights),
        currency: 'GHS',
      });
      // One booking per hold.
      await expect(bookHold(harness, guest, hold.id)).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });

      // Processing is recorded; it confirms nothing.
      expect(await paySandbox(harness, guest, record, 'processing')).toMatchObject({
        outcome: 'recorded',
        duplicate: false,
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.PendingPayment,
        payment_state: PaymentState.Processing,
        version: 2,
      });

      expect(await paySandbox(harness, guest, record)).toMatchObject({ outcome: 'confirmed' });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Confirmed,
        payment_state: PaymentState.Paid,
        paid_minor: String(threeNights),
        version: 3,
      });
      expect(await use(GetHoldUseCase).execute(guest, hold.id)).toMatchObject({
        status: HoldStatus.Converted,
      });
      expect(await allocationOf(hold.id)).toEqual({
        status: 'booked',
        booking_id: record.booking.id,
      });
      // The same delivery again changes nothing.
      expect(await paySandbox(harness, guest, record)).toMatchObject({
        outcome: 'confirmed',
        duplicate: true,
      });
      expect((await bookingRow(record.booking.id)).version).toBe(3);

      // BOOK-025: every transition, in order, by whom. A payment state change is not one.
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [3, BookingEventType.Confirmed, BookingActor.PaymentProvider],
      ]);
    });

    it('is seen by its guest, both organizations and the platform’s staff, and by nobody else', async () => {
      const record = await confirmedStay(harness, guest, world.listingId, day(10), day(13));
      const finance = await (await financeOf(harness)).subject();
      for (const who of [guest, owner, agent, finance]) {
        expect(await use(GetBookingUseCase).execute(who, record.booking.id)).toMatchObject({
          booking: { id: record.booking.id, status: BookingStatus.Confirmed },
        });
      }
      const stranger = await (await person(harness, 'stranger@stay.test')).subject();
      for (const attempt of [
        () => use(GetBookingUseCase).execute(stranger, record.booking.id),
        () => use(ListBookingEventsUseCase).execute(stranger, record.booking.id, {}),
        () => use(GetReceiptUseCase).execute(stranger, record.booking.id),
        () => use(GetCancellationTermsUseCase).execute(stranger, record.booking.id),
        () => cancel(stranger, record, 2),
      ]) {
        await expect(attempt()).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      }

      const ids = (page: { items: readonly BookingRecord[] }) =>
        page.items.map((item) => item.booking.id);
      expect(ids(await use(ListMyBookingsUseCase).execute(guest, {}))).toEqual([record.booking.id]);
      expect(ids(await use(ListMyBookingsUseCase).execute(stranger, {}))).toEqual([]);
      for (const [who, organizationId] of [
        [owner, world.ownerOrganization],
        [agent, world.agency],
      ] as const) {
        expect(
          ids(await use(ListOrganizationBookingsUseCase).execute(who, organizationId, {})),
        ).toEqual([record.booking.id]);
      }
      await expect(
        use(ListOrganizationBookingsUseCase).execute(agent, world.ownerOrganization, {}),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('stays waiting after a failed payment, and confirms when a payment then succeeds', async () => {
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      expect(await paySandbox(harness, guest, record, 'failed')).toMatchObject({
        outcome: 'recorded',
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.PendingPayment,
        payment_state: PaymentState.Failed,
      });
      expect(await paySandbox(harness, guest, record)).toMatchObject({ outcome: 'confirmed' });
    });

    it('confirms nothing on a payment for another amount, and sends it to reconciliation', async () => {
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      expect(await deliver(record, 'payment.succeeded', 1_00)).toMatchObject({
        outcome: 'reconciliation',
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.PendingPayment,
        paid_minor: '0',
      });
      expect(await reconciliation()).toEqual([
        {
          reason: ReconciliationReason.AmountMismatch,
          booking_id: record.booking.id,
          amount_minor: '100',
        },
      ]);
      // The right amount, while the hold still holds, confirms it.
      expect(await deliver(record, 'payment.succeeded')).toMatchObject({ outcome: 'confirmed' });
    });

    it('refuses an event whose signature does not verify, and reads nothing from it (BOOK-019)', async () => {
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      const body = Buffer.from(
        JSON.stringify({
          id: 'evt_forged',
          type: 'payment.succeeded',
          providerReference: record.intent!.providerReference,
          amount: { amountMinor: threeNights, currency: 'GHS' },
          occurredAt: harness.clock.now().toISOString(),
        }),
      );
      const receive = use(PaymentInbox);
      for (const signature of [undefined, 'not-a-signature', 'a'.repeat(64)]) {
        await expect(receive.accept(body, signature)).rejects.toMatchObject({
          code: ErrorCode.WEBHOOK_SIGNATURE_INVALID,
        });
      }
      // Signed over other bytes: still refused.
      const gateway = use(SandboxPaymentGateway);
      await expect(
        receive.accept(body, gateway.sign(Buffer.from(`${body.toString()} `))),
      ).rejects.toMatchObject({ code: ErrorCode.WEBHOOK_SIGNATURE_INVALID });
      // Signed, but not an event.
      const junk = Buffer.from('{"hello":"world"}');
      await expect(receive.accept(junk, gateway.sign(junk))).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      expect(await query(`SELECT 1 FROM payment_events`)).toEqual([]);
      expect((await bookingRow(record.booking.id)).status).toBe(BookingStatus.PendingPayment);

      // Signed over exactly these bytes, it is applied.
      const accepted = await receive.accept(body, gateway.sign(body));
      expect(await use(ReceivePaymentEventUseCase).processInbox(accepted.inboxId)).toMatchObject({
        outcome: 'confirmed',
      });
    });

    it('re-checks restrictions at confirmation: a stay that now breaks one is cancelled and its money reconciled (RATE-030)', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(30), day(32));
      const record = await bookHold(harness, guest, hold.id);
      await use(UpdateAvailabilityUseCase).execute(owner, world.dwellingUnitId, {
        from: asIsoDate(day(30)),
        until: asIsoDate(day(31)),
        open: true,
        minStay: 3,
        maxStay: null,
        closedToArrival: false,
        closedToDeparture: false,
      });
      const twoNights = 2 * NIGHTLY + CLEANING;
      expect(await paySandbox(harness, guest, record)).toMatchObject({
        outcome: 'reconciliation',
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.CancelledByPlatform,
        cancelled_by: BookingActor.System,
        payment_state: PaymentState.Paid,
        paid_minor: String(twoNights),
        refunded_minor: '0',
      });
      expect(await allocationOf(hold.id)).toMatchObject({ status: 'released' });
      expect(await reconciliation()).toEqual([
        {
          reason: ReconciliationReason.RestrictionFailedAtConfirmation,
          booking_id: record.booking.id,
          amount_minor: String(twoNights),
        },
      ]);
      // Nothing is refunded automatically: finance settles it from reconciliation.
      expect(await refunds(record.booking.id)).toEqual([]);
    });

    it('refuses to book a hold that has lapsed (BOOK-012)', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(10), day(13));
      harness.clock.advanceSeconds(harness.config.domain.holdTtlSeconds);
      await expect(bookHold(harness, guest, hold.id)).rejects.toMatchObject({
        code: ErrorCode.HOLD_EXPIRED,
      });
    });
  });

  describe('cancellations (BOOK-033 to BOOK-041)', () => {
    it('refunds the guest by the tiers the booking captured, on the property’s dates, and gives the nights back at once (BOOK-034 to BOOK-036, BOOK-038)', async () => {
      const [arrival, departure] = [day(20), day(23)];
      const record = await confirmedStay(harness, guest, world.listingId, arrival, departure);
      // The host makes the policy stricter afterwards: this booking keeps what it agreed to.
      await use(AddCancellationPolicyVersionUseCase).execute(owner, world.policyId, {
        text: 'Nothing is refunded.',
        tiers: [{ daysBeforeArrival: 0, refundPercent: 0 }],
      });

      const terms = async () =>
        (await use(GetCancellationTermsUseCase).execute(guest, record.booking.id)).terms;
      expect(await terms()).toMatchObject({
        localDate: day(0),
        daysBeforeArrival: 20,
        tier: { daysBeforeArrival: 14, refundPercent: 100 },
        refundableMinor: threeNights,
        retainedMinor: 0,
        override: null,
        deadlines: [
          { tier: { daysBeforeArrival: 14, refundPercent: 100 }, lastDay: day(6) },
          { tier: { daysBeforeArrival: 3, refundPercent: 50 }, lastDay: day(17) },
        ],
      });

      harness.clock.advanceSeconds(10 * DAY_SECONDS);
      expect(await terms()).toMatchObject({
        daysBeforeArrival: 10,
        tier: { daysBeforeArrival: 3, refundPercent: 50 },
        refundableMinor: threeNights / 2,
        retainedMinor: threeNights / 2,
      });

      await expect(cancel(guest, record, 1)).rejects.toMatchObject({
        code: ErrorCode.STALE_VERSION,
      });
      const cancelled = await cancel(guest, record, 2);
      expect(cancelled.booking).toMatchObject({
        status: BookingStatus.CancelledByGuest,
        cancelledBy: BookingActor.Guest,
        cancelledOn: day(0),
        refundedMinor: String(threeNights / 2),
        version: 3,
      });
      expect(cancelled.cancellationRefundMinor).toBe(threeNights / 2);
      expect(await refunds(record.booking.id)).toEqual([
        {
          amount_minor: String(threeNights / 2),
          status: RefundStatus.Requested,
          event_type: BookingEventType.Cancelled,
        },
      ]);
      // BOOK-036: the nights are back now, not when the refund settles.
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      const next = await (await person(harness, 'next@stay.test')).subject();
      await holdStay(harness, next, world.listingId, arrival, departure);
      await expect(cancel(guest, record, 3)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [2, BookingEventType.Confirmed, BookingActor.PaymentProvider],
        [3, BookingEventType.Cancelled, BookingActor.Guest],
      ]);
    });

    it('refunds everything when the host cancels, whatever the policy says (BOOK-037)', async () => {
      // Five days out the guest would get half back.
      const record = await confirmedStay(harness, guest, world.listingId, day(5), day(8));
      expect(
        (await use(GetCancellationTermsUseCase).execute(guest, record.booking.id)).terms,
      ).toMatchObject({ refundableMinor: threeNights / 2 });
      expect(
        (await use(GetCancellationTermsUseCase).execute(owner, record.booking.id)).terms,
      ).toMatchObject({ refundableMinor: threeNights, override: expect.stringMatching(/host/) });

      const cancelled = await cancel(owner, record, 2);
      expect(cancelled.booking).toMatchObject({
        status: BookingStatus.CancelledByHost,
        cancelledBy: BookingActor.Organization,
        refundedMinor: String(threeNights),
      });
      expect(await refunds(record.booking.id)).toEqual([
        expect.objectContaining({ amount_minor: String(threeNights) }),
      ]);
    });

    it('does not let a guest cancel a stay that is over (BOOK-039)', async () => {
      const record = await confirmedStay(harness, guest, world.listingId, day(1), day(3));
      harness.clock.advanceSeconds(3 * DAY_SECONDS);
      await expect(cancel(guest, record, 2)).rejects.toMatchObject({
        code: ErrorCode.CANCELLATION_NOT_PERMITTED,
      });
    });

    it('refunds nothing against a payment still processing, and sends it to reconciliation (BOOK-041)', async () => {
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      await paySandbox(harness, guest, record, 'processing');
      const cancelled = await cancel(guest, record, 2);
      expect(cancelled.booking).toMatchObject({
        status: BookingStatus.CancelledByGuest,
        paymentState: PaymentState.Processing,
        refundedMinor: '0',
      });
      expect(await refunds(record.booking.id)).toEqual([]);
      // The money lands after all, a moment later: it is reconciled, never turned into a stay.
      harness.clock.advanceSeconds(1);
      expect(await paySandbox(harness, guest, record)).toMatchObject({
        outcome: 'reconciliation',
      });
      expect((await reconciliation()).map((item) => item.reason)).toEqual([
        ReconciliationReason.CancelledWithUncertainPayment,
        ReconciliationReason.PaymentForEndedBooking,
      ]);
      expect((await bookingRow(record.booking.id)).status).toBe(BookingStatus.CancelledByGuest);
    });
  });

  describe('amendments (BOOK-030 to BOOK-032)', () => {
    it('moves a confirmed stay to cheaper dates and refunds the difference by the captured policy', async () => {
      const fourNights = 4 * NIGHTLY + CLEANING;
      const record = await confirmedStay(harness, guest, world.listingId, day(20), day(24));
      await use(AddCancellationPolicyVersionUseCase).execute(owner, world.policyId, {
        text: 'Nothing is refunded.',
        tiers: [{ daysBeforeArrival: 0, refundPercent: 0 }],
      });
      const amend = (who: UserSubject, version: number, arrival: number, departure: number) =>
        use(AmendBookingUseCase).execute(who, record.booking.id, {
          expectedVersion: version,
          arrival: asIsoDate(day(arrival)),
          departure: asIsoDate(day(departure)),
        });

      await expect(amend(guest, 2, 20, 24)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      await expect(amend(owner, 2, 20, 23)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      // A longer stay costs more than was paid: not until payments can take the difference.
      await expect(amend(guest, 2, 20, 25)).rejects.toMatchObject({
        code: ErrorCode.AMENDMENT_REQUIRES_PAYMENT,
      });

      const amended = await amend(guest, 2, 20, 23);
      expect(amended.booking).toMatchObject({
        status: BookingStatus.Confirmed,
        arrivalDate: day(20),
        departureDate: day(23),
        totalMinor: String(threeNights),
        paidMinor: String(fourNights),
        refundedMinor: String(fourNights - threeNights),
        version: 3,
      });
      // Priced as new dates, under the policy the booking captured.
      expect(amended.booking.priceSnapshot.nights).toHaveLength(3);
      expect(amended.booking.priceSnapshot.cancellationPolicy.version).toBe(1);
      expect(await refunds(record.booking.id)).toEqual([
        {
          amount_minor: String(fourNights - threeNights),
          status: RefundStatus.Requested,
          event_type: BookingEventType.Amended,
        },
      ]);
      expect([...(await claimedByDate(harness, world.dwellingUnitId)).keys()]).toEqual([
        day(20),
        day(21),
        day(22),
      ]);

      // Once the arrival date comes, the dates are the front desk's to record, not to move.
      harness.clock.advanceSeconds(20 * DAY_SECONDS);
      await expect(amend(guest, 3, 25, 27)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
    });
  });

  describe('the stay (BOOK-024, BOOK-027)', () => {
    it('is recorded by a front desk of either organization, never before the arrival date', async () => {
      const stay = await confirmedStay(harness, guest, world.listingId, day(2), day(4));
      const missed = await confirmedStay(harness, guest, world.listingId, day(5), day(7));
      const record = (
        who: UserSubject,
        booking: BookingRecord,
        version: number,
        status: StayProgress,
      ) =>
        use(RecordStayProgressUseCase).execute(who, booking.booking.id, {
          expectedVersion: version,
          status,
        });

      await expect(record(owner, stay, 2, StayProgress.InStay)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
      await expect(record(owner, stay, 2, StayProgress.Completed)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
      await expect(record(guest, stay, 2, StayProgress.InStay)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });

      harness.clock.advanceSeconds(2 * DAY_SECONDS);
      expect((await record(owner, stay, 2, StayProgress.InStay)).booking.status).toBe(
        BookingStatus.InStay,
      );
      // A stay under way is not the guest's to cancel or move.
      await expect(cancel(guest, stay, 3)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
      expect((await record(agent, stay, 3, StayProgress.Completed)).booking.status).toBe(
        BookingStatus.Completed,
      );
      expect(await events(stay.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [2, BookingEventType.Confirmed, BookingActor.PaymentProvider],
        [3, BookingEventType.StayStarted, BookingActor.Organization],
        [4, BookingEventType.StayCompleted, BookingActor.Organization],
      ]);

      harness.clock.advanceSeconds(3 * DAY_SECONDS);
      expect((await record(owner, missed, 2, StayProgress.NoShow)).booking.status).toBe(
        BookingStatus.NoShow,
      );
    });
  });

  /**
   * The guarantees the use-cases rely on, tried straight against the tables,
   * past every use-case: a bug or a hand-written statement meets the same
   * refusal a request would.
   */
  describe('what the database refuses (RATE-031, BOOK-007, BOOK-021, BOOK-024, BOOK-025)', () => {
    const refusal = async (sql: string, parameters: unknown[]) => {
      try {
        await query(sql, parameters);
      } catch (error) {
        return (error as { driverError?: { code?: string; message?: string } }).driverError;
      }
      throw new Error(`Expected the database to refuse: ${sql}`);
    };

    it('keeps a quote’s price and a policy’s wording as they were given (RATE-031, BOOK-007)', async () => {
      const quote = await quoteStay(harness, guest, world.listingId, day(10), day(13));

      for (const [sql, parameters] of [
        [`UPDATE stay_quotes SET total_minor = 1 WHERE id = $1`, [quote.id]],
        [
          `UPDATE stay_quotes SET snapshot = jsonb_set(snapshot, '{total,amountMinor}', '1') WHERE id = $1`,
          [quote.id],
        ],
        [`DELETE FROM stay_quotes WHERE id = $1`, [quote.id]],
        [
          `UPDATE cancellation_policies SET wording = 'Rewritten.' WHERE id = $1`,
          [quote.cancellationPolicyId],
        ],
        [`DELETE FROM cancellation_policies WHERE id = $1`, [quote.cancellationPolicyId]],
      ] as const) {
        expect(await refusal(sql, [...parameters])).toMatchObject({ code: '0A000' });
      }
      const [after] = await query<Array<{ total: string }>>(
        `SELECT total_minor::text AS total FROM stay_quotes WHERE id = $1`,
        [quote.id],
      );
      expect(after!.total).toBe(quote.totalMinor);
    });

    it('refuses every move the state machine does not have, and every write that is not exactly the next version (BOOK-024, BOOK-025)', async () => {
      const waiting = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(20), day(22))).id,
      );
      const confirmed = await confirmedStay(harness, guest, world.listingId, day(10), day(13));
      const ended = await confirmedStay(harness, guest, world.listingId, day(30), day(32));
      await cancel(guest, ended, 2);
      const before = await query(`SELECT id, status, version FROM bookings ORDER BY id`, []);

      const move = (id: string, status: string, versionStep = 1) =>
        refusal(
          `UPDATE bookings SET status = $2, version = version + $3, updated_at = now() WHERE id = $1`,
          [id, status, versionStep],
        );
      // Moves the machine does not have.
      expect(await move(waiting.booking.id, BookingStatus.InStay)).toMatchObject({
        code: '0A000',
        message: expect.stringContaining('does not move from pending_payment to in_stay'),
      });
      expect(await move(confirmed.booking.id, BookingStatus.PendingPayment)).toMatchObject({
        code: '0A000',
        message: expect.stringContaining('does not move from confirmed to pending_payment'),
      });
      expect(await move(confirmed.booking.id, BookingStatus.Completed)).toMatchObject({
        code: '0A000',
      });
      // An ended booking stays as it ended.
      expect(await move(ended.booking.id, BookingStatus.Confirmed)).toMatchObject({
        code: '0A000',
        message: expect.stringContaining('stays as it ended'),
      });
      // A write that skips a version, or repeats one, is a stale or a forged write.
      for (const step of [0, 2]) {
        expect(await move(confirmed.booking.id, BookingStatus.InStay, step)).toMatchObject({
          code: '0A000',
          message: expect.stringContaining('exactly one version'),
        });
      }
      // Two writers of one version cannot both record their event.
      expect(
        await refusal(
          `INSERT INTO booking_events (id, booking_id, booking_version, type, from_status, to_status,
                                       actor, actor_user_id, reason, details, occurred_at)
           VALUES ($1, $2, 2, 'confirmed', 'pending_payment', 'confirmed', 'system', NULL,
                   'A second writer of version 2.', '{}', now())`,
          [randomUUID(), confirmed.booking.id],
        ),
      ).toMatchObject({ code: '23505' });
      expect(await refusal(`DELETE FROM bookings WHERE id = $1`, [ended.booking.id])).toMatchObject(
        { code: '0A000' },
      );

      expect(await query(`SELECT id, status, version FROM bookings ORDER BY id`, [])).toEqual(
        before,
      );
    });

    it('turns the hold’s allocation into the booking’s in place: the same row, never released, the nights never given back (BOOK-021)', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(10), day(13));
      const record = await bookHold(harness, guest, hold.id);
      const allocationRows = () =>
        query<
          Array<{ id: string; status: string; booking_id: string | null; released_at: Date | null }>
        >(
          `SELECT id, status, booking_id, released_at FROM inventory_allocations WHERE unit_id = $1`,
          [world.dwellingUnitId],
        );
      const nightsLeft = async () =>
        (
          await query<Array<{ available: number }>>(
            `SELECT available_count AS available FROM availability_days
              WHERE unit_id = $1 AND date >= $2 AND date < $3 ORDER BY date`,
            [world.dwellingUnitId, day(10), day(13)],
          )
        ).map((row) => row.available);
      const [held] = await allocationRows();
      expect(held).toMatchObject({ status: 'held', booking_id: null, released_at: null });
      expect(await nightsLeft()).toEqual([0, 0, 0]);

      expect(await paySandbox(harness, guest, record)).toMatchObject({ outcome: 'confirmed' });

      // One row, the same row: converted by a single UPDATE in the confirming
      // transaction. A release would have set released_at and given the nights
      // back; neither happened, so no other transaction could ever see them free.
      expect(await allocationRows()).toEqual([
        { id: held!.id, status: 'booked', booking_id: record.booking.id, released_at: null },
      ]);
      expect(await nightsLeft()).toEqual([0, 0, 0]);
      // And a booked allocation is never held again.
      expect(
        await refusal(`UPDATE inventory_allocations SET status = 'held' WHERE id = $1`, [held!.id]),
      ).toMatchObject({ code: '0A000' });
    });
  });

  describe('records (RATE-033, BOOK-042)', () => {
    it('rebuilds a receipt from the booking’s snapshot alone, whatever changes after (RATE-033)', async () => {
      const record = await confirmedStay(harness, guest, world.listingId, day(10), day(13));
      const before = await use(GetReceiptUseCase).execute(guest, record.booking.id);
      await use(UpdateRatePlanUseCase).execute(owner, world.ratePlanId, {
        expectedVersion: 1,
        baseAmountMinor: 900_00,
        charges: [],
      });
      await use(AddCancellationPolicyVersionUseCase).execute(owner, world.policyId, {
        text: 'Nothing is refunded.',
        tiers: [{ daysBeforeArrival: 0, refundPercent: 0 }],
      });
      const after = await use(GetReceiptUseCase).execute(guest, record.booking.id);
      expect(after.booking.priceSnapshot).toEqual(before.booking.priceSnapshot);
      expect(after.figures).toEqual(before.figures);
      expect(after.booking.priceSnapshot.total).toEqual({
        amountMinor: threeNights,
        currency: asCurrencyCode('GHS'),
      });
    });

    it('lets only finance staff read reconciliation', async () => {
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      await deliver(record, 'payment.succeeded', 1_00);
      const finance = await (await financeOf(harness)).subject();
      const page = await use(ListReconciliationItemsUseCase).execute(finance, {});
      expect(page.items).toEqual([
        expect.objectContaining({
          reason: ReconciliationReason.AmountMismatch,
          bookingId: record.booking.id,
          amountMinor: '100',
          currency: 'GHS',
        }),
      ]);
      for (const who of [guest, owner, agent]) {
        await expect(use(ListReconciliationItemsUseCase).execute(who, {})).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      }
    });
  });

  describe('around the booking (PROP-037, LEAD-001, INV-D4, ORG-023)', () => {
    it('gives the guest the precise address once the stay is confirmed, and not before or after cancelling (PROP-037)', async () => {
      const release = () => use(ReleasePreciseAddressUseCase).execute(guest, world.listingId);
      const record = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(10), day(13))).id,
      );
      await expect(release()).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await paySandbox(harness, guest, record);
      expect(await release()).toMatchObject({
        ground: { type: AddressReleaseGround.ConfirmedBooking, id: record.booking.id },
      });
      await cancel(guest, record, 2);
      await expect(release()).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('keeps a confirmed stay, its nights and its address when the organization that listed it is suspended (INV-D4)', async () => {
      const record = await confirmedStay(harness, guest, world.listingId, day(10), day(13));
      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Investigation',
      );
      await harness.deliverOutbox();

      // The listing leaves the public...
      expect(await query(`SELECT status FROM listings WHERE id = $1`, [world.listingId])).toEqual([
        { status: ListingStatus.Withdrawn },
      ]);
      // ...and the stay it sold does not: still confirmed, paid, its nights its own.
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Confirmed,
        payment_state: PaymentState.Paid,
        version: 2,
      });
      expect([...(await claimedByDate(harness, world.dwellingUnitId))]).toEqual([
        [day(10), 1],
        [day(11), 1],
        [day(12), 1],
      ]);
      // The guest still reads it, has its receipt, and can find the door.
      expect(await use(GetBookingUseCase).execute(guest, record.booking.id)).toMatchObject({
        booking: { status: BookingStatus.Confirmed },
      });
      expect(
        (await use(GetReceiptUseCase).execute(guest, record.booking.id)).booking.priceSnapshot
          .total,
      ).toEqual({ amountMinor: threeNights, currency: asCurrencyCode('GHS') });
      expect(await use(ReleasePreciseAddressUseCase).execute(guest, world.listingId)).toMatchObject(
        { ground: { type: AddressReleaseGround.ConfirmedBooking, id: record.booking.id } },
      );
    });

    it('keeps a confirmed stay, and confirms one whose payment was under way, when the mandate it was sold under is revoked (ORG-023)', async () => {
      const confirmed = await confirmedStay(harness, guest, world.listingId, day(10), day(13));
      const waiting = await bookHold(
        harness,
        guest,
        (await holdStay(harness, guest, world.listingId, day(20), day(22))).id,
      );
      await use(RevokeMandateUseCase).execute(owner, world.mandateId, 'The owner is selling up.');
      await harness.deliverOutbox();

      expect(await query(`SELECT status FROM listings WHERE id = $1`, [world.listingId])).toEqual([
        { status: ListingStatus.Withdrawn },
      ]);
      expect(await bookingRow(confirmed.booking.id)).toMatchObject({
        status: BookingStatus.Confirmed,
        version: 2,
      });
      // The payment the guest had already started still lands.
      expect(await paySandbox(harness, guest, waiting)).toMatchObject({ outcome: 'confirmed' });
      expect(await bookingRow(waiting.booking.id)).toMatchObject({
        status: BookingStatus.Confirmed,
        payment_state: PaymentState.Paid,
      });
      expect([...(await claimedByDate(harness, world.dwellingUnitId)).keys()]).toEqual([
        day(10),
        day(11),
        day(12),
        day(20),
        day(21),
      ]);
    });

    it('takes no enquiry on a short stay: it is booked, never enquired about (LEAD-001)', async () => {
      await expect(enquire(harness, guest, world.listingId)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ field: 'listingId', rule: 'enquiryIntent' }],
      });
    });
  });
});
