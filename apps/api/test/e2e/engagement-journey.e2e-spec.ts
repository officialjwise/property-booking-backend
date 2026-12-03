import {
  EnquiryChannel,
  ErrorCode,
  LeadRoutingMode,
  OfferResponse,
  OfferStatus,
  TrackingCaptureMechanism,
  TrackingPurpose,
  TravelStatus,
  ViewingOutcome,
  ViewingStatus,
  type CursorPage,
  type LeadView,
  type MyEnquiryView,
  type OfferView,
  type TrackingSessionView,
  type ViewingView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { signIn } from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { localIn, reading, viewingWorld, type ViewingWorld } from '../support/viewing-flows';

/**
 * The phase 5 journey over HTTP, as the frontend will drive it: enquire, the
 * lead routed to the listing agent, a viewing asked for, dispatched and
 * confirmed, live location consented to and followed, revoked mid-journey,
 * and the viewing finished on manual status alone. Every payload on the way
 * is kept, and none of them speaks of a booking (LEAD-005, TRK-004).
 */
describe('leads, viewings and live tracking over HTTP (phase 5 journey, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: ViewingWorld;
  const payloads: unknown[] = [];

  const bearer = (token: string) => `Bearer ${token}`;
  const kept = <T>(body: T): T => {
    payloads.push(body);
    return body;
  };

  beforeAll(async () => {
    harness = await bootHttpApplication('2026-12-01T09:00:00.000Z');
    await truncateAll(harness.dataSource);
    world = await viewingWorld(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('runs from an enquiry to a finished viewing, with live location revoked on the way', async () => {
    const http = () => harness.http();
    let seeker = bearer(world.seeker.accessToken);
    let agent = bearer(world.agent.accessToken);

    // The agency routes new leads to the listing's own agent.
    await http()
      .put(api(`/organizations/${world.agency}/lead-settings`))
      .set('Authorization', agent)
      .send({ routingMode: LeadRoutingMode.ListingAgent, firstResponseMinutes: 60 })
      .expect(200);

    // Enquire.
    kept(
      (
        await http()
          .post(api('/enquiries'))
          .set('Authorization', seeker)
          .send({
            listingId: world.rentListingId,
            message: 'Could I see the house this morning?',
            channel: EnquiryChannel.Web,
          })
          .expect(201)
      ).body,
    );
    const leads = kept(
      (
        await http()
          .get(api(`/organizations/${world.agency}/leads`))
          .set('Authorization', agent)
          .expect(200)
      ).body as CursorPage<LeadView>,
    );
    expect(leads.items).toHaveLength(1);
    expect(leads.items[0]!.assigneeUserId).toBe(world.agent.userId);

    // Schedule, dispatch, confirm.
    const asked = kept(
      (
        await http()
          .post(api('/viewing-requests'))
          .set('Authorization', seeker)
          .send({
            listingId: world.rentListingId,
            localStart: localIn(harness, 60),
            durationMinutes: 60,
          })
          .expect(201)
      ).body as ViewingView,
    );
    expect(asked.status).toBe(ViewingStatus.Requested);
    kept(
      (
        await http()
          .put(api(`/viewings/${asked.id}/assignment`))
          .set('Authorization', agent)
          .send({ assigneeUserId: world.agent.userId })
          .expect(200)
      ).body,
    );
    const confirmed = kept(
      (
        await http()
          .post(api(`/viewings/${asked.id}/confirmations`))
          .set('Authorization', agent)
          .expect(201)
      ).body as ViewingView,
    );
    expect(confirmed.status).toBe(ViewingStatus.Confirmed);

    // Live location: asked for, consented to, sent, seen.
    const session = kept(
      (
        await http()
          .post(api('/tracking-sessions'))
          .set('Authorization', seeker)
          .send({ viewingId: asked.id })
          .expect(201)
      ).body as TrackingSessionView,
    );
    expect(session.liveLocation).toMatchObject({
      available: false,
      unavailableReason: 'not_shared',
    });
    kept(
      (
        await http()
          .post(api(`/tracking-sessions/${session.id}/consents`))
          .set('Authorization', agent)
          .send({
            affirmed: true,
            purpose: TrackingPurpose.ViewingJourney,
            recipients: [world.seeker.userId],
            captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
            durationMinutes: 120,
          })
          .expect(201)
      ).body,
    );
    await http()
      .post(api(`/viewings/${asked.id}/travel-statuses`))
      .set('Authorization', agent)
      .send({ status: TravelStatus.OnTheWay })
      .expect(201);
    kept(
      (
        await http()
          .post(api(`/tracking-sessions/${session.id}/samples`))
          .set('Authorization', agent)
          .send(reading(harness, 1))
          .expect(201)
      ).body,
    );
    const seen = (
      await http()
        .get(api(`/tracking-sessions/${session.id}`))
        .set('Authorization', seeker)
        .expect(200)
    ).body as TrackingSessionView;
    expect(seen.liveLocation.available).toBe(true);
    expect(seen.liveLocation.position).toMatchObject({ ageSeconds: 0, stale: false });
    expect(seen.liveLocation.eta?.statement).toMatch(/not a promise/);

    // Revoked mid-journey: nothing more is accepted or shown, by any route.
    const revoked = kept(
      (
        await http()
          .post(api(`/tracking-sessions/${session.id}/revocations`))
          .set('Authorization', agent)
          .expect(201)
      ).body as TrackingSessionView,
    );
    expect(revoked).toMatchObject({ status: 'terminated', terminationCause: 'consent_revoked' });
    const late = await http()
      .post(api(`/tracking-sessions/${session.id}/samples`))
      .set('Authorization', agent)
      .send(reading(harness, 2))
      .expect(410);
    expect(late.body.error.code).toBe(ErrorCode.TRACKING_SESSION_TERMINATED);
    const after = (
      await http()
        .get(api(`/tracking-sessions/${session.id}`))
        .set('Authorization', seeker)
        .expect(200)
    ).body as TrackingSessionView;
    expect(after.liveLocation).toEqual({
      available: false,
      unavailableReason: 'ended',
      position: null,
      eta: null,
    });
    const stream = await http()
      .get(api(`/tracking-sessions/${session.id}/stream`))
      .set('Authorization', seeker)
      .buffer(true)
      .parse((response, done) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => done(null, text));
      })
      .expect(200);
    expect(stream.headers['content-type']).toMatch(/text\/event-stream/);
    expect(stream.body).toBe(
      'event: terminated\ndata: {"type":"terminated","cause":"consent_revoked"}\n\n',
    );

    // Manual status carries on regardless (TRK-034), and the viewing is finished on it.
    await http()
      .post(api(`/viewings/${asked.id}/travel-statuses`))
      .set('Authorization', agent)
      .send({ status: TravelStatus.Arrived, geofenceConfirmed: true })
      .expect(201);
    harness.clock.advanceMs(75 * 60_000);
    seeker = bearer((await signIn(harness, world.seeker.email)).accessToken);
    agent = bearer((await signIn(harness, world.agent.email)).accessToken);
    const finished = kept(
      (
        await http()
          .post(api(`/viewings/${asked.id}/completions`))
          .set('Authorization', agent)
          .send({ outcome: ViewingOutcome.Completed })
          .expect(201)
      ).body as ViewingView,
    );
    expect(finished.status).toBe(ViewingStatus.Completed);
    kept((await http().get(api('/me/viewings')).set('Authorization', seeker).expect(200)).body);
    const enquiries = kept(
      (await http().get(api('/me/enquiries')).set('Authorization', seeker).expect(200))
        .body as CursorPage<MyEnquiryView>,
    );
    // Where each stands, and nothing of how the organization works it (LEAD-026).
    expect(enquiries.items).toHaveLength(1);
    expect(Object.keys(enquiries.items[0]!).sort()).toEqual([
      'conversationId',
      'enquiryCount',
      'firstEnquiredAt',
      'lastEnquiredAt',
      'listingId',
      'listingTitle',
      'open',
    ]);
    kept(
      (
        await http()
          .get(api(`/viewings/${asked.id}/tracking-sessions`))
          .set('Authorization', seeker)
          .expect(200)
      ).body,
    );
  });

  it('an accepted offer is an offer accepted, never a sale or a transfer of title (INV-D6)', async () => {
    const http = () => harness.http();
    const seeker = bearer((await signIn(harness, world.seeker.email)).accessToken);
    const agent = bearer((await signIn(harness, world.agent.email)).accessToken);
    await http()
      .post(api('/enquiries'))
      .set('Authorization', seeker)
      .send({
        listingId: world.saleListingId,
        message: 'Would they take less?',
        channel: EnquiryChannel.Web,
      })
      .expect(201);
    const offer = kept(
      (
        await http()
          .post(api('/offers'))
          .set('Authorization', seeker)
          .send({
            listingId: world.saleListingId,
            amount: { amountMinor: 2_300_000_00, currency: 'GHS' },
            conditions: 'Subject to survey.',
            expiresAt: new Date(harness.clock.nowMs() + 7 * 86_400_000).toISOString(),
          })
          .expect(201)
      ).body as OfferView,
    );
    const accepted = kept(
      (
        await http()
          .post(api(`/offers/${offer.id}/responses`))
          .set('Authorization', agent)
          .send({ response: OfferResponse.Accepted })
          .expect(201)
      ).body as OfferView,
    );
    expect(accepted.status).toBe(OfferStatus.Accepted);
    expect(accepted.acceptance?.notice.text).toMatch(/subject to contract/);

    const describesTransfer =
      /(title|ownership)\s+(is|has been|will be)\s+(transferred|passed)|transfer(s|red)?\s+(of\s+)?title\s+to|\bsold\s+to\b|\bnow owns\b/i;
    expect(JSON.stringify(payloads)).not.toMatch(describesTransfer);
    const document = JSON.stringify(buildOpenApiDocument(harness.app));
    expect(document).not.toMatch(describesTransfer);
    expect(Object.values(OfferStatus).join(' ')).not.toMatch(/sold|transfer|title|complete/);
  });

  it('no payload of the journey speaks of a booking, a reservation, a hold or money set aside (LEAD-005, TRK-004)', () => {
    expect(payloads.length).toBeGreaterThan(10);
    const keys = new Set<string>();
    const values = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(walk);
      } else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          walk(inner);
        }
      } else if (typeof value === 'string' && /^[a-z_]+$/.test(value)) {
        values.add(value);
      }
    };
    payloads.forEach(walk);
    const bookingWords = new Set([
      'book',
      'booking',
      'booked',
      'reserve',
      'reserved',
      'reservation',
      'hold',
      'held',
      'deposit',
      'payment',
      'paid',
      'checkout',
      'night',
      'nights',
      'stay',
      'stays',
      'inventory',
    ]);
    const words = (name: string) =>
      name
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_]+/);
    const speaksOfBooking = (name: string) => words(name).some((word) => bookingWords.has(word));
    expect([...keys].filter(speaksOfBooking)).toEqual([]);
    expect([...values].filter(speaksOfBooking)).toEqual([]);
  });
});
