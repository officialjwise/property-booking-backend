import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  ListingFeeInvoiceStatus,
  ListingIntent,
  ListingStatus,
  ListingWithdrawalCause,
  PaymentState,
  PublishCondition,
  type BookingView,
  type HoldView,
  type ListingFeeInvoiceView,
  type ListingFeeStandingView,
  type ListingView,
  type QuoteView,
} from '@officialjwise/property-booking-contracts';
import { JobRuns } from '../../src/common/jobs/job-runs';
import type { AppConfig } from '../../src/config/app-config';
import { FeeCollectionPauses } from '../../src/modules/fees/application/fee-collection-pauses';
import {
  ListingFeeLapseJob,
  ListingFeeStanding,
} from '../../src/modules/fees/application/fee-publication';
import { ListingLifecycle } from '../../src/modules/listings/public';
import { truncateAll } from '../database-harness';
import { feeAdministrator, scheduleFee, signedInAgain } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { STAY_START, localDay, stayWorld, type StayWorld } from '../support/stay-flows';

/**
 * The phase 7 journey over HTTP (ADR-0010, FEE-010, FEE-011, INV-D8): an
 * agency is refused publication while a fee is owed, is invoiced, pays in
 * the sandbox, and publishes; a guest reserves for free and the agency
 * accepts; the paid period ends unpaid, the listing leaves the public
 * surface at once, and the lapse job withdraws it. The guest's stay stands.
 * And, settled later on 2026-12-15, a period ending while fee collection is
 * off leaves the listing up until the time it had left has run.
 */
