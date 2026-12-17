import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BookingStatus,
  ListingIntent,
  PlatformRole,
  type BookingView,
  type CurrentUserResponse,
} from '@officialjwise/property-booking-contracts';
import { ReservationExpiryJob } from '../../src/modules/bookings/application/reservation-expiry.job';
import { seedAll, type SeedResult } from '../../src/infrastructure/database/seeds/seed-all';
import {
  SEED_PEOPLE,
  type SeedPersonKey,
} from '../../src/infrastructure/database/seeds/seed-accounts';
import { SeedClient } from '../../src/infrastructure/database/seeds/seed-client';
import {
  AGENCY_OFFERS,
  SHORT_STAYS,
  type SeedOffer,
} from '../../src/infrastructure/database/seeds/seed-catalogue';
import type { SeedListingKey } from '../../src/infrastructure/database/seeds/world.seed';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';

const HOUR_MS = 3_600_000;

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * HOUR_MS).toISOString().slice(0, 10);
const OFFERS = Object.entries({ ...SHORT_STAYS, ...AGENCY_OFFERS }) as Array<
  [SeedListingKey, SeedOffer]
>;

/**
 * `pnpm db:seed` builds its world through the API, as people would, and a
 * second run puts it back rather than making it twice. What the frontend
 * needs is asserted on the public reads it uses: search, the map, the
 * storefront, the calendar, and the guest's reservations.
 */
