import { ErrorCode, ListingIntent } from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { CloseAccountUseCase } from '../../src/modules/identity/application/closure/close-account.use-case';
import { SavedListings } from '../../src/modules/search/application/saved-listings.use-cases';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { leadWorld, type LeadWorld } from '../support/lead-flows';
import { person } from '../support/organization-flows';

/** One person's shortlist (SEA-034). */
describe('saved listings (SEA-034)', () => {
  let harness: ApplicationHarness;
  let world: LeadWorld;
  let seeker: UserSubject;
  let saved: SavedListings;

  const ids = async (who: UserSubject, query = {}) =>
    (await saved.list(who, query)).items.map((item) => item.listingId as string);

  beforeAll(async () => {
    harness = await bootApplication('2026-12-01T09:00:00.000Z');
    saved = harness.moduleRef.get(SavedListings);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-12-01T09:00:00.000Z');
    world = await leadWorld(harness);
    await harness.deliverOutbox();
    seeker = await world.seeker.subject();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('saves once however often it is asked, lists newest first, and removes', async () => {
    const first = await saved.save(seeker, world.rentListingId);
    expect(first.listing).toMatchObject({
      listingId: world.rentListingId,
      intent: ListingIntent.LongTermRent,
    });
    harness.clock.advanceMs(1_000);
    await Promise.all([
      saved.save(seeker, world.rentListingId),
      saved.save(seeker, world.rentListingId),
      saved.save(seeker, world.saleListingId),
    ]);
    expect(await ids(seeker)).toEqual([world.saleListingId, world.rentListingId]);
    const again = await saved.save(seeker, world.rentListingId);
    expect(again.savedAt).toBe(first.savedAt);

    const page = await saved.list(seeker, { limit: 1 });
    expect(page.pageInfo.hasNextPage).toBe(true);
    expect(await ids(seeker, { limit: 1, cursor: page.pageInfo.nextCursor! })).toEqual([
      world.rentListingId,
    ]);

    await saved.remove(seeker, world.saleListingId);
    await saved.remove(seeker, world.saleListingId);
    expect(await ids(seeker)).toEqual([world.rentListingId]);
  });

  it('gives the listings of one intent to compare side by side', async () => {
    await saved.save(seeker, world.rentListingId);
    await saved.save(seeker, world.saleListingId);
    expect(await ids(seeker, { intent: ListingIntent.Sale })).toEqual([world.saleListingId]);
    expect(await ids(seeker, { intent: ListingIntent.ShortStay })).toEqual([]);
  });

  it('refuses a listing that is not public, and says nothing of one that has left public view', async () => {
    await expect(saved.save(seeker, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({
      code: ErrorCode.LISTING_NOT_PUBLISHED,
    });

    await saved.save(seeker, world.rentListingId);
    // Suspended now; the search index has not heard of it yet.
    await harness.dataSource.query(
      `UPDATE organizations SET status = 'suspended', suspended_at = $2 WHERE id = $1`,
      [world.agency, harness.clock.now()],
    );
    const page = await saved.list(seeker, {});
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ listingId: world.rentListingId, listing: null });
  });

  it('is one person’s own, and goes with the account', async () => {
    const other = await person(harness, 'other@public.test');
    await saved.save(seeker, world.rentListingId);
    await saved.save(await other.subject(), world.saleListingId);
    expect(await ids(await other.subject())).toEqual([world.saleListingId]);

    const tables = () =>
      harness.dataSource.query<Array<{ user_id: string }>>(`SELECT user_id FROM saved_listings`);
    await harness.moduleRef.get(CloseAccountUseCase).execute(seeker, ORIGIN);
    expect(await tables()).toEqual([{ user_id: other.userId }]);
  });
});
