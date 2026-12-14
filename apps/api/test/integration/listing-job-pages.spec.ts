import {
  ListingStatus,
  ListingWithdrawalCause,
  OrganizationNoticeKind,
  PlatformRole,
} from '@officialjwise/property-booking-contracts';
import {
  ListingFeeBillingJob,
  ListingFeeLapseJob,
} from '../../src/modules/fees/application/fee-publication';
import { ListingExpiryJob } from '../../src/modules/listings/application/listing-jobs';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { feeAdministrator, scheduleFee, signedInAgain } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson, type Person } from '../support/organization-flows';

/** Small, so a catalogue of a few listings spans several pages. */
const PAGE = 3;
const START = '2027-03-14T09:00:00.000Z';

/**
 * Phase 7 slice 7: the listing expiry, fee lapse and fee billing jobs each
 * reach every listing due, however many there are. Until this slice each
 * read one page of 200 a run:
 *
 * - **Billing:** a listing it could not invoice stayed at the head of that
 *   page, so past a page of those nothing behind them was ever invoiced, and
 *   its fee was never asked for.
 * - **Expiry:** a warned listing stays due until it expires, so a page of
 *   warned listings kept every later one from its warning.
 * - **Lapse:** a lapsed listing past the first page stayed `published` in its
 *   row, hidden by every read, until a later run reached it.
 *
 * Each now walks every page by a keyset cursor. Each case below fails on the
 * one-page code; the evidence file records by how much.
 */
describe('the listing jobs cover a catalogue larger than one page (PROP-016, FEE-011, ADR-0010)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const statuses = async (ids: readonly string[]) =>
    (
      await query<Array<{ status: string; withdrawal_cause: string | null }>>(
        `SELECT status, withdrawal_cause FROM listings WHERE id = ANY($1::uuid[])`,
        [ids],
      )
    ).map((row) => `${row.status}:${row.withdrawal_cause ?? ''}`);
  /** Publishes `n` of the owner's listings, a second apart, and returns them. */
  const published = async (n: number): Promise<string[]> => {
    const ids: string[] = [];
    for (let index = 0; index < n; index += 1) {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, await signedInAgain(harness, world.owner), listing);
      ids.push(listing);
      harness.clock.advanceSeconds(1);
    }
    return ids;
  };

  beforeAll(async () => {
    harness = await bootApplication(START, { jobBatch: PAGE });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
  });

  it('expiry: warns listings queued behind a page of ones already warned, and expires them all in one run', async () => {
    const expiry = () => harness.moduleRef.get(ListingExpiryJob).run();
    const warned = (ids: readonly string[]) =>
      query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM listings WHERE id = ANY($1::uuid[]) AND expiry_warned_at IS NOT NULL`,
        [ids],
      ).then((rows) => rows[0]!.n);

    // Four expire 90 days on; three published two days later expire two days after them.
    const first = await published(4);
    harness.clock.advanceDays(2);
    // Two days on, sessions have expired: sign the people who list in again.
    world = { ...world, owner: await signedInAgain(harness, world.owner) };
    moderator = await staffPerson(harness, 'moderator-later@platform.test', [
      PlatformRole.Moderator,
    ]);
    const later = await published(3);

    // Seven days before the first four end: they are warned, all in one run.
    harness.clock.set('2027-06-05T10:00:00.000Z');
    expect(await expiry()).toMatchObject({ outcome: 'succeeded', examined: 4, affected: 4 });
    expect(await warned(first)).toBe(4);

    // Now the later three are due their warning, behind four warned ones that
    // have not yet expired.
    harness.clock.set('2027-06-07T10:00:00.000Z');
    expect(await expiry()).toMatchObject({ outcome: 'succeeded', examined: 7, affected: 3 });
    expect(await warned(later)).toBe(3);

    // The first four reach their end, and all expire in one run.
    harness.clock.set('2027-06-12T10:00:00.000Z');
    expect(await expiry()).toMatchObject({ outcome: 'succeeded', examined: 7, affected: 4 });
    expect(await statuses(first)).toEqual(Array(4).fill(`${ListingStatus.Expired}:`));
    expect(await statuses(later)).toEqual(Array(3).fill(`${ListingStatus.Published}:`));
    const [expiring] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM organization_notices WHERE kind = $1`,
      [OrganizationNoticeKind.ListingExpiring],
    );
    expect(expiring!.n).toBe(7);
  });

  it('billing: invoices every listing in its response window in one run, past the first page', async () => {
    const catalogue = await published(7);
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);

    const billing = harness.moduleRef.get(ListingFeeBillingJob);
    expect(await billing.run()).toMatchObject({ outcome: 'succeeded', examined: 7, affected: 7 });
    const [issued] = await query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM listing_fee_invoices
        WHERE listing_id = ANY($1::uuid[]) AND status = 'issued' AND issued_by IS NULL`,
      [catalogue],
    );
    expect(issued!.n).toBe(7);
    // Each now has an open invoice, so the next run finds nothing.
    expect(await billing.run()).toMatchObject({ examined: 0, affected: 0 });
  });

  it('lapse: withdraws every listing whose window ended unpaid in one run, past the first page', async () => {
    const catalogue = await published(7);
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);

    // The response window is one month; a day after it, all seven are unpaid.
    harness.clock.set('2027-04-15T10:00:00.000Z');
    const lapse = harness.moduleRef.get(ListingFeeLapseJob);
    expect(await lapse.run()).toMatchObject({ outcome: 'succeeded', examined: 7, affected: 7 });
    expect(await statuses(catalogue)).toEqual(
      Array(7).fill(`${ListingStatus.Withdrawn}:${ListingWithdrawalCause.FeeLapsed}`),
    );
    expect(await lapse.run()).toMatchObject({ examined: 0, affected: 0 });
  });
});