describe('the seed: synthetic accounts and a world built through the API', () => {
  let harness: HttpApplicationHarness;
  let baseUrl: string;
  let directory: string;
  let first: SeedResult;

  const run = () =>
    seedAll({
      dataSource: harness.dataSource,
      config: harness.config,
      baseUrl,
      drainOutbox: () => harness.deliverOutbox(),
      nowMs: () => harness.clock.nowMs(),
      credentialsPath: join(directory, 'credentials.json'),
      log: () => undefined,
    });

  const counts = async () =>
    (
      await harness.dataSource.query<Array<Record<string, number>>>(
        `SELECT (SELECT count(*)::int FROM users) AS users,
                (SELECT count(*)::int FROM organizations) AS organizations,
                (SELECT count(*)::int FROM verification_cases) AS verifications,
                (SELECT count(*)::int FROM properties) AS properties,
                (SELECT count(*)::int FROM mandates) AS mandates,
                (SELECT count(*)::int FROM listings) AS listings,
                (SELECT count(*)::int FROM media_items) AS media,
                (SELECT count(*)::int FROM rate_plans) AS ratePlans,
                (SELECT count(*)::int FROM storefront_revisions) AS storefrontRevisions,
                (SELECT count(*)::int FROM bookings) AS bookings`,
      )
    )[0]!;

  beforeAll(async () => {
    harness = await bootHttpApplication('2027-03-01T09:00:00.000Z');
    await harness.app.listen(0, '127.0.0.1');
    baseUrl = (await harness.app.getUrl()).replace('[::1]', '127.0.0.1');
    directory = mkdtempSync(join(tmpdir(), 'pmtp-seed-'));
    await truncateAll(harness.dataSource);
    first = await run();
  }, 120_000);

  afterAll(async () => {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('generates every credential, keeps it out of the output, and writes it mode 600', () => {
    const passwords = Object.values(first.accounts).map((account) => account.password);
    expect(new Set(passwords).size).toBe(passwords.length);
    expect(passwords.every((password) => password.length >= 24)).toBe(true);
    for (const file of ['credentials.json', 'accounts.md']) {
      expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600);
    }
    // The account list names every account, and every staff member's authenticator.
    const list = readFileSync(first.accountListPath, 'utf8');
    for (const key of Object.keys(SEED_PEOPLE) as SeedPersonKey[]) {
      expect(list).toContain(first.accounts[key].email);
    }
    expect(list.match(/otpauth:\/\/totp\//g)).toHaveLength(7);
  });

  it('gives each staff role its own account, and one account every role, signed in with two steps', async () => {
    // The seed signed them in at this instant: a code is accepted once.
    harness.clock.advanceSeconds(60);
    const client = new SeedClient(baseUrl, () => harness.clock.nowMs());
    const alone: PlatformRole[] = [];
    const together: PlatformRole[][] = [];
    for (const account of Object.values(first.accounts)) {
      if (account.authenticator === null) {
        continue;
      }
      const session = await client.signIn(account);
      const me = await client.get<CurrentUserResponse>('/me', session);
      if (me.platformRoles.length === 1) {
        alone.push(...me.platformRoles);
      } else {
        together.push([...me.platformRoles]);
      }
    }
    const every = Object.values(PlatformRole).sort();
    expect(alone.sort()).toEqual(every);
    expect(together.map((roles) => roles.sort())).toEqual([every]);
  });

  it('is recognisably synthetic: test-only addresses, and listings that say so (VER-003, NFR-040)', async () => {
    for (const account of Object.values(first.accounts)) {
      expect(account.email).toMatch(/^delivered\+pmtp-[a-z]+@resend\.dev$/);
    }
    for (const id of Object.values(first.world.listings)) {
      const listing = await harness
        .http()
        .get(api(`/published-listings/${id}`))
        .expect(200);
      expect(listing.body.description).toContain('Synthetic listing for testing');
    }
  });

  it('publishes several listings of every intent, found by search and on the map', async () => {
    for (const intent of Object.values(ListingIntent)) {
      const expected = OFFERS.filter(([, offer]) => offer.intent === intent)
        .map(([key]) => first.world.listings[key])
        .sort();
      expect(expected.length).toBeGreaterThan(1);
      const found = await harness
        .http()
        .get(api(`/published-listings?intent=${intent}&limit=50`))
        .expect(200);
      expect(
        (found.body.items as Array<{ listingId: string }>).map((item) => item.listingId).sort(),
      ).toEqual(expected);
      // All of southern Ghana.
      const map = await harness
        .http()
        .get(api(`/published-listing-clusters?intent=${intent}&zoom=8&bbox=5.0,-1.8,6.8,0.0`))
        .expect(200);
      const shown: Array<{ count?: number }> =
        map.body.mode === 'points' ? map.body.points : map.body.clusters;
      expect(shown.reduce((sum, item) => sum + (item.count ?? 1), 0)).toBe(expected.length);
    }
  });

  it('gives every listing its photographs, captioned and served', async () => {
    for (const [key, offer] of OFFERS) {
      const listing = await harness
        .http()
        .get(api(`/published-listings/${first.world.listings[key]}`))
        .expect(200);
      const media = listing.body.media as Array<{ url: string; caption: string }>;
      expect(media.map((item) => item.caption)).toEqual(offer.photos.map((item) => item.caption));
      const photo = await harness.http().get(media[0]!.url).expect(200);
      expect(photo.headers['content-type']).toBe('image/jpeg');
    }
  });

  it('lets several guests book the same nights of a unit with several, until none is left (PROP-007)', async () => {
    // The seed took one of the two Osu apartments from the 15th for a week.
    harness.clock.advanceSeconds(60);
    const client = new SeedClient(baseUrl, () => harness.clock.nowMs());
    const quote = (as: Parameters<SeedClient['post']>[1]) =>
      client.post<{ id: string }>('/stay-quotes', as, {
        listingId: first.world.listings.osuOneBedroom,
        arrival: '2027-03-16',
        departure: '2027-03-18',
        guests: 2,
      });
    const hold = async (as: Parameters<SeedClient['post']>[1]) =>
      client.post<{ id: string }>('/stay-holds', as, { quoteId: (await quote(as)).id }, true);

    const agency = await client.signIn(first.accounts.agencyAdministrator);
    await hold(agency); // the second of two
    const guest = await client.signIn(first.accounts.guest);
    await expect(hold(guest)).rejects.toMatchObject({ status: 409 });
  });

  it('has an exchange about the accepted reservation, and a shortlist', async () => {
    const client = new SeedClient(baseUrl, () => harness.clock.nowMs());
    const guest = await client.signIn(first.accounts.guest);
    const conversations = await client.all<{ bookingId: string; unreadCount: number }>(
      '/me/conversations',
      guest,
    );
    expect(conversations).toMatchObject([
      { bookingId: first.world.reservations[BookingStatus.Confirmed]![0], unreadCount: 1 },
    ]);
    expect(await client.all('/me/saved-listings', guest)).toHaveLength(3);
  });

  it("shows the agency's storefront, live, with the agency's listings", async () => {
    const storefront = await harness
      .http()
      .get(api(`/storefronts/${first.world.storefrontSlug}`))
      .expect(200);
    expect(storefront.body.organization.id).toBe(first.world.agencyOrganizationId);
    const listed = await harness
      .http()
      .get(api(`/storefronts/${first.world.storefrontSlug}/listings`))
      .expect(200);
    expect((listed.body.items as Array<{ id: string }>).map((item) => item.id).sort()).toEqual(
      (Object.keys(AGENCY_OFFERS) as SeedListingKey[])
        .map((key) => first.world.listings[key])
        .sort(),
    );
  });

  it('keeps the cottage open to book, and holds a reservation the host accepted, declined, and has yet to answer', async () => {
    const calendar = await harness
      .http()
      .get(
        api(
          `/published-listings/${first.world.listings.cottage}/availability?from=2027-03-02&until=2027-03-16`,
        ),
      )
      .expect(200);
    const days = (calendar.body.items ?? calendar.body.days ?? calendar.body) as Array<{
      available: number;
    }>;
    expect(days.filter((day) => day.available > 0)).toHaveLength(14);
    expect(Object.keys(first.world.reservations).sort()).toEqual(
      [BookingStatus.Confirmed, BookingStatus.Declined, BookingStatus.Requested].sort(),
    );
  });

  it('runs again a day later without making anything twice, with the same credentials, and every reservation state there', async () => {
    const before = await counts();
    harness.clock.advanceMs(25 * HOUR_MS);
    await harness.app.get(ReservationExpiryJob).run(); // the request went unanswered

    const second = await run();

    expect(second.world.listings).toEqual(first.world.listings);
    expect(second.world.hostOrganizationId).toBe(first.world.hostOrganizationId);
    expect(second.world.agencyOrganizationId).toBe(first.world.agencyOrganizationId);
    for (const key of Object.keys(SEED_PEOPLE) as SeedPersonKey[]) {
      expect(second.accounts[key].password).toBe(first.accounts[key].password);
    }
    // One new request replaces the one that expired; nothing else is new.
    expect(await counts()).toEqual({ ...before, bookings: before.bookings! + 1 });
    expect(
      Object.fromEntries(
        Object.entries(second.world.reservations).map(([status, ids]) => [status, ids.length]),
      ),
    ).toEqual({ confirmed: 1, declined: 1, expired: 1, requested: 1 });
  });

  it('asks again on later nights when the host has accepted the request it left', async () => {
    const client = new SeedClient(baseUrl, () => harness.clock.nowMs());
    const host = await client.signIn(first.accounts.host);
    const guest = await client.signIn(first.accounts.guest);
    const requested = async () =>
      (await client.all<BookingView>('/me/bookings', guest)).filter(
        (booking) =>
          booking.listingId === first.world.listings.cottage &&
          booking.status === BookingStatus.Requested,
      );
    const [waiting] = await requested();
    await harness.deliverOutbox(); // the request reaches the host's front desk
    await client.post(
      `/bookings/${waiting!.id}/decisions`,
      host,
      { expectedVersion: waiting!.version, decision: 'accept' },
      true,
    );

    const third = await run();

    // Its nights are taken now, so the new request is a week later, and nothing else moved.
    const [again] = await requested();
    expect(again!.arrival).toBe(addDays(waiting!.arrival, 7));
    expect(third.world.reservations[BookingStatus.Requested]).toEqual([again!.id]);
    expect(third.world.reservations[BookingStatus.Confirmed]).toHaveLength(2);
  });

  it('puts the photographs in place of the picture an earlier seed drew', async () => {
    // As that seed left a listing: published, with one picture and no caption.
    const listingId = first.world.listings.villa;
    await harness.dataSource.query(
      `UPDATE media_items SET caption = NULL WHERE listing_id = $1 AND position = 0`,
      [listingId],
    );
    harness.clock.advanceSeconds(60);
    await run();
    const listing = await harness
      .http()
      .get(api(`/published-listings/${listingId}`))
      .expect(200);
    expect(
      (listing.body.media as Array<{ caption: string }>).map((item) => item.caption).sort(),
    ).toEqual(AGENCY_OFFERS.villa.photos.map((item) => item.caption).sort());
  });
});
