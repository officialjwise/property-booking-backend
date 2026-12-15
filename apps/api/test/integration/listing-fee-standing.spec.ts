import {
  ErrorCode,
  ListingIntent,
  OrganizationRole,
  PlatformRole,
  PriceBasis,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import { GetListingFeeStandingUseCase } from '../../src/modules/fees/application/fee-standing.use-cases';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { presentStanding } from '../../src/modules/fees/api/presenters';
import { UpdateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import {
  applyDispute,
  applyFeeEvent,
  disputeEvent,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson, type Person } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';

/**
 * FEE-020, the read the frontend's billing screens need: a listing's fee
 * standing, what is owed, the current period, and a response window's time
 * left. And FEE-018, the product owner's answer of 2026-12-13: a fee is per
 * intent, in the billing currency, so a listing repriced into another
 * currency owes exactly what it owed before.
 */
describe('a listing’s fee standing (FEE-020) and the billing currency (FEE-018)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  const view = async (who: Person, listingId: string) =>
    presentStanding(
      await harness.moduleRef
        .get(GetListingFeeStandingUseCase)
        .execute(await (await signedInAgain(harness, who)).subject(), listingId),
    );
  const staffView = async (who: Person, listingId: string) =>
    presentStanding(
      await harness.moduleRef
        .get(GetListingFeeStandingUseCase)
        .execute(await who.subject(), listingId),
    );
  const publishNow = async (listingId: string) =>
    publish(harness, await signedInAgain(harness, world.owner), listingId);
  const invoiceNow = async (listingId: string) =>
    issueInvoice(harness, await signedInAgain(harness, world.owner), listingId);
  const payNext = async (listingId: string): Promise<ListingFeeInvoiceEntity> => {
    const { invoice } = await invoiceNow(listingId);
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    return invoice;
  };
  const firstFee = async () => scheduleFee(harness, await feeAdministrator(harness), 150_00);
  const at = (date: string, time = '10:00:00') =>
    harness.clock.set(new Date(`${date}T${time}.000Z`).toISOString());

  beforeAll(async () => {
    harness = await bootApplication(FEE_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(FEE_START);
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
  });

  it('says nothing is owed while no fee is scheduled for the listing’s intent', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    expect(await view(world.owner, listing)).toEqual({
      listingId: listing,
      asOf: harness.clock.now().toISOString(),
      standing: 'not_owed',
      owed: false,
      fee: null,
      currentPeriod: null,
      paidUntil: null,
      responseWindow: null,
      overdue: null,
      openInvoice: null,
    });
  });

  it('counts down a response window in whole seconds, to the start of its last day’s morrow where the property is', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publishNow(listing);
    harness.clock.advanceSeconds(1);
    await firstFee();
    const { invoice } = await invoiceNow(listing);

    at('2027-04-13', '23:59:00');
    expect(await view(world.owner, listing)).toMatchObject({
      standing: 'response_window',
      owed: true,
      fee: { amountMinor: 150_00, currency: 'GHS' },
      currentPeriod: null,
      paidUntil: null,
      responseWindow: {
        endsOn: '2027-04-14',
        endsAt: '2027-04-14T00:00:00.000Z',
        secondsLeft: 60,
        paused: false,
        timeZone: 'Africa/Accra',
      },
      overdue: null,
      openInvoice: {
        id: invoice.id,
        total: { amountMinor: 150_00, currency: 'GHS' },
        period: { start: '2027-03-14', end: '2027-04-14', timeZone: 'Africa/Accra' },
      },
    });
    at('2027-04-14', '00:00:00');
    expect(await view(world.owner, listing)).toMatchObject({
      standing: 'unpaid',
      responseWindow: null,
    });
  });

  it('shows the paid period covering today, and pays until the end of a renewal that follows on', async () => {
    await firstFee();
    const listing = await readyListing(harness, world, moderator, 'owner');
    const first = await payNext(listing);
    await publishNow(listing);
    expect(await view(world.owner, listing)).toMatchObject({
      standing: 'paid',
      owed: true,
      currentPeriod: {
        start: '2027-03-14',
        end: '2027-04-14',
        timeZone: 'Africa/Accra',
        invoiceId: first.id,
      },
      paidUntil: '2027-04-14',
      responseWindow: null,
      openInvoice: null,
    });

    at('2027-04-01');
    await payNext(listing);
    expect(await view(world.owner, listing)).toMatchObject({
      currentPeriod: { invoiceId: first.id },
      paidUntil: '2027-05-14',
    });
  });

  it('shows a charged-back listing unpaid from the day it was charged back (FEE-019)', async () => {
    await firstFee();
    const listing = await readyListing(harness, world, moderator, 'owner');
    const invoice = await payNext(listing);
    at('2027-03-20');
    await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
    expect(await view(world.owner, listing)).toMatchObject({
      standing: 'unpaid',
      currentPeriod: null,
      paidUntil: null,
    });
  });

  it('is read by the listing organization’s members and invoice staff, and concealed from everyone else', async () => {
    await firstFee();
    const listing = await readyListing(harness, world, moderator, 'owner');
    const reader = await person(harness, 'reader@owner.test');
    await addMember(
      harness,
      world.owner,
      world.ownerOrganization,
      reader,
      OrganizationRole.ReadOnly,
    );
    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    expect(await view(reader, listing)).toMatchObject({ standing: 'unpaid' });
    expect(await staffView(support, listing)).toMatchObject({ standing: 'unpaid' });

    const stranger = await person(harness, 'stranger@elsewhere.test');
    await expect(view(stranger, listing)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(view(world.agent, listing)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  /* ========================================================= FEE-018, repricing */

  it('owes exactly what it owed before when the listing is repriced into another currency', async () => {
    await firstFee();
    const repriced = await readyListing(harness, world, moderator, 'owner');
    const untouched = await readyListing(harness, world, moderator, 'owner');
    await payNext(repriced);
    await payNext(untouched);
    const before = await view(world.owner, repriced);

    await harness.moduleRef
      .get(UpdateListingUseCase)
      .execute(await (await signedInAgain(harness, world.owner)).subject(), repriced, {
        price: {
          amount: { amountMinor: 1_200_00, currency: asCurrencyCode('USD') },
          basis: PriceBasis.PerMonth,
        },
      });
    const repricedRows = await harness.dataSource.query<Array<{ price_currency: string }>>(
      `SELECT price_currency FROM listings WHERE id = $1`,
      [repriced],
    );
    const priceCurrency = repricedRows[0]!.price_currency;
    expect(priceCurrency).toBe('USD');

    // The same standing, fee, period and paid-until, figure for figure.
    const after = await view(world.owner, repriced);
    expect({ ...after, asOf: before.asOf }).toEqual(before);

    // Its next invoice is the untouched listing's, to the minor unit and the currency.
    at('2027-04-01');
    const next = (await invoiceNow(repriced)).invoice;
    const control = (await invoiceNow(untouched)).invoice;
    const figures = (invoice: ListingFeeInvoiceEntity) => ({
      currency: invoice.currency,
      fee: invoice.feeAmountMinor,
      tax: invoice.taxAmountMinor,
      total: invoice.totalAmountMinor,
      listingFeeId: invoice.listingFeeId,
      period: [invoice.periodStart, invoice.periodEnd],
    });
    expect(figures(next)).toEqual(figures(control));
    expect(figures(next)).toMatchObject({ currency: 'GHS', total: '15000' });
  });

  it('owes nothing for an intent with no fee, whatever the listing is priced in', async () => {
    await firstFee();
    const sale = await readyListing(harness, world, moderator, 'owner', {
      intent: ListingIntent.Sale,
      price: {
        amount: { amountMinor: 2_500_000_00, currency: asCurrencyCode('USD') },
        basis: PriceBasis.TotalSalePrice,
      },
    });
    expect(await view(world.owner, sale)).toMatchObject({ standing: 'not_owed', fee: null });
  });
});
