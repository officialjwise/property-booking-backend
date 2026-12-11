import type { Type } from '@nestjs/common';
import {
  AddressReleaseGround,
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  PaymentCollection,
  PaymentState,
  PayoutMethod,
  PlatformRole,
  ReservationDecision,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { presentBooking } from '../../src/modules/bookings/api/presenters';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
  GetCancellationTermsUseCase,
} from '../../src/modules/bookings/application/booking-changes.use-cases';
import {
  GetBookingUseCase,
  ListBookingEventsUseCase,
  type BookingRecord,
} from '../../src/modules/bookings/application/booking.use-cases';
import { CompleteSandboxPaymentUseCase } from '../../src/modules/bookings/application/payment.use-cases';
import { ReservationExpiryJob } from '../../src/modules/bookings/application/reservation-expiry.job';
import { DecideReservationUseCase } from '../../src/modules/bookings/application/reservation.use-cases';
import { ReleasePreciseAddressUseCase } from '../../src/modules/listings/application/public-listings';
import {
  GetPayoutBeneficiaryUseCase,
  SetPayoutBeneficiaryUseCase,
} from '../../src/modules/payouts/application/beneficiaries';
import { UpdateAvailabilityUseCase } from '../../src/modules/rates/application/availability.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person, staffPerson } from '../support/organization-flows';
import {
  CLEANING,
  FLEXIBLE_POLICY,
  NIGHTLY,
  STAY_START,
  acceptedStay,
  bookHold,
  claimedByDate,
  decideRequest,
  holdStay,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Free reservations (ADR-0010): a guest books a held stay for nothing, the
 * listing organization accepts or declines it within a deadline, and an
 * unanswered request expires. Every transition of that lifecycle, through
 * the use-cases against the real schema, with guest payments off, as they
 * are everywhere outside the dormant specs. INV-A's concurrency proofs for
 * this lifecycle are in `reservation-inventory.spec.ts`.
 *
 * The owner's organization owns the unit (the host); the agency listed it,
 * so the agency's front desk (`agent`) answers its requests.
 */
describe('free reservations (BOOK-043 to BOOK-046, ADR-0010)', () => {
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

  const request = (arrival = 10, departure = 13, who: UserSubject = guest) =>
    requestStay(harness, who, world.listingId, day(arrival), day(departure));
  const accept = (record: BookingRecord, who: UserSubject = agent) =>
    decideRequest(harness, who, record, ReservationDecision.Accept);
  const decline = (record: BookingRecord, reason = 'The house is being repainted that week.') =>
    decideRequest(harness, agent, record, ReservationDecision.Decline, reason);

  const bookingRow = async (bookingId: string) => {
    const [row] = await query<
      Array<{
        status: string;
        payment_state: string;
        collection: string;
        paid_minor: string;
        refunded_minor: string;
        version: number;
        decided_by_user_id: string | null;
        decision_reason: string | null;
      }>
    >(
      `SELECT status, payment_state, collection, paid_minor::text, refunded_minor::text, version,
              decided_by_user_id, decision_reason
         FROM bookings WHERE id = $1`,
      [bookingId],
    );
    return row!;
  };
  const allocationOf = async (bookingId: string) => {
    const [row] = await query<Array<{ status: string }>>(
      `SELECT status FROM inventory_allocations WHERE booking_id = $1`,
      [bookingId],
    );
    return row?.status;
  };
  const events = async (bookingId: string) =>
    (await use(ListBookingEventsUseCase).execute(guest, bookingId, {})).items.map((event) => [
      event.bookingVersion,
      event.type,
      event.actor,
    ]);
  const auditOf = (bookingId: string) =>
    query<Array<{ actor_type: string; actor_id: string | null; metadata: object }>>(
      `SELECT actor_type, actor_id, metadata FROM audit_events
        WHERE action = $1 AND target_type = 'booking' AND target_id = $2
        ORDER BY occurred_at, id`,
      [AuditAction.BookingStateChanged, bookingId],
    );
  const jobRuns = async () => {
    const [row] = await query<Array<{ runs: number }>>(
      `SELECT count(*)::int AS runs FROM job_runs WHERE job = 'stay-reservation-expiry'`,
    );
    return row!.runs;
  };
  const moneyRows = async () => {
    const [row] = await query<Array<{ intents: number; postings: number; refunds: number }>>(
      `SELECT (SELECT count(*)::int FROM payment_intents) AS intents,
              (SELECT count(*)::int FROM ledger_postings) AS postings,
              (SELECT count(*)::int FROM refunds) AS refunds`,
    );
    return row!;
  };
  const templatesTo = (address: string) =>
    harness.mail.messagesTo(address).map((message) => message.template);

  beforeAll(async () => {
    harness = await bootApplication(STAY_START);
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
    await harness.deliverOutbox();
    harness.mail.clear();
  });

  describe('a request (BOOK-043)', () => {
    it('books a held stay for nothing: requested, its nights held, its hold converted, no money anywhere', async () => {
      const hold = await holdStay(harness, guest, world.listingId, day(10), day(13));
      const record = await bookHold(harness, guest, hold.id);

      expect(record.intent).toBeNull();
      expect(record.booking).toMatchObject({
        status: BookingStatus.Requested,
        paymentState: PaymentState.NotTaken,
        collection: PaymentCollection.OffPlatform,
        totalMinor: String(threeNights),
        paidMinor: '0',
        version: 1,
        confirmedAt: null,
        decidedAt: null,
      });
      // RESERVATION_RESPONSE_HOURS, 24 by default.
      expect(harness.config.domain.reservationResponseSeconds).toBe(DAY_SECONDS);
      expect(record.booking.respondBy!.toISOString()).toBe(
        new Date(harness.clock.now().getTime() + DAY_SECONDS * 1000).toISOString(),
      );
      // The policy is still captured, and shown.
      expect(record.booking.priceSnapshot.cancellationPolicy).toMatchObject({
        id: world.policyId,
        text: FLEXIBLE_POLICY.text,
      });
      expect(await allocationOf(record.booking.id)).toBe('booked');
      const [heldRow] = await query<Array<{ status: string }>>(
        `SELECT status FROM stay_holds WHERE id = $1`,
        [hold.id],
      );
      expect(heldRow!.status).toBe(HoldStatus.Converted);
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(3);
      expect(await moneyRows()).toEqual({ intents: 0, postings: 0, refunds: 0 });
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
      ]);
    });

    it('shows the frontend how the stay is paid for and when it will be answered', async () => {
      const record = await request();
      const view = presentBooking(record);

      expect(view.status).toBe(BookingStatus.Requested);
      expect(view.payment).toMatchObject({
        collection: PaymentCollection.OffPlatform,
        state: PaymentState.NotTaken,
        amountDue: { amountMinor: threeNights, currency: 'GHS' },
        providerReference: null,
        provider: null,
      });
      expect(view.reservation).toEqual({
        respondBy: record.booking.respondBy!.toISOString(),
        decidedAt: null,
        declineReason: null,
      });

      const declined = await decline(record, 'Closed for repairs.');
      expect(presentBooking(declined).reservation).toEqual({
        respondBy: record.booking.respondBy!.toISOString(),
        decidedAt: harness.clock.now().toISOString(),
        declineReason: 'Closed for repairs.',
      });
    });

    it('tells the listing organization’s front desk that it has a request to answer (BOOK-046)', async () => {
      const record = await request();
      await harness.deliverOutbox();

      const [message] = harness.mail.messagesTo(world.agent.email);
      expect(message).toMatchObject({ template: 'reservation_requested' });
      expect(message!.text).toContain(record.booking.reference);
      expect(message!.text).toContain(record.booking.respondBy!.toISOString());
      // The host owns the unit but did not list it: the agency answers.
      expect(templatesTo(world.owner.email)).toEqual([]);
      expect(templatesTo(world.guest.email)).toEqual([]);
    });
  });

  describe('an answer (BOOK-044)', () => {
    it('accepts through the listing organization’s front desk: confirmed, versioned, audited, the guest told', async () => {
      const record = await request();
      harness.clock.advanceSeconds(60 * 60);

      const accepted = await accept(record);

      expect(accepted.booking).toMatchObject({
        status: BookingStatus.Confirmed,
        paymentState: PaymentState.NotTaken,
        version: 2,
        decidedByUserId: world.agent.userId,
        decisionReason: null,
      });
      expect(accepted.booking.confirmedAt).toEqual(harness.clock.now());
      expect(accepted.booking.decidedAt).toEqual(harness.clock.now());
      expect(await allocationOf(record.booking.id)).toBe('booked');
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [2, BookingEventType.Accepted, BookingActor.Organization],
      ]);
      expect(await auditOf(record.booking.id)).toEqual([
        {
          actor_type: 'user',
          actor_id: world.agent.userId,
          metadata: { from: 'requested', to: 'confirmed', decision: 'accept' },
        },
      ]);
      await harness.deliverOutbox();
      expect(templatesTo(world.guest.email)).toEqual(['reservation_accepted']);
      expect(await moneyRows()).toEqual({ intents: 0, postings: 0, refunds: 0 });
    });

    it('declines with a reason, gives the nights back at once, and tells the guest why', async () => {
      const record = await request();
      const other = await (await person(harness, 'other@stay.test')).subject();

      const declined = await decline(record, 'The house is being repainted that week.');

      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Declined,
        version: 2,
        decided_by_user_id: world.agent.userId,
        decision_reason: 'The house is being repainted that week.',
        payment_state: PaymentState.NotTaken,
      });
      expect(declined.booking.confirmedAt).toBeNull();
      expect(await allocationOf(record.booking.id)).toBe('released');
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      // The nights can be had again, by anyone.
      expect((await request(10, 13, other)).booking.status).toBe(BookingStatus.Requested);
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [2, BookingEventType.Declined, BookingActor.Organization],
      ]);
      expect(await auditOf(record.booking.id)).toEqual([
        {
          actor_type: 'user',
          actor_id: world.agent.userId,
          metadata: { from: 'requested', to: 'declined', decision: 'decline' },
        },
      ]);
      await harness.deliverOutbox();
      const [message] = harness.mail.messagesTo(world.guest.email);
      expect(message).toMatchObject({ template: 'reservation_declined' });
      expect(message!.text).toContain('The house is being repainted that week.');
    });

    it('wants a reason to decline and none to accept, and changes nothing when either is wrong', async () => {
      const record = await request();

      await expect(
        decideRequest(harness, agent, record, ReservationDecision.Decline),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ field: 'reason', rule: 'required' }],
      });
      await expect(
        decideRequest(harness, agent, record, ReservationDecision.Decline, '   '),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await expect(
        decideRequest(harness, agent, record, ReservationDecision.Accept, 'Welcome!'),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [{ field: 'reason', rule: 'absent' }],
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Requested,
        version: 1,
      });
    });

    it('answers once: a decided request takes no second answer, and a stale one is refused (BOOK-025)', async () => {
      const record = await request();
      await expect(
        use(DecideReservationUseCase).execute(agent, record.booking.id, {
          expectedVersion: 2,
          decision: ReservationDecision.Accept,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });

      const accepted = await accept(record);
      // Against the version read before acceptance: stale.
      await expect(
        decideRequest(harness, agent, record, ReservationDecision.Decline, 'Changed my mind.'),
      ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });
      // Against the current version: there is no request left to answer.
      await expect(
        decideRequest(harness, agent, accepted, ReservationDecision.Decline, 'Changed my mind.'),
      ).rejects.toMatchObject({ code: ErrorCode.BOOKING_STATE_INVALID });

      const other = await request(20, 23);
      const declined = await decline(other);
      await expect(accept(declined)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
      expect(await bookingRow(other.booking.id)).toMatchObject({
        status: BookingStatus.Declined,
        version: 2,
      });
    });

    it('takes an answer only from the listing organization’s front desk', async () => {
      const record = await request();
      const stranger = await (await person(harness, 'stranger@stay.test')).subject();
      const admin = await (
        await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator])
      ).subject();

      // The guest and the host can read the booking, so they are refused openly.
      for (const who of [guest, owner, admin]) {
        await expect(accept(record, who)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
      // Anyone else is not told the booking exists.
      await expect(accept(record, stranger)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Requested,
        version: 1,
      });
    });

    it('re-checks the restrictions at acceptance, and leaves a refused request to be declined (RATE-030)', async () => {
      const record = await request(10, 13);
      await use(UpdateAvailabilityUseCase).execute(owner, world.dwellingUnitId, {
        from: asIsoDate(day(10)),
        until: asIsoDate(day(11)),
        open: true,
        minStay: 5,
        maxStay: null,
        closedToArrival: false,
        closedToDeparture: false,
      });

      await expect(accept(record)).rejects.toMatchObject({
        code: ErrorCode.RESTRICTION_VIOLATED,
      });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Requested,
        version: 1,
      });
      expect(await allocationOf(record.booking.id)).toBe('booked');
      expect((await decline(record)).booking.status).toBe(BookingStatus.Declined);
    });
  });

  describe('a deadline (BOOK-045)', () => {
    it('expires an unanswered request at its deadline and not a second before, by the sweeper', async () => {
      const record = await request();
      const job = use(ReservationExpiryJob);

      harness.clock.advanceSeconds(DAY_SECONDS - 1);
      await job.run();
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Requested,
      });
      expect(await allocationOf(record.booking.id)).toBe('booked');

      harness.clock.advanceSeconds(1);
      await job.run();

      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Expired,
        version: 2,
        decided_by_user_id: null,
      });
      expect(await allocationOf(record.booking.id)).toBe('released');
      expect(await events(record.booking.id)).toEqual([
        [1, BookingEventType.Created, BookingActor.Guest],
        [2, BookingEventType.Expired, BookingActor.System],
      ]);
      expect(await auditOf(record.booking.id)).toEqual([
        { actor_type: 'system', actor_id: null, metadata: { from: 'requested', to: 'expired' } },
      ]);
      expect(await jobRuns()).toBe(2);
      await harness.deliverOutbox();
      expect(templatesTo(world.guest.email)).toEqual(['reservation_expired']);

      // Expired is final.
      const current = await use(GetBookingUseCase).execute(guest, record.booking.id);
      await expect(accept(current)).rejects.toMatchObject({
        code: ErrorCode.BOOKING_STATE_INVALID,
      });
    });

    it('confirms nothing after the deadline: the late answer ends the request itself, the sweeper never having run', async () => {
      const late = await request(10, 13);
      const later = await request(20, 23);
      harness.clock.advanceSeconds(DAY_SECONDS);

      await expect(accept(late)).rejects.toMatchObject({ code: ErrorCode.RESERVATION_EXPIRED });
      await expect(decline(later)).rejects.toMatchObject({
        code: ErrorCode.RESERVATION_EXPIRED,
      });

      // The refusal committed the expiry: each request is over, its nights free.
      for (const record of [late, later]) {
        expect(await bookingRow(record.booking.id)).toMatchObject({
          status: BookingStatus.Expired,
          version: 2,
          decided_by_user_id: null,
          decision_reason: null,
        });
        expect(await allocationOf(record.booking.id)).toBe('released');
      }
      expect((await claimedByDate(harness, world.dwellingUnitId)).size).toBe(0);
      expect(await jobRuns()).toBe(0);
      await harness.deliverOutbox();
      expect(templatesTo(world.guest.email)).toEqual([
        'reservation_expired',
        'reservation_expired',
      ]);
    });

    it('takes the response time from RESERVATION_RESPONSE_HOURS', async () => {
      const shorter = { ...harness.config.domain, reservationResponseSeconds: 2 * 60 * 60 };
      const original = harness.config.domain;
      Object.assign(harness.config, { domain: shorter });
      try {
        const record = await request();
        expect(record.booking.respondBy!.getTime() - harness.clock.now().getTime()).toBe(
          2 * 60 * 60 * 1000,
        );
      } finally {
        Object.assign(harness.config, { domain: original });
      }
    });
  });

  describe('withdrawal and cancellation (BOOK-033 to BOOK-036 on a free reservation)', () => {
    it('lets the guest withdraw a request: nothing refunded, the nights back at once', async () => {
      const record = await request();
      const terms = await use(GetCancellationTermsUseCase).execute(guest, record.booking.id);
      expect(terms.terms).toMatchObject({ refundableMinor: 0 });
      expect(terms.terms.override).toContain('Nothing was paid through the platform');

      const withdrawn = await use(CancelBookingUseCase).execute(guest, record.booking.id, {
        expectedVersion: 1,
        reason: 'Plans changed.',
      });

      expect(withdrawn.booking).toMatchObject({
        status: BookingStatus.CancelledByGuest,
        paymentState: PaymentState.NotTaken,
        refundedMinor: '0',
        version: 2,
      });
      expect(await allocationOf(record.booking.id)).toBe('released');
      expect(await moneyRows()).toEqual({ intents: 0, postings: 0, refunds: 0 });
    });

    it('lets the platform end a request, and has the listing organization decline rather than cancel it', async () => {
      const record = await request();
      const admin = await (
        await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator])
      ).subject();
      for (const who of [agent, owner]) {
        await expect(
          use(CancelBookingUseCase).execute(who, record.booking.id, {
            expectedVersion: 1,
            reason: 'No.',
          }),
        ).rejects.toMatchObject({ code: ErrorCode.BOOKING_STATE_INVALID });
      }

      const ended = await use(CancelBookingUseCase).execute(admin, record.booking.id, {
        expectedVersion: 1,
        reason: 'Reported as fraudulent.',
      });
      expect(ended.booking.status).toBe(BookingStatus.CancelledByPlatform);
      expect(await allocationOf(record.booking.id)).toBe('released');
    });

    it('cancels an accepted reservation under the policy shown, computing and recording no refund', async () => {
      const accepted = await acceptedStay(harness, guest, agent, world.listingId, day(10), day(13));
      const terms = await use(GetCancellationTermsUseCase).execute(guest, accepted.booking.id);
      // Inside the flexible policy's full-refund tier: still nothing, for nothing was paid.
      expect(terms.terms).toMatchObject({ refundableMinor: 0 });
      expect(terms.terms.override).toContain('under the policy shown');

      const cancelled = await use(CancelBookingUseCase).execute(guest, accepted.booking.id, {
        expectedVersion: 2,
        reason: 'Plans changed.',
      });
      expect(cancelled.booking).toMatchObject({
        status: BookingStatus.CancelledByGuest,
        refundedMinor: '0',
        paidMinor: '0',
      });
      expect(cancelled.cancellationRefundMinor).toBeNull();
      expect(await moneyRows()).toEqual({ intents: 0, postings: 0, refunds: 0 });

      const hosted = await acceptedStay(harness, guest, agent, world.listingId, day(20), day(23));
      const byHost = await use(CancelBookingUseCase).execute(owner, hosted.booking.id, {
        expectedVersion: 2,
        reason: 'A pipe burst.',
      });
      expect(byHost.booking).toMatchObject({
        status: BookingStatus.CancelledByHost,
        refundedMinor: '0',
      });
      expect(await moneyRows()).toEqual({ intents: 0, postings: 0, refunds: 0 });
    });

    it('does not let the guest cancel an accepted stay once it is over (BOOK-039)', async () => {
      const accepted = await acceptedStay(harness, guest, agent, world.listingId, day(2), day(4));
      harness.clock.advanceSeconds(4 * DAY_SECONDS);

      await expect(
        use(CancelBookingUseCase).execute(guest, accepted.booking.id, {
          expectedVersion: 2,
          reason: 'Too late.',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.CANCELLATION_NOT_PERMITTED });
      expect(await bookingRow(accepted.booking.id)).toMatchObject({
        status: BookingStatus.Confirmed,
        version: 2,
      });
    });

    it('refuses to amend a free reservation, requested or accepted (BOOK-030)', async () => {
      const requested = await request(10, 13);
      const accepted = await acceptedStay(harness, guest, agent, world.listingId, day(20), day(23));
      for (const [record, version] of [
        [requested, 1],
        [accepted, 2],
      ] as const) {
        await expect(
          use(AmendBookingUseCase).execute(guest, record.booking.id, {
            expectedVersion: version,
            arrival: asIsoDate(day(40)),
            departure: asIsoDate(day(43)),
          }),
        ).rejects.toMatchObject({ code: ErrorCode.BOOKING_STATE_INVALID });
      }
      const rows = await query<Array<{ stay: string }>>(
        `SELECT stay::text AS stay FROM inventory_allocations WHERE status <> 'released' ORDER BY stay`,
      );
      expect(rows).toEqual([
        { stay: `[${day(10)},${day(13)})` },
        { stay: `[${day(20)},${day(23)})` },
      ]);
    });
  });

  describe('around the reservation', () => {
    it('gives the guest the precise address once the request is accepted, and not while requested or after it is declined (PROP-037)', async () => {
      const release = () => use(ReleasePreciseAddressUseCase).execute(guest, world.listingId);
      const record = await request(10, 13);
      await expect(release()).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      await accept(record);
      expect(await release()).toMatchObject({
        ground: { type: AddressReleaseGround.ConfirmedBooking, id: record.booking.id },
      });

      const elsewhere = await (await person(harness, 'elsewhere@stay.test')).subject();
      const declined = await request(20, 23, elsewhere);
      await decline(declined);
      await expect(
        use(ReleasePreciseAddressUseCase).execute(elsewhere, world.listingId),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('takes no guest payment while guest payments are off, and pays nobody out (FEATURE_GUEST_PAYMENTS)', async () => {
      const record = await request();
      await expect(
        use(CompleteSandboxPaymentUseCase).execute(guest, 'sbx_anything', 'succeeded'),
      ).rejects.toMatchObject({ code: ErrorCode.FEATURE_DISABLED });
      await expect(
        use(GetPayoutBeneficiaryUseCase).execute(owner, world.ownerOrganization),
      ).rejects.toMatchObject({ code: ErrorCode.FEATURE_DISABLED });
      await expect(
        use(SetPayoutBeneficiaryUseCase).execute(owner, world.ownerOrganization, {
          method: PayoutMethod.BankAccount,
          accountHolder: 'Garden House Ltd',
          institutionCode: 'GCB',
          accountNumber: '4410023456789012',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FEATURE_DISABLED });
      expect(await bookingRow(record.booking.id)).toMatchObject({
        status: BookingStatus.Requested,
      });
    });
  });

  describe('the database keeps the two ways of paying apart', () => {
    const refusal = async (sql: string, parameters: unknown[]) => {
      try {
        await query(sql, parameters);
      } catch (error) {
        const { constraint, message } = error as { constraint?: string; message: string };
        return constraint ?? message;
      }
      return null;
    };

    it('refuses money on a free reservation, and a free state on a paid booking', async () => {
      const record = await request();
      const id = record.booking.id;

      expect(
        await refusal(
          `UPDATE bookings SET payment_state = 'paid', paid_minor = total_minor, version = version + 1
            WHERE id = $1`,
          [id],
        ),
      ).toBe('bookings_off_platform_takes_no_money');
      expect(
        await refusal(
          `UPDATE bookings SET status = 'pending_payment', version = version + 1 WHERE id = $1`,
          [id],
        ),
      ).toBe('a booking does not move from requested to pending_payment');
      // A paid booking's way of paying never changes.
      expect(
        await refusal(
          `UPDATE bookings SET collection = 'platform', respond_by = NULL, version = version + 1
            WHERE id = $1`,
          [id],
        ),
      ).toBe("a booking's parties, unit, currency, collection and deadline never change");
      // Declined and expired are final.
      await decline(record);
      expect(
        await refusal(
          `UPDATE bookings SET status = 'confirmed', confirmed_at = now(), version = version + 1 WHERE id = $1`,
          [id],
        ),
      ).toBe('an ended booking stays as it ended');
      expect(await bookingRow(id)).toMatchObject({ status: BookingStatus.Declined, version: 2 });
    });
  });
});
