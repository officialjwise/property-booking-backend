import { randomUUID } from 'node:crypto';
import {
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  LedgerPostingKind,
  PaymentState,
  RefundStatus,
  type BookingEventView,
  type BookingReceiptView,
  type BookingView,
  type CancellationTermsView,
  type CursorPage,
  type HoldView,
  type LedgerPostingView,
  type Money,
  type QuoteView,
} from '@officialjwise/property-booking-contracts';
import { RefundSubmissionJob } from '../../src/modules/bookings/application/refund-submission.job';
import { PaymentPollJob } from '../../src/modules/payments/application/payment-poll.job';
import { SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import {
  CLEANING,
  financeOf,
  NIGHTLY,
  STAY_START,
  localDay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

/**
 * The phase 6 journey over HTTP, as the frontend will drive it: the public
 * calendar, a quote, a hold, a booking, a sandbox payment, the confirmation,
 * the receipt, the cancellation terms, the cancellation under the captured
 * policy and the refund it starts. Then the guarantees around it: a booking
 * request repeated with its key is replayed rather than made twice, a total
 * the client made up is refused, and a payment event that is not signed
 * changes nothing.
 */
describe('a short stay over HTTP, from quote to refund (phase 6 journey, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;
  let guest: string;
  let finance: string;

  const http = () => harness.http();
  const day = (days: number) => localDay(harness, days);
  const key = () => `key-${randomUUID()}`;
  const total = (amountMinor: number): Money =>
    ({ amountMinor, currency: 'GHS' }) as unknown as Money;
  const threeNights = 3 * NIGHTLY + CLEANING;

  const quote = async (arrival: number, departure: number) =>
    (
      await http()
        .post(api('/stay-quotes'))
        .set('Authorization', guest)
        .send({
          listingId: world.listingId,
          arrival: day(arrival),
          departure: day(departure),
          guests: 2,
        })
        .expect(201)
    ).body as QuoteView;
  const hold = async (quoteId: string) =>
    (
      await http()
        .post(api('/stay-holds'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ quoteId })
        .expect(201)
    ).body as HoldView;
  const calendar = async (from: number, until: number) =>
    (
      (
        await http()
          .get(api(`/published-listings/${world.listingId}/availability`))
          .query({ from: day(from), until: day(until) })
          .expect(200)
      ).body as { days: Array<{ date: string; available: boolean }> }
    ).days.map((date) => date.available);

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    harness = await bootHttpApplication(STAY_START, { guestPayments: true });
    await truncateAll(harness.dataSource);
    world = await stayWorld(harness);
    guest = `Bearer ${world.guest.accessToken}`;
    finance = `Bearer ${(await financeOf(harness)).accessToken}`;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('quotes, holds, books, pays in the sandbox, confirms, gives a receipt, cancels under the policy and starts the refund', async () => {
    // Anyone may see which nights can be had, without signing in.
    expect(await calendar(5, 8)).toEqual([true, true, true]);

    // Five days out: the policy refunds half from three days before arrival.
    const priced = await quote(5, 8);
    expect(priced.price).toMatchObject({
      arrival: day(5),
      departure: day(8),
      total: { amountMinor: threeNights, currency: 'GHS' },
      cancellationPolicy: { name: 'Flexible', version: 1 },
    });

    const held = await hold(priced.id);
    expect(held).toMatchObject({
      status: HoldStatus.Active,
      remainingSeconds: harness.config.domain.holdTtlSeconds,
    });
    // Held: the public sees the nights gone, and not why.
    expect(await calendar(5, 8)).toEqual([false, false, false]);

    const booked = (
      await http()
        .post(api('/bookings'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ holdId: held.id, acknowledgedTotal: priced.price.total })
        .expect(201)
    ).body as BookingView;
    expect(booked).toMatchObject({
      status: BookingStatus.PendingPayment,
      payment: {
        state: PaymentState.AwaitingPayment,
        amountDue: total(threeNights),
        paid: total(0),
        refunded: total(0),
        refundPending: total(0),
        provider: 'sandbox',
      },
      cancellation: null,
      confirmedAt: null,
      version: 1,
    });

    // The guest completes the sandbox checkout; its signed event confirms the stay.
    expect(
      (
        await http()
          .post(api(`/sandbox-payments/${booked.payment.providerReference}/outcomes`))
          .set('Authorization', guest)
          .set('Idempotency-Key', key())
          .send({ outcome: 'succeeded' })
          .expect(201)
      ).body,
    ).toEqual({ outcome: 'confirmed', duplicate: false });
    const confirmed = (
      await http()
        .get(api(`/bookings/${booked.id}`))
        .set('Authorization', guest)
        .expect(200)
    ).body as BookingView;
    expect(confirmed).toMatchObject({
      status: BookingStatus.Confirmed,
      payment: { state: PaymentState.Paid, paid: total(threeNights) },
      version: 2,
    });
    expect(confirmed.confirmedAt).not.toBeNull();

    // Finance sees the capture and the commission it earned, once each (PAY-028, PAY-038).
    // No platform terms are set, so the agency takes its mandate's 2.5% and the owner the rest.
    const postings = (
      await http()
        .get(api('/admin/ledger-postings'))
        .query({ bookingId: booked.id })
        .set('Authorization', finance)
        .expect(200)
    ).body as CursorPage<LedgerPostingView>;
    expect(postings.items.map((posting) => posting.kind).sort()).toEqual([
      LedgerPostingKind.CommissionAccrued,
      LedgerPostingKind.PaymentCaptured,
    ]);
    const commission = postings.items.find(
      (posting) => posting.kind === LedgerPostingKind.CommissionAccrued,
    )!;
    const agencyShare = 3_625; // 2.5% of 145,000
    expect(commission.lines).toEqual(
      expect.arrayContaining([
        {
          account: { type: 'guest_prepayment_liability', currency: 'GHS', organizationId: null },
          side: 'debit',
          amount: total(threeNights),
        },
        {
          account: { type: 'supplier_liability', currency: 'GHS', organizationId: world.agency },
          side: 'credit',
          amount: total(agencyShare),
        },
        {
          account: {
            type: 'supplier_liability',
            currency: 'GHS',
            organizationId: world.ownerOrganization,
          },
          side: 'credit',
          amount: total(threeNights - agencyShare),
        },
      ]),
    );
    expect(commission.lines).toHaveLength(3);

    const receipt = (
      await http()
        .get(api(`/bookings/${booked.id}/receipt`))
        .set('Authorization', guest)
        .expect(200)
    ).body as BookingReceiptView;
    expect(receipt).toMatchObject({
      reference: booked.reference,
      status: BookingStatus.Confirmed,
      total: total(threeNights),
      paid: total(threeNights),
      refunded: total(0),
      refundPending: total(0),
      cancellationPolicy: { name: 'Flexible', version: 1 },
    });
    expect(receipt.nights).toHaveLength(3);
    expect(receipt.lines.reduce((sum, line) => sum + line.amount.amountMinor, 0)).toBe(
      receipt.total.amountMinor,
    );

    const terms = (
      await http()
        .get(api(`/bookings/${booked.id}/cancellation-terms`))
        .set('Authorization', guest)
        .expect(200)
    ).body as CancellationTermsView;
    expect(terms).toMatchObject({
      localDate: day(0),
      daysBeforeArrival: 5,
      paid: total(threeNights),
      refundable: total(threeNights / 2),
      retained: total(threeNights / 2),
      appliedTier: { daysBeforeArrival: 3, refundPercent: 50 },
      deadlines: [
        { tier: { daysBeforeArrival: 14, refundPercent: 100 }, lastDay: day(-9) },
        { tier: { daysBeforeArrival: 3, refundPercent: 50 }, lastDay: day(2) },
      ],
      override: null,
    });

    const cancelled = (
      await http()
        .post(api(`/bookings/${booked.id}/cancellations`))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: confirmed.version, reason: 'Our plans changed.' })
        .expect(201)
    ).body as BookingView;
    expect(cancelled).toMatchObject({
      status: BookingStatus.CancelledByGuest,
      // PAY-034: owed, not yet given back.
      payment: {
        paid: total(threeNights),
        refunded: total(0),
        refundPending: total(threeNights / 2),
      },
      cancellation: {
        by: BookingActor.Guest,
        reason: 'Our plans changed.',
        localDate: day(0),
        refund: total(threeNights / 2),
        refundStatus: RefundStatus.Requested,
      },
      version: 3,
    });
    // The refund is started, and the nights are back on sale now.
    expect(
      await harness.dataSource.query(
        `SELECT amount_minor::int AS amount, currency, status FROM refunds WHERE booking_id = $1`,
        [booked.id],
      ),
    ).toEqual([{ amount: threeNights / 2, currency: 'GHS', status: RefundStatus.Requested }]);
    expect(await calendar(5, 8)).toEqual([true, true, true]);

    // The worker submits the refund; the provider's signed settlement arrives
    // through the inbox; finance sees it owed and then settled, once each (INV-B7).
    await harness.moduleRef.get(RefundSubmissionJob).run();
    await harness.moduleRef.get(PaymentPollJob).run();
    await harness.deliverOutbox();
    expect(
      await harness.dataSource.query(`SELECT status FROM refunds WHERE booking_id = $1`, [
        booked.id,
      ]),
    ).toEqual([{ status: RefundStatus.Settled }]);
    // Now given back, on the booking and on its receipt alike.
    const given = {
      paid: total(threeNights),
      refunded: total(threeNights / 2),
      refundPending: total(0),
    };
    const afterSettlement = (
      await http()
        .get(api(`/bookings/${booked.id}`))
        .set('Authorization', guest)
        .expect(200)
    ).body as BookingView;
    expect(afterSettlement.payment).toMatchObject(given);
    expect(afterSettlement.cancellation).toMatchObject({ refundStatus: RefundStatus.Settled });
    expect(
      (
        await http()
          .get(api(`/bookings/${booked.id}/receipt`))
          .set('Authorization', guest)
          .expect(200)
      ).body,
    ).toMatchObject(given);
    const refundPostings = (
      await http()
        .get(api('/admin/ledger-postings'))
        .query({ bookingId: booked.id })
        .set('Authorization', finance)
        .expect(200)
    ).body as CursorPage<LedgerPostingView>;
    expect(refundPostings.items.map((posting) => posting.kind).sort()).toEqual([
      LedgerPostingKind.CommissionAccrued,
      LedgerPostingKind.PaymentCaptured,
      LedgerPostingKind.RefundOwed,
      LedgerPostingKind.RefundSettled,
    ]);
    const settled = refundPostings.items.find(
      (posting) => posting.kind === LedgerPostingKind.RefundSettled,
    )!;
    expect(settled.lines).toEqual(
      expect.arrayContaining([
        {
          account: { type: 'provider_clearing', currency: 'GHS', organizationId: null },
          side: 'credit',
          amount: total(threeNights / 2),
        },
      ]),
    );

    const history = (
      await http()
        .get(api(`/bookings/${booked.id}/events`))
        .set('Authorization', guest)
        .expect(200)
    ).body as CursorPage<BookingEventView>;
    expect(history.items.map((event) => [event.version, event.type, event.actor])).toEqual([
      [1, BookingEventType.Created, BookingActor.Guest],
      [2, BookingEventType.Confirmed, BookingActor.PaymentProvider],
      [3, BookingEventType.Cancelled, BookingActor.Guest],
    ]);
  });

  it('replays a booking request sent twice with one key, and refuses the key for another request or no key at all', async () => {
    const first = await hold((await quote(20, 22)).id);
    const second = await hold((await quote(30, 32)).id);
    const bookingKey = key();
    const book = (holdId: string, idempotencyKey?: string) => {
      const request = http().post(api('/bookings')).set('Authorization', guest);
      return (idempotencyKey ? request.set('Idempotency-Key', idempotencyKey) : request).send({
        holdId,
      });
    };

    const made = await book(first.id, bookingKey).expect(201);
    const replayed = await book(first.id, bookingKey).expect(201);
    expect(replayed.headers['x-idempotent-replay']).toBe('true');
    expect(replayed.body).toEqual(made.body);
    expect(
      await harness.dataSource.query(`SELECT count(*)::int AS n FROM bookings WHERE hold_id = $1`, [
        first.id,
      ]),
    ).toEqual([{ n: 1 }]);

    const reused = await book(second.id, bookingKey).expect(409);
    expect(reused.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_CONFLICT);
    const keyless = await book(second.id).expect(400);
    expect(keyless.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    expect(
      await harness.dataSource.query(`SELECT count(*)::int AS n FROM bookings WHERE hold_id = $1`, [
        second.id,
      ]),
    ).toEqual([{ n: 0 }]);

    // A guest keeps at most three holds at once (BOOK-014), so the one not
    // wanted is released, and its nights go back on sale at once.
    await http()
      .delete(api(`/stay-holds/${second.id}`))
      .set('Authorization', guest)
      .set('Idempotency-Key', key())
      .expect(204);
    expect(await calendar(30, 32)).toEqual([true, true]);
  });

  it('refuses a total the client made up, and books at the server’s (INV-B1)', async () => {
    const priced = await quote(40, 43);
    const held = await hold(priced.id);
    const tampered = await http()
      .post(api('/bookings'))
      .set('Authorization', guest)
      .set('Idempotency-Key', key())
      .send({ holdId: held.id, acknowledgedTotal: total(1_00) })
      .expect(409);
    expect(tampered.body.error.code).toBe(ErrorCode.PRICE_MISMATCH);
    expect(JSON.stringify(tampered.body)).not.toContain(String(threeNights));

    const booked = (
      await http()
        .post(api('/bookings'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ holdId: held.id })
        .expect(201)
    ).body as BookingView;
    expect(booked.payment.amountDue).toEqual(priced.price.total);
  });

  it('shows finance the sandbox mode and refuses an ordinary guest (PAY-011)', async () => {
    await http().get(api('/admin/payment-provider')).expect(401);
    await http().get(api('/admin/payment-provider')).set('Authorization', guest).expect(403);
    expect(
      (await http().get(api('/admin/payment-provider')).set('Authorization', finance).expect(200))
        .body,
    ).toEqual({ provider: 'sandbox', mode: 'sandbox', enabled: true });
  });

  it('authenticates even a malformed JSON body before parsing it (INV-B2)', async () => {
    const request = () => http().post(api('/payment-webhooks/sandbox')).type('json');
    const raw = '{bad syntax';
    expect((await request().send(raw).expect(401)).body.error.code).toBe(
      ErrorCode.WEBHOOK_SIGNATURE_INVALID,
    );
    const signature = harness.moduleRef.get(SandboxPaymentGateway).sign(Buffer.from(raw));
    expect(
      (await request().set('X-Sandbox-Signature', signature).send(raw).expect(422)).body.error.code,
    ).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('accepts a payment event only signed over its exact bytes, and confirms nothing on any other', async () => {
    const held = await hold((await quote(50, 53)).id);
    const booked = (
      await http()
        .post(api('/bookings'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ holdId: held.id })
        .expect(201)
    ).body as BookingView;
    const raw = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'payment.succeeded',
      providerReference: booked.payment.providerReference,
      amount: booked.payment.amountDue,
      occurredAt: harness.clock.now().toISOString(),
    });
    const deliver = (signature?: string) => {
      const request = http().post(api('/payment-webhooks/sandbox')).type('json');
      return (signature ? request.set('X-Sandbox-Signature', signature) : request).send(raw);
    };
    const signed = harness.moduleRef.get(SandboxPaymentGateway).sign(Buffer.from(raw));

    for (const signature of [
      undefined,
      'f'.repeat(64),
      signed.replace(/[a-f0-9]$/, (c) => (c === '0' ? '1' : '0')),
    ]) {
      const refused = await deliver(signature).expect(401);
      expect(refused.body.error.code).toBe(ErrorCode.WEBHOOK_SIGNATURE_INVALID);
    }
    expect(
      (
        await http()
          .get(api(`/bookings/${booked.id}`))
          .set('Authorization', guest)
          .expect(200)
      ).body.status,
    ).toBe(BookingStatus.PendingPayment);

    expect((await deliver(signed).expect(202)).body).toEqual({
      outcome: 'accepted',
      duplicate: false,
    });
    expect((await deliver(signed).expect(202)).body).toEqual({
      outcome: 'accepted',
      duplicate: true,
    });
    expect(
      (
        await http()
          .get(api(`/bookings/${booked.id}`))
          .set('Authorization', guest)
          .expect(200)
      ).body.status,
    ).toBe(BookingStatus.PendingPayment);
    await harness.deliverOutbox();
    expect(
      (
        await http()
          .get(api(`/bookings/${booked.id}`))
          .set('Authorization', guest)
          .expect(200)
      ).body.status,
    ).toBe(BookingStatus.Confirmed);
  });
});