describe('an agency pays its listing fee, publishes, takes a free reservation, and lapses (phase 7 slice 5, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;

  const http = () => harness.http();
  const key = () => `key-${randomUUID()}`;
  const bearer = async (who: StayWorld['agent']) =>
    `Bearer ${(await signedInAgain(harness, who)).accessToken}`;

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    await scheduleFee(harness, await feeAdministrator(harness), 200_00, {
      intent: ListingIntent.ShortStay,
    });
    world = await stayWorld(harness, { publish: false });
  });

  it('refuses, invoices, takes payment, publishes, reserves for free, and comes down when the period ends unpaid', async () => {
    const agent = await bearer(world.agent);
    const guest = `Bearer ${world.guest.accessToken}`;
    const publication = api(`/listings/${world.listingId}/publications`);

    const refused = await http().post(publication).set('Authorization', agent).expect(422);
    expect(refused.body.error).toMatchObject({
      code: ErrorCode.PUBLISH_GATE_FAILED,
      unmetConditions: [PublishCondition.FeePaid],
    });

    const invoice = (
      await http()
        .post(api(`/listings/${world.listingId}/fee-invoices`))
        .set('Authorization', agent)
        .set('Idempotency-Key', key())
        .send({})
        .expect(201)
    ).body as ListingFeeInvoiceView;
    expect(invoice).toMatchObject({
      organizationId: world.agency,
      intent: ListingIntent.ShortStay,
      fee: { amountMinor: 200_00, currency: 'GHS' },
      period: { start: '2027-03-01', end: '2027-04-01', timeZone: 'Africa/Accra' },
    });
    const paid = (
      await http()
        .post(api(`/listing-fee-invoices/${invoice.id}/sandbox-payments`))
        .set('Authorization', agent)
        .set('Idempotency-Key', key())
        .send({ outcome: 'succeeded' })
        .expect(201)
    ).body as ListingFeeInvoiceView;
    expect(paid.status).toBe(ListingFeeInvoiceStatus.Paid);

    const published = (await http().post(publication).set('Authorization', agent).expect(201))
      .body as ListingView;
    expect(published.status).toBe(ListingStatus.Published);
    await http()
      .get(api(`/published-listings/${world.listingId}`))
      .expect(200);

    // A guest reserves for free; the agency accepts.
    const quote = (
      await http()
        .post(api('/stay-quotes'))
        .set('Authorization', guest)
        .send({
          listingId: world.listingId,
          arrival: localDay(harness, 10),
          departure: localDay(harness, 13),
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
    const requested = (
      await http()
        .post(api('/bookings'))
        .set('Authorization', guest)
        .set('Idempotency-Key', key())
        .send({ holdId: hold.id, acknowledgedTotal: quote.price.total })
        .expect(201)
    ).body as BookingView;
    expect(requested.payment.state).toBe(PaymentState.NotTaken);
    const accepted = (
      await http()
        .post(api(`/bookings/${requested.id}/decisions`))
        .set('Authorization', agent)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: 1, decision: 'accept' })
        .expect(201)
    ).body as BookingView;
    expect(accepted.status).toBe(BookingStatus.Confirmed);

    // The paid period ends with no renewal: off the public surface at once.
    harness.clock.set('2027-04-01T00:00:00.000Z');
    await http()
      .get(api(`/published-listings/${world.listingId}`))
      .expect(404);

    // The lapse job withdraws it, through the publish gate's withdrawal path.
    expect(await harness.moduleRef.get(ListingFeeLapseJob).run()).toMatchObject({
      outcome: 'succeeded',
      affected: 1,
    });
    const agentNow = await bearer(world.agent);
    const withdrawn = (
      await http()
        .get(api(`/listings/${world.listingId}`))
        .set('Authorization', agentNow)
        .expect(200)
    ).body as ListingView;
    expect(withdrawn).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal: { cause: ListingWithdrawalCause.FeeLapsed },
    });
    const again = await http().post(publication).set('Authorization', agentNow).expect(422);
    expect(again.body.error.unmetConditions).toEqual([PublishCondition.FeePaid]);

    // The guest's stay stands: a lapse takes the listing down, not the reservation.
    const stay = (
      await http()
        .get(api(`/bookings/${requested.id}`))
        .set('Authorization', await bearer(world.guest))
        .expect(200)
    ).body as BookingView;
    expect(stay.status).toBe(BookingStatus.Confirmed);
  });

  it('keeps the listing up while fee collection is off: its billing screen reads it overdue and paused, and it comes down only once the time it had left has run (settled 2026-12-15)', async () => {
    const agent = await bearer(world.agent);
    const invoice = (
      await http()
        .post(api(`/listings/${world.listingId}/fee-invoices`))
        .set('Authorization', agent)
        .set('Idempotency-Key', key())
        .send({})
        .expect(201)
    ).body as ListingFeeInvoiceView;
    await http()
      .post(api(`/listing-fee-invoices/${invoice.id}/sandbox-payments`))
      .set('Authorization', agent)
      .set('Idempotency-Key', key())
      .send({ outcome: 'succeeded' })
      .expect(201);
    await http()
      .post(api(`/listings/${world.listingId}/publications`))
      .set('Authorization', agent)
      .expect(201);

    // A worker deployed with fee collection off, and one with it on.
    const lapse = (collecting: boolean): ListingFeeLapseJob => {
      if (collecting) return harness.moduleRef.get(ListingFeeLapseJob);
      const off: AppConfig = {
        ...harness.config,
        features: { ...harness.config.features, payments: false },
      };
      return new ListingFeeLapseJob(
        harness.dataSource,
        harness.clock,
        off,
        harness.moduleRef.get(JobRuns),
        harness.moduleRef.get(ListingLifecycle),
        harness.moduleRef.get(ListingFeeStanding),
        harness.moduleRef.get(FeeCollectionPauses),
      );
    };
    const standing = async () =>
      (
        await http()
          .get(api(`/listings/${world.listingId}/fee-standing`))
          .set('Authorization', await bearer(world.agent))
          .expect(200)
      ).body as ListingFeeStandingView;
    const published = api(`/published-listings/${world.listingId}`);

    // Off from 29 March: three days of the month before the cover ends on 1 April are left.
    harness.clock.set('2027-03-29T00:00:00.000Z');
    expect(await lapse(false).run()).toMatchObject({ outcome: 'succeeded', affected: 0 });

    // The period ends. The listing stays on the public surface, and the job leaves it.
    harness.clock.set('2027-04-01T00:00:00.000Z');
    await http().get(published).expect(200);
    expect(await lapse(false).run()).toMatchObject({ outcome: 'succeeded', affected: 0 });
    expect(await standing()).toMatchObject({
      standing: 'overdue',
      owed: true,
      currentPeriod: null,
      paidUntil: null,
      responseWindow: null,
      overdue: {
        coverEndedOn: '2027-04-01',
        lapsesAt: '2027-04-04T00:00:00.000Z',
        secondsLeft: 3 * 86_400,
        paused: true,
        timeZone: 'Africa/Accra',
      },
    });

    // On again on 6 April: eight days off, so it comes down on 9 April, not 4 April.
    harness.clock.set('2027-04-06T00:00:00.000Z');
    expect(await lapse(true).run()).toMatchObject({ outcome: 'succeeded', affected: 0 });
    expect((await standing()).overdue).toMatchObject({
      lapsesAt: '2027-04-09T00:00:00.000Z',
      paused: false,
    });
    harness.clock.set('2027-04-08T23:59:59.000Z');
    await http().get(published).expect(200);
    harness.clock.set('2027-04-09T00:00:00.000Z');
    await http().get(published).expect(404);
    expect(await lapse(true).run()).toMatchObject({ outcome: 'succeeded', affected: 1 });
    expect(await standing()).toMatchObject({ standing: 'unpaid', overdue: null });
  });
});
