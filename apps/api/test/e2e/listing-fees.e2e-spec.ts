import {
  ErrorCode,
  FeeTaxTreatment,
  ListingFeeInvoiceStatus,
  ListingFeeStanding,
  ListingIntent,
  type CursorPage,
  type ListingFeeInvoiceView,
  type ListingFeeReceiptView,
  type ListingFeeView,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import { draftListing, feeAdministrator, scheduleFee } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { createOrganization, person } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';

const FEE = {
  intent: ListingIntent.LongTermRent,
  fee: { amountMinor: 150_00, currency: 'GHS' },
  taxTreatment: FeeTaxTreatment.None,
  reason: 'Launch pricing for long-term rentals',
};

/**
 * Listing fees over HTTP (ADR-0010, FEE-001 to FEE-009, FEE-014): a platform
 * administrator sets the fee, freshly re-authenticated, under an
 * `Idempotency-Key`; anyone reads it; the listing organization is invoiced at
 * the fee the server finds in force, pays in the sandbox, and reads a
 * receipt with one line and no tax line. A fee the client names is refused
 * before it reaches a use-case (INV-B11).
 */
describe('listing fees, from schedule to receipt (phase 7 slice 3, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld;
  let owner: string;
  let agent: string;

  const http = () => harness.http();

  beforeAll(async () => {
    harness = await bootHttpApplication(FEE_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(FEE_START);
    world = await catalogueWorld(harness);
    owner = `Bearer ${world.owner.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
  });

  it('is set by an administrator once per key, freshly re-authenticated, and read by anyone', async () => {
    const administrator = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
    const path = api('/admin/listing-fees');

    const unkeyed = await http()
      .post(path)
      .set('Authorization', administrator)
      .send(FEE)
      .expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);

    const set = await http()
      .post(path)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'listing-fee-e2e-1')
      .send(FEE)
      .expect(201);
    const view = set.body as ListingFeeView;
    expect(view).toMatchObject({
      intent: ListingIntent.LongTermRent,
      fee: { amountMinor: 150_00, currency: 'GHS' },
      taxTreatment: FeeTaxTreatment.None,
      standing: ListingFeeStanding.InForce,
    });
    const replay = await http()
      .post(path)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'listing-fee-e2e-1')
      .send(FEE)
      .expect(201);
    expect(replay.body).toEqual(set.body);

    // Anyone may read what fees apply, with or without a session.
    const listed = (await http().get(api('/listing-fees')).expect(200))
      .body as CursorPage<ListingFeeView>;
    expect(listed.items).toEqual([view]);

    for (const body of [
      { ...FEE, fee: { amountMinor: 0, currency: 'GHS' } },
      { ...FEE, fee: { amountMinor: 150.5, currency: 'GHS' } },
      { ...FEE, taxTreatment: 'vat' },
      { ...FEE, tax: { amountMinor: 0, currency: 'GHS' } },
    ]) {
      const refused = await http()
        .post(path)
        .set('Authorization', administrator)
        .set('Idempotency-Key', `listing-fee-e2e-${JSON.stringify(body).length}`)
        .send(body)
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }

    // Nobody else sets a fee, and an administrator only freshly re-authenticated.
    for (const who of [owner, agent]) {
      const refused = await http()
        .post(path)
        .set('Authorization', who)
        .set('Idempotency-Key', 'listing-fee-e2e-member')
        .send(FEE)
        .expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    harness.clock.advanceMinutes(6);
    const stale = await http()
      .post(path)
      .set('Authorization', administrator)
      .set('Idempotency-Key', 'listing-fee-e2e-stale')
      .send({ ...FEE, fee: { amountMinor: 200_00, currency: 'GHS' } })
      .expect(403);
    expect(stale.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    const [count] = await harness.dataSource.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM listing_fees',
    );
    expect(count!.count).toBe(1);
  });

  it('invoices the listing organization at the fee in force, takes the sandbox payment once, and gives a receipt with no tax line', async () => {
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    const listingId = await draftListing(harness, world);
    const invoices = api(`/listings/${listingId}/fee-invoices`);

    // The fee is the server's to find: a client that names one is refused.
    for (const body of [
      { amount: { amountMinor: 1, currency: 'GHS' } },
      { fee: { amountMinor: 1, currency: 'GHS' } },
      { listingFeeId: '00000000-0000-4000-8000-000000000000' },
    ]) {
      const refused = await http()
        .post(invoices)
        .set('Authorization', owner)
        .set('Idempotency-Key', `invoice-e2e-${Object.keys(body)[0]}`)
        .send(body)
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const unkeyed = await http().post(invoices).set('Authorization', owner).send({}).expect(400);
    expect(unkeyed.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);

    const issued = (
      await http()
        .post(invoices)
        .set('Authorization', owner)
        .set('Idempotency-Key', 'invoice-e2e-1')
        .send({})
        .expect(201)
    ).body as ListingFeeInvoiceView;
    expect(issued).toMatchObject({
      listingId,
      organizationId: world.ownerOrganization,
      intent: ListingIntent.LongTermRent,
      status: ListingFeeInvoiceStatus.Issued,
      period: { start: '2027-03-14', end: '2027-04-14', timeZone: 'Africa/Accra' },
      fee: { amountMinor: 150_00, currency: 'GHS' },
      taxTreatment: FeeTaxTreatment.None,
      tax: { amountMinor: 0, currency: 'GHS' },
      total: { amountMinor: 150_00, currency: 'GHS' },
      paidAt: null,
    });
    const again = await http()
      .post(invoices)
      .set('Authorization', owner)
      .set('Idempotency-Key', 'invoice-e2e-2')
      .send({})
      .expect(409);
    expect(again.body.error.code).toBe(ErrorCode.LISTING_FEE_INVOICE_OPEN);

    const unpaidReceipt = await http()
      .get(api(`/listing-fee-invoices/${issued.id}/receipt`))
      .set('Authorization', owner)
      .expect(409);
    expect(unpaidReceipt.body.error.code).toBe(ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID);

    const pay = () =>
      http()
        .post(api(`/listing-fee-invoices/${issued.id}/sandbox-payments`))
        .set('Authorization', owner)
        .set('Idempotency-Key', 'invoice-e2e-pay')
        .send({ outcome: 'succeeded' })
        .expect(201);
    const paid = (await pay()).body as ListingFeeInvoiceView;
    expect(paid).toMatchObject({ id: issued.id, status: ListingFeeInvoiceStatus.Paid });
    expect((await pay()).body).toEqual(paid);

    const receipt = (
      await http()
        .get(api(`/listing-fee-invoices/${issued.id}/receipt`))
        .set('Authorization', owner)
        .expect(200)
    ).body as ListingFeeReceiptView;
    expect(receipt.lines).toHaveLength(1);
    expect(receipt.lines[0]!.amount).toEqual({ amountMinor: 150_00, currency: 'GHS' });
    expect(receipt.total).toEqual({ amountMinor: 150_00, currency: 'GHS' });
    expect(JSON.stringify(receipt).toLowerCase()).not.toContain('tax');

    const listed = (await http().get(invoices).set('Authorization', owner).expect(200))
      .body as CursorPage<ListingFeeInvoiceView>;
    expect(listed.items.map((item) => item.id)).toEqual([issued.id]);
    const [periods] = await harness.dataSource.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM listing_fee_periods',
    );
    expect(periods!.count).toBe(1);
  });

  it('hides an organization’s invoices from everyone outside it, and refuses a session-less caller', async () => {
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    const listingId = await draftListing(harness, world);
    const issued = (
      await http()
        .post(api(`/listings/${listingId}/fee-invoices`))
        .set('Authorization', owner)
        .set('Idempotency-Key', 'invoice-e2e-hidden')
        .send({})
        .expect(201)
    ).body as ListingFeeInvoiceView;

    // The agency holds a mandate over the property, not membership of its owner;
    // the rival is another organization's administrator.
    const founder = await person(harness, 'admin@rival-fees.test');
    await createOrganization(harness, founder, {
      legalName: 'Rival Fees Ltd',
      displayName: 'Rival Fees',
    });
    const rival = `Bearer ${founder.accessToken}`;
    for (const path of [
      `/listing-fee-invoices/${issued.id}`,
      `/listing-fee-invoices/${issued.id}/receipt`,
      `/listings/${listingId}/fee-invoices`,
    ]) {
      for (const outsider of [agent, rival]) {
        const hidden = await http().get(api(path)).set('Authorization', outsider).expect(404);
        expect(hidden.body.error.code).toBe(ErrorCode.NOT_FOUND);
      }
      await http().get(api(path)).expect(401);
    }
    for (const path of [
      `/listings/${listingId}/fee-invoices`,
      `/listing-fee-invoices/${issued.id}/sandbox-payments`,
    ]) {
      for (const [name, outsider] of [
        ['agent', agent],
        ['rival', rival],
      ] as const) {
        await http()
          .post(api(path))
          .set('Authorization', outsider)
          .set('Idempotency-Key', `invoice-e2e-${name}-${path.length}`)
          .send(path.endsWith('payments') ? { outcome: 'succeeded' } : {})
          .expect(404);
      }
    }
    const [paid] = await harness.dataSource.query<Array<{ count: number }>>(
      "SELECT count(*)::int AS count FROM listing_fee_invoices WHERE status <> 'issued'",
    );
    expect(paid!.count).toBe(0);
  });
});
