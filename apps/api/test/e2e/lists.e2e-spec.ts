import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  ErrorCode,
  ListingIntent,
  ListingStatus,
  OfferStatus,
  OrganizationRole,
  PlatformRole,
  PriceBasis,
  ReservationDecision,
  ViewingStatus,
  asCurrencyCode,
  type MyWorkCounts,
  type OrganizationWorkCounts,
  type PersonDetailView,
} from '@officialjwise/property-booking-contracts';
import { CreateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import { RequestViewingUseCase } from '../../src/modules/viewings/application/viewing.use-cases';
import { truncateAll } from '../database-harness';
import { DESCRIPTION, MONTHLY_RENT, publish, readyListing } from '../support/catalogue-flows';
import { api } from '../support/http-harness';
import { createActiveUser, signIn } from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { enquire } from '../support/lead-flows';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import {
  STAY_START,
  acceptedStay,
  decideRequest,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';
import { localIn } from '../support/viewing-flows';

interface Page<Item> {
  readonly items: Item[];
  readonly pageInfo: { readonly nextCursor: string | null; readonly hasNextPage: boolean };
}

type Row = { readonly id: string } & Record<string, unknown>;

/**
 * Filters, search and sort on the dashboards' lists, the counts on their
 * tabs and badges, and one person for staff (2026-12-18). One world holds
 * everything: the agency's short stay with a reservation requested, one
 * accepted and one declined; a long-term rent and a sale, published; a sale
 * left as a draft; and the guest's enquiry, offer and viewing request on the
 * sale. Each count is checked against the list it stands for.
 */
describe('lists: filters, search, sort and counts (e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;
  let rentListingId: string;
  let saleListingId: string;
  let draftListingId: string;
  let requestedId: string;
  let requestedReference: string;
  let confirmedId: string;
  let declinedId: string;
  let offerId: string;
  let guest: string;
  let agent: string;
  let owner: string;
  let admin: string;
  let outsider: string;
  let outsiderAccount: Person;

  const http = () => harness.http();
  const day = (days: number) => localDay(harness, days);
  const bearer = async (email: string) => `Bearer ${(await signIn(harness, email)).accessToken}`;

  const list = async <Item extends Row = Row>(
    path: string,
    as: string,
    query: Record<string, string | string[]> = {},
  ): Promise<Page<Item>> =>
    (await http().get(api(path)).query(query).set('Authorization', as).expect(200))
      .body as Page<Item>;
  const ids = async (path: string, as: string, query: Record<string, string | string[]> = {}) =>
    (await list(path, as, query)).items.map((item) => item.id).sort();
  /** Every page of a list, following its cursor, as the ids in the order served. */
  const walk = async (path: string, as: string, query: Record<string, string>) => {
    const served: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<Row> = await list(path, as, {
        ...query,
        limit: '1',
        ...(cursor === null ? {} : { cursor }),
      });
      served.push(...page.items.map((item) => item.id));
      cursor = page.pageInfo.nextCursor;
    } while (cursor !== null);
    return served;
  };
  const refused = async (path: string, as: string, query: Record<string, string | string[]>) =>
    (
      (await http().get(api(path)).query(query).set('Authorization', as).expect(422)).body as {
        error: { code: string; details: Array<{ field: string }> };
      }
    ).error;
  const sorted = (...values: string[]) => [...values].sort();

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
    await truncateAll(harness.dataSource);
    world = await stayWorld(harness);
    rentListingId = await readyListing(harness, world, world.moderator, 'agency', {
      title: 'Zebra Court, three bedrooms to rent',
    });
    await publish(harness, world.agent, rentListingId);
    saleListingId = await readyListing(harness, world, world.moderator, 'agency', {
      intent: ListingIntent.Sale,
      title: 'Three-bedroom house for sale in Airport Residential',
      price: {
        amount: { amountMinor: 2_450_000_00, currency: asCurrencyCode('GHS') },
        basis: PriceBasis.TotalSalePrice,
      },
    });
    await publish(harness, world.agent, saleListingId);
    draftListingId = (
      await harness.moduleRef
        .get(CreateListingUseCase)
        .execute(await world.agent.subject(), world.agency, {
          propertyId: world.dwellingId as never,
          intent: ListingIntent.LongTermRent,
          title: 'Bright house, still a draft',
          description: DESCRIPTION,
          price: MONTHLY_RENT,
        })
    ).listing.id;

    const guestSubject = await world.guest.subject();
    const agentSubject = await world.agent.subject();
    const requested = await requestStay(harness, guestSubject, world.listingId, day(10), day(12));
    requestedId = requested.booking.id;
    requestedReference = requested.booking.reference;
    confirmedId = (
      await acceptedStay(harness, guestSubject, agentSubject, world.listingId, day(20), day(22))
    ).booking.id;
    const toDecline = await requestStay(harness, guestSubject, world.listingId, day(30), day(32));
    declinedId = (
      await decideRequest(
        harness,
        agentSubject,
        toDecline,
        ReservationDecision.Decline,
        'Closed for repairs that week',
      )
    ).booking.id;

    await enquire(harness, guestSubject, saleListingId);
    await harness.moduleRef.get(RequestViewingUseCase).execute(guestSubject, {
      listingId: saleListingId,
      localStart: localIn(harness, 24 * 60),
      durationMinutes: 60,
    });

    guest = `Bearer ${world.guest.accessToken}`;
    agent = `Bearer ${world.agent.accessToken}`;
    owner = `Bearer ${world.owner.accessToken}`;
    admin = `Bearer ${(await staffPerson(harness, 'admin@lists.test', [PlatformRole.Administrator])).accessToken}`;
    outsiderAccount = await person(harness, 'outsider@lists.test');
    outsider = `Bearer ${outsiderAccount.accessToken}`;
    offerId = (
      (
        await http()
          .post(api('/offers'))
          .set('Authorization', guest)
          .send({
            listingId: saleListingId,
            amount: { amountMinor: 2_300_000_00, currency: 'GHS' },
            conditions: 'Subject to survey.',
            expiresAt: new Date(harness.clock.nowMs() + 2 * 3_600_000).toISOString(),
          })
          .expect(201)
      ).body as { id: string }
    ).id;
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('reservations', () => {
    const agencyBookings = () => `/organizations/${world.agency}/bookings`;

    it('filters by several statuses, comma-separated or repeated, and an empty filter is none', async () => {
      const both = sorted(requestedId, confirmedId);
      expect(await ids(agencyBookings(), agent, { status: 'requested,confirmed' })).toEqual(both);
      expect(await ids(agencyBookings(), agent, { status: ['requested', 'confirmed'] })).toEqual(
        both,
      );
      expect(await ids(agencyBookings(), agent, { status: '' })).toEqual(
        sorted(requestedId, confirmedId, declinedId),
      );
      expect(await ids(agencyBookings(), agent, { status: BookingStatus.Declined })).toEqual([
        declinedId,
      ]);
    });

    it('refuses an unknown status or sort, naming the field', async () => {
      const status = await refused(agencyBookings(), agent, { status: 'requested,lost' });
      expect(status.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(status.details.map((detail) => detail.field)).toContain('status');
      const sort = await refused(agencyBookings(), agent, { sort: 'cheapest' });
      expect(sort.details.map((detail) => detail.field)).toContain('sort');
    });

    it('filters by arrival and departure dates, from inclusive and until exclusive', async () => {
      expect(
        await ids(agencyBookings(), agent, { arrivalFrom: day(20), arrivalUntil: day(31) }),
      ).toEqual(sorted(confirmedId, declinedId));
      expect(await ids(agencyBookings(), agent, { arrivalFrom: day(30) })).toEqual([declinedId]);
      expect(await ids(agencyBookings(), agent, { arrivalUntil: day(20) })).toEqual([requestedId]);
      expect(await ids(agencyBookings(), agent, { departureUntil: day(12) })).toEqual([]);
      expect(await ids(agencyBookings(), agent, { departureFrom: day(22) })).toEqual(
        sorted(confirmedId, declinedId),
      );
    });

    it('finds a reservation by the start of its reference, or by its id, and by listing', async () => {
      const found = await list<Row & { reference: string }>(agencyBookings(), agent, {
        query: requestedReference.slice(0, 4).toLowerCase(),
      });
      expect(found.items.map((item) => item.id)).toContain(requestedId);
      expect(
        found.items.every((item) => item.reference.startsWith(requestedReference.slice(0, 4))),
      ).toBe(true);
      expect(await ids(agencyBookings(), agent, { query: requestedId })).toEqual([requestedId]);
      expect(await ids(agencyBookings(), agent, { listingId: world.listingId })).toHaveLength(3);
      expect(await ids(agencyBookings(), agent, { listingId: randomUUID() })).toEqual([]);
    });

    it('sorts by arrival either way, one page at a time, never repeating or dropping one', async () => {
      expect(await walk(agencyBookings(), agent, { sort: 'arrival_asc' })).toEqual([
        requestedId,
        confirmedId,
        declinedId,
      ]);
      expect(await walk(agencyBookings(), agent, { sort: 'arrival_desc' })).toEqual([
        declinedId,
        confirmedId,
        requestedId,
      ]);
      expect(await walk(agencyBookings(), agent, {})).toHaveLength(3);
    });

    it('refuses a cursor under another sort, and one that was tampered with', async () => {
      const ascending = await list(agencyBookings(), agent, { sort: 'arrival_asc', limit: '1' });
      const newest = await list(agencyBookings(), agent, { limit: '1' });
      const cursorOf = (page: Page<Row>) => page.pageInfo.nextCursor!;
      for (const [sort, cursor] of [
        ['arrival_desc', cursorOf(ascending)],
        ['newest', cursorOf(ascending)],
        ['arrival_asc', cursorOf(newest)],
      ] as const) {
        const body = await refused(agencyBookings(), agent, { sort, cursor });
        expect(body.details.map((detail) => detail.field)).toEqual(['cursor']);
      }
      const forged = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      for (const cursor of [
        forged({ o: 'arrival_asc', v: '2027-02-30', i: randomUUID() }),
        forged({ o: 'arrival_asc', v: "2027-01-01'; --", i: randomUUID() }),
        forged({ o: 'arrival_asc', v: '2027-01-01', i: 'not-an-id' }),
        'not even base64 json',
      ]) {
        const body = await refused(agencyBookings(), agent, { sort: 'arrival_asc', cursor });
        expect(body.details.map((detail) => detail.field)).toEqual(['cursor']);
      }
    });

    it('applies the same filters to the guest’s own trips', async () => {
      expect(await ids('/me/bookings', guest, { status: 'declined' })).toEqual([declinedId]);
      expect(await walk('/me/bookings', guest, { sort: 'arrival_asc' })).toEqual([
        requestedId,
        confirmedId,
        declinedId,
      ]);
      expect(await ids('/me/bookings', outsider, {})).toEqual([]);
    });
  });

  describe('listings and properties', () => {
    const agencyListings = () => `/organizations/${world.agency}/listings`;

    it('filters by status, intent and property, and searches the title or the id', async () => {
      expect(await ids(agencyListings(), agent, { status: 'draft' })).toEqual([draftListingId]);
      expect(await ids(agencyListings(), agent, { status: ListingStatus.Published })).toEqual(
        sorted(world.listingId, rentListingId, saleListingId),
      );
      expect(await ids(agencyListings(), agent, { intent: ListingIntent.Sale })).toEqual([
        saleListingId,
      ]);
      expect(await ids(agencyListings(), agent, { propertyId: world.dwellingId })).toHaveLength(4);
      expect(await ids(agencyListings(), agent, { query: 'zebra' })).toEqual([rentListingId]);
      expect(await ids(agencyListings(), agent, { query: draftListingId })).toEqual([
        draftListingId,
      ]);
      expect(await ids(agencyListings(), agent, { query: '100%_off' })).toEqual([]);
    });

    it('sorts by title, and by the latest change, across pages', async () => {
      expect(await walk(agencyListings(), agent, { sort: 'title' })).toEqual([
        draftListingId,
        world.listingId,
        saleListingId,
        rentListingId,
      ]);
      harness.clock.advanceSeconds(60);
      await http()
        .patch(api(`/listings/${draftListingId}`))
        .set('Authorization', agent)
        .send({ title: 'Bright house, still a draft, retitled' })
        .expect(200);
      const changed = await walk(agencyListings(), agent, { sort: 'updated' });
      expect(changed[0]).toBe(draftListingId);
      expect(sorted(...changed)).toEqual(
        sorted(world.listingId, rentListingId, saleListingId, draftListingId),
      );
      const titled = await list(agencyListings(), agent, { sort: 'title', limit: '1' });
      const body = await refused(agencyListings(), agent, {
        sort: 'updated',
        cursor: titled.pageInfo.nextCursor!,
      });
      expect(body.details.map((detail) => detail.field)).toEqual(['cursor']);
    });

    it('finds a property by any part of its address as it reads', async () => {
      const properties = `/organizations/${world.ownerOrganization}/properties`;
      for (const query of ['liberation', '14 Liberation Road', 'GA-183', 'airport residential']) {
        expect(await ids(properties, owner, { query })).toContain(world.dwellingId);
      }
      expect(await ids(properties, owner, { query: 'Osu Badu Street' })).toEqual([]);
      expect(await ids(properties, owner, { query: world.dwellingId })).toEqual([world.dwellingId]);
      await refused(properties, owner, { query: 'x' });
    });
  });

  describe('engagement', () => {
    it('filters conversations by unread, by what opened them and by listing', async () => {
      const inbox = `/organizations/${world.agency}/conversations`;
      const unread = await list<Row & { unreadCount: number }>(inbox, agent, { unread: 'true' });
      expect(unread.items).toHaveLength(1);
      expect(unread.items.every((item) => item.unreadCount > 0)).toBe(true);
      expect(await ids(inbox, agent, { unread: 'false' })).toEqual([]);
      expect(await ids(inbox, agent, { context: 'booking' })).toEqual([]);
      expect(await ids(inbox, agent, { context: 'enquiry' })).toHaveLength(1);
      expect(await ids(inbox, agent, { listingId: rentListingId })).toEqual([]);
      // The guest wrote the only message: nothing in it is unread for them.
      expect(await ids('/me/conversations', guest, { unread: 'true' })).toEqual([]);
      expect(await ids('/me/conversations', guest, { unread: 'false' })).toHaveLength(1);
      await refused(inbox, agent, { unread: 'yes' });
      await refused(inbox, agent, { context: 'lead' });
    });

    it('filters offers by the status each shows, and by listing', async () => {
      const offers = `/organizations/${world.agency}/offers`;
      expect(await ids('/me/offers', guest, { status: OfferStatus.Submitted })).toEqual([offerId]);
      expect(await ids(offers, agent, { status: 'submitted,under_consideration' })).toEqual([
        offerId,
      ]);
      expect(await ids(offers, agent, { status: OfferStatus.Lapsed })).toEqual([]);
      expect(await ids(offers, agent, { listingId: rentListingId })).toEqual([]);
      await refused(offers, agent, { status: 'open' });
    });

    it('filters the guest’s enquiries and viewings', async () => {
      expect(await ids('/me/enquiries', guest, { listingId: saleListingId })).toHaveLength(1);
      expect(await ids('/me/enquiries', guest, { listingId: rentListingId })).toEqual([]);
      expect(await ids('/me/viewings', guest, { status: ViewingStatus.Requested })).toHaveLength(1);
      expect(await ids('/me/viewings', guest, { status: 'proposed,confirmed' })).toEqual([]);
      await refused('/me/viewings', guest, { status: 'seen' });
    });

    it('filters members by role, several at once', async () => {
      const members = `/organizations/${world.agency}/memberships`;
      const all = await ids(members, agent, {});
      expect(
        await ids(members, agent, { role: Object.values(OrganizationRole).join(',') }),
      ).toEqual(all);
      expect(await ids(members, agent, { role: OrganizationRole.ReadOnly })).toEqual([]);
      await refused(members, agent, { role: 'owner' });
    });

    it('takes a state filter on campaigns', async () => {
      const campaigns = `/organizations/${world.agency}/ad-campaigns`;
      expect(await ids(campaigns, agent, { state: 'active,paused' })).toEqual([]);
      await refused(campaigns, agent, { state: 'running' });
    });
  });

  describe('work counts', () => {
    const counts = async (as: string) =>
      (
        await http()
          .get(api(`/organizations/${world.agency}/work-counts`))
          .set('Authorization', as)
          .expect(200)
      ).body as OrganizationWorkCounts;
    const mine = async (as: string) =>
      (await http().get(api('/me/work-counts')).set('Authorization', as).expect(200))
        .body as MyWorkCounts;

    it('counts what each of the organization’s lists shows, every status included', async () => {
      const figures = await counts(agent);
      expect(figures.reservationsByStatus).toEqual({
        ...Object.fromEntries(Object.values(BookingStatus).map((status) => [status, 0])),
        requested: 1,
        confirmed: 1,
        declined: 1,
      });
      expect(figures.listingsByStatus).toEqual({
        ...Object.fromEntries(Object.values(ListingStatus).map((status) => [status, 0])),
        published: 3,
        draft: 1,
      });
      const inbox = `/organizations/${world.agency}/conversations`;
      expect(figures.unreadConversations).toBe(
        (await list(inbox, agent, { unread: 'true' })).items.length,
      );
      expect(figures.unreadConversations).toBe(1);
      expect(figures.newLeads).toBe(
        (await list(`/organizations/${world.agency}/leads`, agent, { status: 'new' })).items.length,
      );
      expect(figures.viewingsToConfirm).toBe(
        (await list(`/organizations/${world.agency}/viewings`, agent, { status: 'requested' }))
          .items.length,
      );
      expect(figures.viewingsToConfirm).toBe(1);
      expect(figures.offersToAnswer).toBe(1);
    });

    it('counts the guest’s own, and agrees with the unread notification count', async () => {
      const figures = await mine(guest);
      expect(figures.bookingsByStatus).toMatchObject({ requested: 1, confirmed: 1, declined: 1 });
      expect(Object.keys(figures.bookingsByStatus).sort()).toEqual(
        Object.values(BookingStatus).sort(),
      );
      expect(figures.unreadConversations).toBe(0);
      // The guest made the offer and asked for the viewing: both are the organization's to answer.
      expect(figures.offersToAnswer).toBe(0);
      expect(figures.viewingsToAnswer).toBe(0);
      const unread = (
        await http()
          .get(api('/me/notifications/unread-count'))
          .set('Authorization', guest)
          .expect(200)
      ).body as { unread: number };
      expect(figures.unreadNotifications).toBe(unread.unread);
    });

    it('is null for what the caller may not list: staff never read an inbox', async () => {
      const figures = await counts(admin);
      expect(figures.unreadConversations).toBeNull();
      expect(figures.reservationsByStatus).not.toBeNull();
      expect(figures.listingsByStatus).not.toBeNull();
    });

    it('hides an organization from someone outside it, and answers 404 for one that does not exist', async () => {
      await http()
        .get(api(`/organizations/${world.agency}/work-counts`))
        .set('Authorization', outsider)
        .expect(404);
      await http()
        .get(api(`/organizations/${randomUUID()}/work-counts`))
        .set('Authorization', admin)
        .expect(404);
      await http()
        .get(api('/organizations/not-an-id/work-counts'))
        .set('Authorization', admin)
        .expect(422);
      await http().get(api('/me/work-counts')).expect(401);
    });

    it('never counts another organization’s rows (ANL-019)', async () => {
      const elsewhere = await createOrganization(harness, outsiderAccount, {
        legalName: 'Elsewhere Lettings Limited',
        displayName: 'Elsewhere Lettings',
      });
      const figures = (
        await http()
          .get(api(`/organizations/${elsewhere}/work-counts`))
          .set(
            'Authorization',
            `Bearer ${(await signIn(harness, outsiderAccount.email)).accessToken}`,
          )
          .expect(200)
      ).body as OrganizationWorkCounts;
      const zero = (values: Record<string, string>) =>
        Object.fromEntries(Object.values(values).map((value) => [value, 0]));
      expect(figures).toEqual({
        reservationsByStatus: zero(BookingStatus),
        listingsByStatus: zero(ListingStatus),
        unreadConversations: 0,
        newLeads: 0,
        viewingsToConfirm: 0,
        offersToAnswer: 0,
      });
    });

    it('moves when the inbox is read', async () => {
      const [conversation] = (
        await list(`/organizations/${world.agency}/conversations`, agent, { unread: 'true' })
      ).items;
      const [latest] = (
        await list(`/conversations/${conversation!.id}/messages`, agent, {
          order: 'desc',
          limit: '1',
        })
      ).items;
      await http()
        .post(api(`/conversations/${conversation!.id}/read-markers`))
        .set('Authorization', agent)
        .send({ lastReadMessageId: latest!.id })
        .expect((response) => expect(response.status).toBeLessThan(300));
      expect((await counts(agent)).unreadConversations).toBe(0);
      expect(
        await ids(`/organizations/${world.agency}/conversations`, agent, { unread: 'true' }),
      ).toEqual([]);
    });
  });

  describe('unread, as each reader’s own', () => {
    it('never counts a message from the reader’s own side, even a colleague’s', async () => {
      const colleagueAccount = await person(harness, 'colleague@lists.test');
      await addMember(harness, world.agent, world.agency, colleagueAccount, OrganizationRole.Agent);
      const colleague = `Bearer ${colleagueAccount.accessToken}`;
      const inbox = `/organizations/${world.agency}/conversations`;
      const [conversation] = (await list(inbox, colleague, { unread: 'true' })).items;
      const latest = async () =>
        (
          await list(`/conversations/${conversation!.id}/messages`, colleague, {
            order: 'desc',
            limit: '1',
          })
        ).items[0]!;
      await http()
        .post(api(`/conversations/${conversation!.id}/read-markers`))
        .set('Authorization', colleague)
        .send({ lastReadMessageId: (await latest()).id })
        .expect((response) => expect(response.status).toBeLessThan(300));
      await http()
        .post(api(`/conversations/${conversation!.id}/messages`))
        .set('Authorization', agent)
        .send({ body: 'Yes, it is. Would Thursday suit you?' })
        .expect(201);
      // The agent's reply is past the colleague's marker, but it is their own side's.
      expect(await ids(inbox, colleague, { unread: 'true' })).toEqual([]);
      const colleagueCounts = (
        await http()
          .get(api(`/organizations/${world.agency}/work-counts`))
          .set('Authorization', colleague)
          .expect(200)
      ).body as OrganizationWorkCounts;
      expect(colleagueCounts.unreadConversations).toBe(0);
      // To the guest it is the other side's, and unread.
      expect(await ids('/me/conversations', guest, { unread: 'true' })).toEqual([conversation!.id]);
      const guestCounts = (
        await http().get(api('/me/work-counts')).set('Authorization', guest).expect(200)
      ).body as MyWorkCounts;
      expect(guestCounts.unreadConversations).toBe(1);
    });
  });

  describe('one person, for staff', () => {
    it('shows an account with when it last signed in and its open sessions', async () => {
      const detail = (
        await http()
          .get(api(`/admin/users/${world.guest.userId}`))
          .set('Authorization', admin)
          .expect(200)
      ).body as PersonDetailView;
      expect(detail).toMatchObject({ id: world.guest.userId, email: world.guest.email });
      expect(detail.lastSignedInAt).not.toBeNull();
      expect(detail.openSessions).toBeGreaterThanOrEqual(1);
    });

    it('says null and zero for an account that has never signed in', async () => {
      const userId = await createActiveUser(harness, 'never@lists.test');
      const detail = (
        await http()
          .get(api(`/admin/users/${userId}`))
          .set('Authorization', admin)
          .expect(200)
      ).body as PersonDetailView;
      expect(detail.lastSignedInAt).toBeNull();
      expect(detail.openSessions).toBe(0);
    });

    it('refuses anyone without the role, and answers 404 and 422 as the list does', async () => {
      await http()
        .get(api(`/admin/users/${world.guest.userId}`))
        .set('Authorization', guest)
        .expect(403);
      await http()
        .get(api(`/admin/users/${randomUUID()}`))
        .set('Authorization', admin)
        .expect(404);
      await http().get(api('/admin/users/not-an-id')).set('Authorization', admin).expect(422);
    });
  });

  describe('an offer past its expiry', () => {
    it('is lapsed to the status filter and to the counts before the sweep records it', async () => {
      harness.clock.advanceSeconds(3 * 60 * 60);
      const seeker = await bearer(world.guest.email);
      const member = await bearer(world.agent.email);
      const [row] = await harness.dataSource.query<Array<{ status: string }>>(
        `SELECT status FROM offers WHERE id = $1`,
        [offerId],
      );
      expect(row!.status).toBe(OfferStatus.Submitted);
      expect(await ids('/me/offers', seeker, { status: OfferStatus.Lapsed })).toEqual([offerId]);
      expect(await ids('/me/offers', seeker, { status: 'submitted,under_consideration' })).toEqual(
        [],
      );
      const offers = `/organizations/${world.agency}/offers`;
      expect(await ids(offers, member, { status: 'lapsed' })).toEqual([offerId]);
      expect(await ids(offers, member, { status: 'submitted' })).toEqual([]);
      expect(await ids(offers, member, { listingId: saleListingId })).toEqual([offerId]);
      const figures = (
        await http()
          .get(api(`/organizations/${world.agency}/work-counts`))
          .set('Authorization', member)
          .expect(200)
      ).body as OrganizationWorkCounts;
      expect(figures.offersToAnswer).toBe(0);
    });
  });
});
