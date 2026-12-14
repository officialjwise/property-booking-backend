import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  ListingFeeDisputeStatus,
  ListingFeeInvoiceStatus,
  PlatformRole,
  type CursorPage,
  type FeeReconciliationItemView,
  type FeeReconciliationRunView,
  type ListingFeeDisputeDetailView,
  type ListingFeeDisputeView,
  type ListingFeeInvoiceView,
  type ListingFeeStandingView,
} from '@officialjwise/property-booking-contracts';
import { SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import { draftListing, feeAdministrator, scheduleFee } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { createOrganization, person, staffPerson } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';
const TODAY = '2027-03-14';
const GHS = (amountMinor: number) => ({ amountMinor, currency: 'GHS' });

/**
 * Phase 7 slice 6 over HTTP: the billing screen's read of a listing's fee
 * standing (FEE-020), a chargeback worked to its outcome by finance with
 * evidence drawn from stored records (PAY-053, PAY-054, FEE-019), and a
 * reconciliation run that answers the same twice and feeds the finance
 * queue (PAY-050 to PAY-052). Each refuses everyone it is not for.
 */
describe('listing fee standing, disputes and reconciliation (phase 7 slice 6, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld;
  let owner: string;
  let agent: string;
  let finance: string;

  const http = () => harness.http();
  const key = () => `key-${randomUUID()}`;
  const sandbox = () => harness.app.get(SandboxPaymentGateway);

  const standingOf = async (listingId: string, as = owner) =>
    (
      await http()
        .get(api(`/listings/${listingId}/fee-standing`))
        .set('Authorization', as)
        .expect(200)
    ).body as ListingFeeStandingView;

  const issue = async (listingId: string) =>
    (
      await http()
        .post(api(`/listings/${listingId}/fee-invoices`))
        .set('Authorization', owner)
        .set('Idempotency-Key', key())
        .send({})
        .expect(201)
    ).body as ListingFeeInvoiceView;

  const pay = async (invoiceId: string) =>
    (
      await http()
        .post(api(`/listing-fee-invoices/${invoiceId}/sandbox-payments`))
        .set('Authorization', owner)
        .set('Idempotency-Key', key())
        .send({ outcome: 'succeeded' })
        .expect(201)
    ).body as ListingFeeInvoiceView;

  const dispute = (invoiceId: string, outcome: string, as = finance) =>
    http()
      .post(api(`/listing-fee-invoices/${invoiceId}/sandbox-disputes`))
      .set('Authorization', as)
      .set('Idempotency-Key', key())
      .send({ outcome });

  beforeAll(async () => {
    harness = await bootHttpApplication(FEE_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    sandbox().resetSettlement();
    harness.clock.set(FEE_START);
    world = await catalogueWorld(harness);
    owner = `Bearer ${world.owner.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
    finance = `Bearer ${
      (
        await staffPerson(harness, `finance-${randomUUID()}@platform.test`, [
          PlatformRole.FinanceOperator,
        ])
      ).accessToken
    }`;
  });

  it('tells the billing screen whether anything is owed, what is paid, and what awaits payment, and nobody outside the organization (FEE-020)', async () => {
    const listingId = await draftListing(harness, world);

    // No fee scheduled: nothing is owed.
    expect(await standingOf(listingId)).toMatchObject({
      listingId,
      standing: 'not_owed',
      owed: false,
      fee: null,
      currentPeriod: null,
      paidUntil: null,
      responseWindow: null,
      openInvoice: null,
    });

    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    expect(await standingOf(listingId)).toMatchObject({
      standing: 'unpaid',
      owed: true,
      fee: GHS(150_00),
      currentPeriod: null,
      openInvoice: null,
    });

    const invoice = await issue(listingId);
    expect((await standingOf(listingId)).openInvoice).toEqual({
      id: invoice.id,
      total: GHS(150_00),
      period: { start: TODAY, end: '2027-04-14', timeZone: 'Africa/Accra' },
    });

    await pay(invoice.id);
    const paid = await standingOf(listingId);
    expect(paid).toMatchObject({
      standing: 'paid',
      owed: true,
      currentPeriod: {
        invoiceId: invoice.id,
        start: TODAY,
        end: '2027-04-14',
        timeZone: 'Africa/Accra',
      },
      paidUntil: '2027-04-14',
      responseWindow: null,
      openInvoice: null,
    });
    expect(paid.asOf).toBe(harness.clock.now().toISOString());

    // The agency holds a mandate, not membership; the rival is another
    // organization's administrator. Neither learns the listing exists.
    const founder = await person(harness, 'admin@rival-standing.test');
    await createOrganization(harness, founder, {
      legalName: 'Rival Standing Ltd',
      displayName: 'Rival Standing',
    });
    for (const outsider of [agent, `Bearer ${founder.accessToken}`]) {
      const hidden = await http()
        .get(api(`/listings/${listingId}/fee-standing`))
        .set('Authorization', outsider)
        .expect(404);
      expect(hidden.body.error.code).toBe(ErrorCode.NOT_FOUND);
    }
    await http()
      .get(api(`/listings/${listingId}/fee-standing`))
      .expect(401);
  });

  it('lets finance work a chargeback to its outcome, with evidence from stored records, and ends the listing’s standing (PAY-053, PAY-054, FEE-019)', async () => {
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    const listingId = await draftListing(harness, world);
    const invoice = await issue(listingId);
    await pay(invoice.id);

    // Only finance staff report a dispute, read one, or answer it.
    for (const outsider of [owner, agent]) {
      const refused = await dispute(invoice.id, 'opened', outsider).expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
      await http()
        .get(api('/admin/listing-fee-disputes'))
        .set('Authorization', outsider)
        .expect(403);
    }

    const opened = (await dispute(invoice.id, 'opened').expect(201))
      .body as ListingFeeDisputeDetailView;
    expect(opened).toMatchObject({
      invoiceId: invoice.id,
      listingId,
      organizationId: world.ownerOrganization,
      status: ListingFeeDisputeStatus.Open,
      amount: GHS(150_00),
      chargeback: null,
      evidence: null,
    });
    const listed = (
      await http().get(api('/admin/listing-fee-disputes')).set('Authorization', finance).expect(200)
    ).body as CursorPage<ListingFeeDisputeView>;
    expect(listed.items.map((item) => item.id)).toEqual([opened.id]);

    const evidencePath = api(`/admin/listing-fee-disputes/${opened.id}/evidence`);
    await http()
      .post(evidencePath)
      .set('Authorization', owner)
      .send({ note: 'Not theirs to send.' })
      .expect(403);
    const answered = (
      await http()
        .post(evidencePath)
        .set('Authorization', finance)
        .send({ note: 'The organization paid for the period it published in.' })
        .expect(201)
    ).body as ListingFeeDisputeDetailView;
    expect(answered.status).toBe(ListingFeeDisputeStatus.EvidenceSubmitted);
    expect(answered.evidence).toMatchObject({
      invoice: { id: invoice.id, status: ListingFeeInvoiceStatus.Paid, total: GHS(150_00) },
      scheduledFee: { fee: GHS(150_00) },
      period: { start: TODAY, end: '2027-04-14' },
    });
    expect(answered.evidence!.ledgerPostings).toHaveLength(1);
    expect(answered.evidence!.digest).toMatch(/^[0-9a-f]{64}$/);
    const twice = await http()
      .post(evidencePath)
      .set('Authorization', finance)
      .send({ note: 'Again.' })
      .expect(409);
    expect(twice.body.error.code).toBe(ErrorCode.LISTING_FEE_DISPUTE_STATE_INVALID);

    const lost = (await dispute(invoice.id, 'lost').expect(201))
      .body as ListingFeeDisputeDetailView;
    expect(lost.status).toBe(ListingFeeDisputeStatus.Lost);
    expect(lost.chargeback).toMatchObject({ periodEndedOn: TODAY });
    expect(lost.chargeback!.reversalPostingId).not.toBeNull();
    // The evidence submitted stays as it was submitted.
    expect(lost.evidence).toEqual(answered.evidence);

    const read = (
      await http()
        .get(api(`/admin/listing-fee-disputes/${opened.id}`))
        .set('Authorization', finance)
        .expect(200)
    ).body as ListingFeeDisputeDetailView;
    expect(read).toEqual(lost);

    // The period the payment bought ended today, so nothing covers today.
    expect(await standingOf(listingId)).toMatchObject({
      standing: 'unpaid',
      currentPeriod: null,
      paidUntil: null,
    });
  });

  it('reconciles a day twice with one answer, queues what disagrees, and takes a resolution once (PAY-050 to PAY-052)', async () => {
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    const first = await issue(await draftListing(harness, world));
    await pay(first.id);
    const second = await issue(
      await draftListing(harness, world, { title: 'A second house in Airport Residential' }),
    );
    await pay(second.id);
    const [reference] = await harness.dataSource.query<Array<{ ref: string }>>(
      `SELECT provider_reference AS ref FROM listing_fee_invoices WHERE id = $1`,
      [second.id],
    );
    sandbox().omitFromSettlement(`sbx_evt_${reference!.ref}_succeeded`);

    const runs = api('/admin/fee-reconciliation-runs');
    for (const outsider of [owner, agent]) {
      await http()
        .post(runs)
        .set('Authorization', outsider)
        .send({ settlementDate: TODAY })
        .expect(403);
      await http()
        .get(api('/admin/fee-reconciliation-items'))
        .set('Authorization', outsider)
        .expect(403);
    }

    const run = (
      await http()
        .post(runs)
        .set('Authorization', finance)
        .send({ settlementDate: TODAY })
        .expect(201)
    ).body as FeeReconciliationRunView;
    expect(run).toMatchObject({
      settlementDate: TODAY,
      matched: 1,
      mismatched: 0,
      missing: 1,
      unexpected: 0,
      replayed: false,
    });
    const again = (
      await http()
        .post(runs)
        .set('Authorization', finance)
        .send({ settlementDate: TODAY })
        .expect(201)
    ).body as FeeReconciliationRunView;
    expect(again).toEqual({ ...run, replayed: true });

    const future = await http()
      .post(runs)
      .set('Authorization', finance)
      .send({ settlementDate: '2027-03-15' })
      .expect(422);
    expect(future.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);

    const queue = (
      await http()
        .get(api('/admin/fee-reconciliation-items'))
        .set('Authorization', finance)
        .expect(200)
    ).body as CursorPage<FeeReconciliationItemView>;
    expect(queue.items).toHaveLength(1);
    const [item] = queue.items;
    expect(item).toMatchObject({
      origin: 'settlement',
      outcome: 'missing',
      invoiceId: second.id,
      platformAmount: GHS(150_00),
      providerAmount: null,
      ageDays: 0,
      resolution: null,
    });

    const resolution = api(`/admin/fee-reconciliation-items/${item!.id}/resolutions`);
    await http()
      .post(resolution)
      .set('Authorization', owner)
      .send({ note: 'Not theirs to resolve.' })
      .expect(403);
    const resolved = (
      await http()
        .post(resolution)
        .set('Authorization', finance)
        .send({ note: 'The provider settles it tomorrow.' })
        .expect(201)
    ).body as FeeReconciliationItemView;
    expect(resolved.resolution).toMatchObject({ note: 'The provider settles it tomorrow.' });
    const twice = await http()
      .post(resolution)
      .set('Authorization', finance)
      .send({ note: 'Again.' })
      .expect(409);
    expect(twice.body.error.code).toBe(ErrorCode.RECONCILIATION_ITEM_NOT_OPEN);

    const open = (
      await http()
        .get(api('/admin/fee-reconciliation-items'))
        .set('Authorization', finance)
        .expect(200)
    ).body as CursorPage<FeeReconciliationItemView>;
    expect(open.items).toEqual([]);
  });
});
