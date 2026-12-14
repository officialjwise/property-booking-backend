import { ListingStatus, ListingWithdrawalCause } from '@officialjwise/property-booking-contracts';
import { ListingEligibilitySweep } from '../../src/modules/listings/application/listing-jobs';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { signedInAgain } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';

/** Small, so a catalogue of a few listings spans several pages. */
const PAGE = 3;

/**
 * PROP-022, INV-D3: the eligibility sweep re-checks every published listing,
 * however many there are. Before phase 7 slice 6 it read the same oldest
 * page on every run, so a listing published after the first page was never
 * swept while the listings on that page stayed eligible. It now walks the
 * catalogue with a keyset cursor, a page per transaction.
 */
describe('the eligibility sweep covers a catalogue larger than one page (PROP-022, INV-D3)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  beforeAll(async () => {
    harness = await bootApplication('2027-03-14T09:00:00.000Z', { eligibilitySweepBatch: PAGE });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2027-03-14T09:00:00.000Z');
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
  });

  it('withdraws, in one run, lapsed listings published after the first pages of eligible ones', async () => {
    // Seven listings the owner holds, which stay eligible, published first:
    // they fill the first two pages and part of the third.
    const owned: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, await signedInAgain(harness, world.owner), listing);
      owned.push(listing);
      harness.clock.advanceSeconds(1);
    }
    // Then four the agency lists under its licence, which will run out by date.
    const agency: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const listing = await readyListing(harness, world, moderator, 'agency');
      await publish(harness, await signedInAgain(harness, world.agent), listing);
      agency.push(listing);
      harness.clock.advanceSeconds(1);
    }

    // The licence approval runs out by date; nothing has announced it.
    harness.clock.advanceDays(201);
    const run = await harness.moduleRef.get(ListingEligibilitySweep).run();
    expect(run).toMatchObject({ outcome: 'succeeded', examined: 11, affected: 4 });

    const rows = await harness.dataSource.query<
      Array<{ id: string; status: string; withdrawal_cause: string | null }>
    >(`SELECT id, status, withdrawal_cause FROM listings WHERE id = ANY($1::uuid[])`, [
      [...owned, ...agency],
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of owned) {
      expect(byId.get(id)).toMatchObject({ status: ListingStatus.Published });
    }
    for (const id of agency) {
      expect(byId.get(id)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.GateFailure,
      });
    }

    // A second run finds the owner's seven, still eligible, and nothing to do.
    expect(await harness.moduleRef.get(ListingEligibilitySweep).run()).toMatchObject({
      examined: 7,
      affected: 0,
    });
  });
});
