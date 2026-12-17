import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BookingStatus,
  ListingIntent,
  PlatformRole,
  type CurrentUserResponse,
} from '@officialjwise/property-booking-contracts';
import { ReservationExpiryJob } from '../../src/modules/bookings/application/reservation-expiry.job';
import { seedAll, type SeedResult } from '../../src/infrastructure/database/seeds/seed-all';
import {
  SEED_PEOPLE,
  type SeedPersonKey,
} from '../../src/infrastructure/database/seeds/seed-accounts';
import { SeedClient } from '../../src/infrastructure/database/seeds/seed-client';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';

const HOUR_MS = 3_600_000;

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
    expect(list.match(/otpauth:\/\/totp\//g)).toHaveLength(6);
  });

  it('gives each staff role its own account, signed in with two steps', async () => {
    // The seed signed them in at this instant: a code is accepted once.
    harness.clock.advanceSeconds(60);
    const client = new SeedClient(baseUrl, () => harness.clock.nowMs());
    const roles: PlatformRole[] = [];
    for (const account of Object.values(first.accounts)) {
      if (account.authenticator === null) {
        continue;
      }
      const session = await client.signIn(account);
      const me = await client.get<CurrentUserResponse>('/me', session);
      roles.push(...me.platformRoles);
    }
    expect(roles.sort()).toEqual(Object.values(PlatformRole).sort());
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

  it('publishes one listing of each intent, found by search and on the map', async () => {
    const { listings } = first.world;
    for (const [intent, id] of [
      [ListingIntent.ShortStay, listings.shortStay],
      [ListingIntent.Sale, listings.sale],
      [ListingIntent.LongTermRent, listings.longLet],
    ] as const) {
      const found = await harness
        .http()
        .get(api(`/published-listings?intent=${intent}`))
        .expect(200);
      expect(
        (found.body.items as Array<{ listingId: string }>).map((item) => item.listingId),
      ).toEqual([id]);
      const map = await harness
        .http()
        .get(api(`/published-listing-clusters?intent=${intent}&zoom=12&bbox=5.4,-0.4,5.8,0.0`))
        .expect(200);
      const shown = map.body.mode === 'points' ? map.body.points : map.body.clusters;
      expect(shown).toHaveLength(1);
    }
  });

  it("shows the agency's storefront, live, with the agency's two listings", async () => {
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
      [first.world.listings.sale, first.world.listings.longLet].sort(),
    );
  });

  it('keeps the short stay open to book, and holds a reservation the host accepted, declined, and has yet to answer', async () => {
    const calendar = await harness
      .http()
      .get(
        api(
          `/published-listings/${first.world.listings.shortStay}/availability?from=2027-03-02&until=2027-03-16`,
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
});
