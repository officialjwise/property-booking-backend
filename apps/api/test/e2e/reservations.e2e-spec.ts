import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  PaymentCollection,
  PaymentState,
  type BookingView,
  type HoldView,
  type QuoteView,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { signIn } from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { createOrganization, person } from '../support/organization-flows';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  localDay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

const DAY_SECONDS = 24 * 60 * 60;

/**
 * A free reservation over HTTP (ADR-0010, BOOK-043 to BOOK-046): the guest
 * quotes, holds and requests a stay for nothing, the listing organization's
 * front desk answers through `POST /bookings/{bookingId}/decisions`, and an
 * answer after the deadline is refused as expired. Then the route's
 * guarantees: its Idempotency-Key, its validation, and who it refuses, on a
 * request that is live. The guest may move the stay's dates, requested or
 * accepted, through `POST /bookings/{bookingId}/amendments` (CR-001).
 *
 * Guest payments are off, as everywhere outside the dormant specs, so the
 * sandbox checkout and the payout details answer FEATURE_DISABLED.
 */
describe('a free reservation over HTTP, from request to answer (phase 7 slice 2, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;
  let guest: string;
  let host: string;
  let agent: string;
  let rival: string;

  const http = () => harness.http();
  const day = (days: number) => localDay(harness, days);
  const key = () => `key-${randomUUID()}`;
  const threeNights = 3 * NIGHTLY + CLEANING;
  const fourNights = 4 * NIGHTLY + CLEANING;
  const twoNights = 2 * NIGHTLY + CLEANING;

  /** Quote, hold and book over HTTP, as the guest: a request. */
  const requestStay = async (arrival: number, departure: number): Promise<BookingView> => {
    const quote = (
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
    const hold = (
      await http()
        .post(api('/stay-holds'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ quoteId: quote.id })
        .expect(201)
    ).body as HoldView;
    return (
      await http()
        .post(api('/bookings'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ holdId: hold.id, acknowledgedTotal: quote.price.total })
        .expect(201)
    ).body as BookingView;
  };
  const decide = (
    bookingId: string,
    as: string,
    body: object,
    idempotencyKey: string | null = key(),
  ) => {
    const request = http()
      .post(api(`/bookings/${bookingId}/decisions`))
      .set('Authorization', as);
    if (idempotencyKey !== null) {
      request.set('Idempotency-Key', idempotencyKey);
    }
    return request.send(body);
  };

  /** `POST /bookings/{bookingId}/amendments`, as the given session (CR-001). */
  const amend = (
    bookingId: string,
    as: string,
    body: object,
    idempotencyKey: string | null = key(),
  ) => {
    const request = http()
      .post(api(`/bookings/${bookingId}/amendments`))
      .set('Authorization', as);
    if (idempotencyKey !== null) {
      request.set('Idempotency-Key', idempotencyKey);
    }
    return request.send(body);
  };
  const eventTypes = async (bookingId: string, as: string) =>
    (
      (
        await http()
          .get(api(`/bookings/${bookingId}/events`))
          .set('Authorization', as)
          .expect(200)
      ).body.items as Array<{ type: string }>
    ).map((event) => event.type);

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    guest = `Bearer ${world.guest.accessToken}`;
    host = `Bearer ${world.owner.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
    const outsider = await person(harness, 'rival.admin@rival.test');
    await createOrganization(harness, outsider, {
      legalName: 'Rival Stays Ltd',
      displayName: 'Rival Stays',
    });
    rival = `Bearer ${outsider.accessToken}`;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('requests a stay for nothing, and the listing organization accepts it once, whatever is resent', async () => {
    const requested = await requestStay(10, 13);
    expect(requested).toMatchObject({
      status: BookingStatus.Requested,
      payment: {
        collection: PaymentCollection.OffPlatform,
        state: PaymentState.NotTaken,
        amountDue: { amountMinor: threeNights, currency: 'GHS' },
        providerReference: null,
        provider: null,
      },
      reservation: { decidedAt: null, declineReason: null },
      confirmedAt: null,
      version: 1,
    });
    expect(Date.parse(requested.reservation!.respondBy)).toBe(
      harness.clock.now().getTime() + DAY_SECONDS * 1000,
    );

    // The guest sees it, the agency sees it in its own list.
    const listed = await http()
      .get(api(`/organizations/${world.agency}/bookings`))
      .set('Authorization', agent)
      .expect(200);
    expect((listed.body.items as BookingView[]).map((item) => item.status)).toEqual([
      BookingStatus.Requested,
    ]);

    const answer = key();
    const accepted = await decide(
      requested.id,
      agent,
      { expectedVersion: 1, decision: 'accept' },
      answer,
    ).expect(201);
    expect(accepted.body).toMatchObject({
      status: BookingStatus.Confirmed,
      version: 2,
      reservation: { declineReason: null },
      payment: { collection: PaymentCollection.OffPlatform, state: PaymentState.NotTaken },
    });
    expect(accepted.body.reservation.decidedAt).toBe(harness.clock.now().toISOString());
    // The same answer sent again is the same answer, not a second one.
    const replayed = await decide(
      requested.id,
      agent,
      { expectedVersion: 1, decision: 'accept' },
      answer,
    ).expect(201);
    expect(replayed.body).toEqual(accepted.body);
    // A new answer against the old version is stale.
    const stale = await decide(requested.id, agent, {
      expectedVersion: 1,
      decision: 'decline',
      reason: 'Second thoughts.',
    }).expect(409);
    expect(stale.body.error.code).toBe(ErrorCode.STALE_VERSION);

    const events = await http()
      .get(api(`/bookings/${requested.id}/events`))
      .set('Authorization', guest)
      .expect(200);
    expect((events.body.items as Array<{ type: string }>).map((event) => event.type)).toEqual([
      'created',
      'accepted',
    ]);
  });

  it('declines with a reason the guest can read, and refuses an answer after the deadline as expired', async () => {
    const declined = await requestStay(10, 13);
    const answered = await decide(declined.id, agent, {
      expectedVersion: 1,
      decision: 'decline',
      reason: 'The house is being repainted that week.',
    }).expect(201);
    expect(answered.body).toMatchObject({
      status: BookingStatus.Declined,
      reservation: { declineReason: 'The house is being repainted that week.' },
    });
    const seen = await http()
      .get(api(`/bookings/${declined.id}`))
      .set('Authorization', guest)
      .expect(200);
    expect(seen.body.reservation.declineReason).toBe('The house is being repainted that week.');

    const late = await requestStay(20, 23);
    harness.clock.advanceSeconds(DAY_SECONDS);
    // A day on, the morning's access tokens have lapsed: both sign in again.
    const agentNow = `Bearer ${(await signIn(harness, world.agent.email)).accessToken}`;
    const guestNow = `Bearer ${(await signIn(harness, world.guest.email)).accessToken}`;
    const refused = await decide(late.id, agentNow, {
      expectedVersion: 1,
      decision: 'accept',
    }).expect(410);
    expect(refused.body.error.code).toBe(ErrorCode.RESERVATION_EXPIRED);
    const expired = await http()
      .get(api(`/bookings/${late.id}`))
      .set('Authorization', guestNow)
      .expect(200);
    expect(expired.body).toMatchObject({ status: BookingStatus.Expired, version: 2 });
  });

  it('validates the answer at the edge: a reason only to decline, nothing it does not know', async () => {
    const requested = await requestStay(10, 13);
    for (const body of [
      { expectedVersion: 1, decision: 'decline' },
      { expectedVersion: 1, decision: 'accept', reason: 'Welcome!' },
      { expectedVersion: 1, decision: 'maybe' },
      { expectedVersion: 1, decision: 'accept', paid: true },
      { decision: 'accept' },
      { expectedVersion: 1, decision: 'decline', reason: 'x'.repeat(501) },
    ]) {
      const response = await decide(requested.id, agent, body).expect(422);
      expect(response.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const unkeyed = await decide(
      requested.id,
      agent,
      { expectedVersion: 1, decision: 'accept' },
      null,
    ).expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    const unchanged = await http()
      .get(api(`/bookings/${requested.id}`))
      .set('Authorization', guest)
      .expect(200);
    expect(unchanged.body).toMatchObject({ status: BookingStatus.Requested, version: 1 });
  });

  it('takes the answer only from the listing organization’s front desk, and tells no one else the request exists', async () => {
    const requested = await requestStay(10, 13);
    const body = { expectedVersion: 1, decision: 'accept' };

    // The guest and the host may read the booking: refused openly.
    for (const as of [guest, host]) {
      const refused = await decide(requested.id, as, body).expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    // Another organization's administrator is answered as if it did not exist.
    const concealed = await decide(requested.id, rival, body).expect(404);
    expect(concealed.body.error.code).toBe(ErrorCode.NOT_FOUND);
    expect(JSON.stringify(concealed.body)).not.toContain(requested.reference);
    // And with no session, nothing at all.
    await http()
      .post(api(`/bookings/${requested.id}/decisions`))
      .set('Idempotency-Key', key())
      .send(body)
      .expect(401);

    const unchanged = await http()
      .get(api(`/bookings/${requested.id}`))
      .set('Authorization', guest)
      .expect(200);
    expect(unchanged.body).toMatchObject({ status: BookingStatus.Requested, version: 1 });
  });

  it('moves a requested stay to dearer dates for nothing, once whatever is resent, and the listing organization answers the new dates (CR-001)', async () => {
    const requested = await requestStay(10, 13);
    const move = key();
    const body = { expectedVersion: 1, arrival: day(11), departure: day(15) };

    const moved = await amend(requested.id, guest, body, move).expect(201);
    expect(moved.body).toMatchObject({
      status: BookingStatus.Requested,
      arrival: day(11),
      departure: day(15),
      version: 2,
      payment: {
        collection: PaymentCollection.OffPlatform,
        state: PaymentState.NotTaken,
        amountDue: { amountMinor: fourNights, currency: 'GHS' },
      },
      // The deadline the request always had.
      reservation: { respondBy: requested.reservation!.respondBy, decidedAt: null },
    });
    expect(moved.body.price.total).toEqual({ amountMinor: fourNights, currency: 'GHS' });
    // The same amendment sent again is the same amendment, not a second one.
    const replayed = await amend(requested.id, guest, body, move).expect(201);
    expect(replayed.body).toEqual(moved.body);
    // A new one against the old version is stale.
    const stale = await amend(requested.id, guest, { ...body, arrival: day(12) }).expect(409);
    expect(stale.body.error.code).toBe(ErrorCode.STALE_VERSION);

    const accepted = await decide(requested.id, agent, {
      expectedVersion: 2,
      decision: 'accept',
    }).expect(201);
    expect(accepted.body).toMatchObject({
      status: BookingStatus.Confirmed,
      arrival: day(11),
      departure: day(15),
      version: 3,
    });
    // Accepted, it moves again, to cheaper dates, and nothing is refunded through the platform.
    const shorter = await amend(requested.id, guest, {
      expectedVersion: 3,
      arrival: day(11),
      departure: day(13),
    }).expect(201);
    expect(shorter.body).toMatchObject({
      status: BookingStatus.Confirmed,
      version: 4,
      payment: {
        state: PaymentState.NotTaken,
        amountDue: { amountMinor: twoNights, currency: 'GHS' },
      },
    });
    expect(await eventTypes(requested.id, guest)).toEqual([
      'created',
      'amended',
      'accepted',
      'amended',
    ]);
  });

  it('takes an amendment only from the guest, validates it at the edge, and refuses one after the deadline as expired', async () => {
    const requested = await requestStay(10, 13);
    const body = { expectedVersion: 1, arrival: day(11), departure: day(14) };

    // The host and the listing organization may read the booking: refused openly.
    for (const as of [host, agent]) {
      const refused = await amend(requested.id, as, body).expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    const concealed = await amend(requested.id, rival, body).expect(404);
    expect(concealed.body.error.code).toBe(ErrorCode.NOT_FOUND);
    expect(JSON.stringify(concealed.body)).not.toContain(requested.reference);
    await http()
      .post(api(`/bookings/${requested.id}/amendments`))
      .set('Idempotency-Key', key())
      .send(body)
      .expect(401);
    const unkeyed = await amend(requested.id, guest, body, null).expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    for (const invalid of [
      { ...body, departure: day(11) },
      { ...body, arrival: '11/03/2027' },
      { ...body, guests: 3 },
      { arrival: day(11), departure: day(14) },
      { expectedVersion: 1, arrival: day(10), departure: day(13) },
    ]) {
      const response = await amend(requested.id, guest, invalid).expect(422);
      expect(response.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const unchanged = await http()
      .get(api(`/bookings/${requested.id}`))
      .set('Authorization', guest)
      .expect(200);
    expect(unchanged.body).toMatchObject({
      status: BookingStatus.Requested,
      arrival: day(10),
      departure: day(13),
      version: 1,
    });

    harness.clock.advanceSeconds(DAY_SECONDS);
    // A day on, the morning's access token has lapsed: the guest signs in again.
    const guestNow = `Bearer ${(await signIn(harness, world.guest.email)).accessToken}`;
    const expired = await amend(requested.id, guestNow, body).expect(410);
    expect(expired.body.error.code).toBe(ErrorCode.RESERVATION_EXPIRED);
    const ended = await http()
      .get(api(`/bookings/${requested.id}`))
      .set('Authorization', guestNow)
      .expect(200);
    expect(ended.body).toMatchObject({ status: BookingStatus.Expired, version: 2 });
  });

  it('takes no guest payment and pays nobody out while guest payments are off (FEATURE_GUEST_PAYMENTS)', async () => {
    await requestStay(10, 13);
    const checkout = await http()
      .post(api('/sandbox-payments/sbx_anything/outcomes'))
      .set('Authorization', guest)
      .set('Idempotency-Key', key())
      .send({ outcome: 'succeeded' })
      .expect(403);
    expect(checkout.body.error.code).toBe(ErrorCode.FEATURE_DISABLED);
    const payout = await http()
      .get(api(`/organizations/${world.ownerOrganization}/payout-beneficiary`))
      .set('Authorization', host)
      .expect(403);
    expect(payout.body.error.code).toBe(ErrorCode.FEATURE_DISABLED);
  });
});
