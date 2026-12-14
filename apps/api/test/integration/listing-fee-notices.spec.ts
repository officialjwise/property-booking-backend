import { OrganizationNoticeKind } from '@officialjwise/property-booking-contracts';
import { ListingFeeReminderJob } from '../../src/modules/fees/application/fee-notices';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import {
  applyFeeEvent,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';

/**
 * Fee notices to the listing organization, through the outbox (MSG-012 to
 * MSG-020, reread for fees): an invoice issued, an invoice paid, a period
 * about to end with nothing paid after it. A chargeback's notice is proven
 * with the chargeback, and a lapse's is the listing module's
 * `listing_withdrawn` with the cause `fee_lapsed`.
 */
describe('listing fee notices (MSG-012 to MSG-020, fees)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let listing: string;

  const notices = () =>
    harness.dataSource.query<
      Array<{ kind: string; reference_id: string; details: Record<string, string> }>
    >(
      `SELECT kind, reference_id, details FROM organization_notices
        WHERE organization_id = $1 AND kind LIKE 'listing_fee_%' ORDER BY created_at, kind`,
      [world.ownerOrganization],
    );
  const payNext = async (): Promise<ListingFeeInvoiceEntity> => {
    const { invoice } = await issueInvoice(
      harness,
      await signedInAgain(harness, world.owner),
      listing,
    );
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    return invoice;
  };
  const remind = () => harness.moduleRef.get(ListingFeeReminderJob).run();
  const at = (date: string) => harness.clock.set(`${date}T10:00:00.000Z`);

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
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    listing = await readyListing(harness, world, moderator, 'owner');
  });

  it('tells the organization an invoice was issued and paid, once each however often delivered', async () => {
    const invoice = await payNext();
    await harness.deliverOutbox();
    await harness.deliverOutbox();
    expect(await notices()).toEqual([
      {
        kind: OrganizationNoticeKind.ListingFeeInvoiceIssued,
        reference_id: listing,
        details: { invoiceId: invoice.id, periodStart: '2027-03-14', periodEnd: '2027-04-14' },
      },
      {
        kind: OrganizationNoticeKind.ListingFeeInvoicePaid,
        reference_id: listing,
        details: { invoiceId: invoice.id, periodStart: '2027-03-14', periodEnd: '2027-04-14' },
      },
    ]);
  });

  it('reminds once when a published listing’s period ends within the reminder days and nothing follows it', async () => {
    await payNext();
    await publish(harness, await signedInAgain(harness, world.owner), listing);

    at('2027-04-06');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-07');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    await harness.deliverOutbox();
    expect((await notices()).filter((notice) => notice.kind.endsWith('period_ending'))).toEqual([
      {
        kind: OrganizationNoticeKind.ListingFeePeriodEnding,
        reference_id: listing,
        details: expect.objectContaining({ endsOn: '2027-04-14' }) as unknown,
      },
    ]);
  });

  it('does not remind a period a renewal already follows', async () => {
    await payNext();
    await publish(harness, await signedInAgain(harness, world.owner), listing);
    at('2027-04-01');
    await payNext();
    at('2027-04-08');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
  });
});
