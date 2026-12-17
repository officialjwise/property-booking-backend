import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingStatus,
  ErrorCode,
  ListingIntent,
  ListingStatus,
  OrganizationStatus,
  PlatformRole,
  StaffQueue,
  UserStatus,
  type ValueCount,
} from '@officialjwise/property-booking-contracts';
import { AuditService } from '../../src/modules/audit/public';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { ListAuditEventsUseCase } from '../../src/modules/backoffice/application/list-audit-events.use-case';
import { PlatformOverviewUseCase } from '../../src/modules/backoffice/application/platform-overview.use-case';
import { StaffBookings } from '../../src/modules/bookings/application/staff-bookings';
import { PeopleDirectory } from '../../src/modules/identity/application/administration/people-directory';
import { SuspendAccountUseCase } from '../../src/modules/identity/application/administration/suspend-account.use-case';
import { StaffListings } from '../../src/modules/listings/application/staff-listings';
import { OrganizationDirectory } from '../../src/modules/organizations/application/organizations/organization-directory';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createPendingUser } from '../support/identity-flows';
import {
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import {
  STAY_START,
  acceptedStay,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

/** Staff looking across the platform: the directories, the overview, the audit trail. */
describe('the back office (ADM-001, ADM-004, ADM-008, ADM-033)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld;
  let administrator: UserSubject;
  const staff = new Map<PlatformRole, UserSubject>();

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const people = () => harness.moduleRef.get(PeopleDirectory);
  const organizations = () => harness.moduleRef.get(OrganizationDirectory);
  const listings = () => harness.moduleRef.get(StaffListings);
  const bookings = () => harness.moduleRef.get(StaffBookings);
  const trail = () => harness.moduleRef.get(ListAuditEventsUseCase);
  const overview = () => harness.moduleRef.get(PlatformOverviewUseCase);
  const counted = (counts: ReadonlyArray<ValueCount>) =>
    Object.fromEntries(counts.map(({ value, count }) => [value, count]));

  beforeAll(async () => {
    harness = await bootApplication();
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    for (const role of Object.values(PlatformRole)) {
      staff.set(
        role,
        await (await staffPerson(harness, `${role}@backoffice.test`, [role])).subject(),
      );
    }
    administrator = staff.get(PlatformRole.Administrator)!;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('lets in exactly the roles each read names, and no one without one', async () => {
    const { Administrator, SupportAgent, VerificationOfficer, FinanceOperator } = PlatformRole;
    const reads: ReadonlyArray<
      [(subject: UserSubject) => Promise<unknown>, readonly PlatformRole[]]
    > = [
      [(subject) => overview().execute(subject), Object.values(PlatformRole)],
      [(subject) => people().list(subject, {}), [Administrator, SupportAgent]],
      [
        (subject) => organizations().list(subject, {}),
        [Administrator, SupportAgent, VerificationOfficer],
      ],
      [(subject) => listings().list(subject, {}), [Administrator, SupportAgent]],
      [(subject) => bookings().list(subject, {}), [Administrator, SupportAgent, FinanceOperator]],
      [(subject) => trail().execute(subject, {}), [Administrator]],
    ];
    const outsider = await world.agent.subject();
    for (const [read, allowed] of reads) {
      for (const [role, subject] of staff) {
        if (allowed.includes(role)) {
          await expect(read(subject)).resolves.toBeDefined();
        } else {
          await expect(read(subject)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
        }
      }
      await expect(read(outsider)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    }
  });

  describe('people', () => {
    it('finds a person by part of a name or address, whatever the case, or by id', async () => {
      const found = await people().list(administrator, { query: 'GUEST@stay' });
      expect(found.items.map((item) => item.user.id)).toEqual([world.guest.userId]);
      const byId = await people().list(administrator, { query: world.agent.userId });
      expect(byId.items.map((item) => item.user.id)).toEqual([world.agent.userId]);
    });

    it('takes a wildcard literally, so it cannot be used to list everyone', async () => {
      expect((await people().list(administrator, { query: '%%' })).items).toEqual([]);
      expect((await people().list(administrator, { query: '__' })).items).toEqual([]);
    });

    it('filters by status and staff role, and says who has two-step verification', async () => {
      const pendingId = await createPendingUser(harness, 'waiting@backoffice.test');
      const pending = await people().list(administrator, {
        status: UserStatus.PendingVerification,
      });
      expect(pending.items.map((item) => item.user.id)).toEqual([pendingId]);
      expect(pending.items[0]).toMatchObject({ platformRoles: [], hasTwoStepVerification: false });

      const finance = await people().list(administrator, { role: PlatformRole.FinanceOperator });
      expect(finance.items).toHaveLength(1);
      expect(finance.items[0]).toMatchObject({
        platformRoles: [PlatformRole.FinanceOperator],
        hasTwoStepVerification: true,
      });
    });

    it('pages through everyone once', async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await people().list(administrator, { limit: 3, ...(cursor && { cursor }) });
        seen.push(...page.items.map((item) => item.user.id));
        cursor = page.pageInfo.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const [{ count }] = await query<[{ count: number }]>(
        `SELECT count(*)::int AS count FROM users`,
      );
      expect(seen).toHaveLength(count);
      expect(new Set(seen).size).toBe(count);
    });
  });

  describe('organizations', () => {
    it('lists every organization, with its members counted, and narrows by name or member', async () => {
      const founder = await person(harness, 'founder@backoffice.test');
      const id = await createOrganization(harness, founder, {
        legalName: 'Volta Keys Limited',
        displayName: 'Volta Keys',
      });
      const found = await organizations().list(administrator, { query: 'volta k' });
      expect(found.items).toHaveLength(1);
      expect(found.items[0]).toMatchObject({
        organization: { id, status: OrganizationStatus.Draft },
        memberCount: 1,
        ownerKind: null,
      });
      const theirs = await organizations().list(administrator, { memberId: founder.userId });
      expect(theirs.items.map((item) => item.organization.id)).toEqual([id]);
      const nobodys = await organizations().list(administrator, { memberId: world.guest.userId });
      expect(nobodys.items).toEqual([]);
      const owners = await organizations().list(administrator, { query: world.ownerOrganization });
      expect(owners.items[0]!.ownerKind).not.toBeNull();
    });
  });

  describe('listings and reservations', () => {
    it('finds a listing by title, state, intent or organization, and names who publishes it', async () => {
      const found = await listings().list(administrator, {
        query: 'garden HOUSE',
        status: ListingStatus.Published,
        intent: ListingIntent.ShortStay,
        organizationId: world.agency,
      });
      expect(found.items.map((item) => item.listing.id)).toEqual([world.listingId]);
      expect(found.items[0]!.organizationName).not.toBeNull();
      const elsewhere = await listings().list(administrator, {
        organizationId: world.ownerOrganization,
      });
      expect(elsewhere.items).toEqual([]);
    });

    it('finds a reservation by reference, guest, dates, and either organization, and names the guest', async () => {
      const guest = await world.guest.subject();
      const agent = await world.agent.subject();
      const first = await acceptedStay(
        harness,
        guest,
        agent,
        world.listingId,
        localDay(harness, 10),
        localDay(harness, 12),
      );
      const second = await requestStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 22),
      );
      const ids = async (filters: Parameters<StaffBookings['list']>[1]) =>
        (await bookings().list(administrator, filters)).items.map((item) => item.booking.id).sort();
      const both = [first.booking.id, second.booking.id].sort();

      const byReference = await bookings().list(administrator, {
        query: first.booking.reference.toLowerCase(),
      });
      expect(byReference.items).toHaveLength(1);
      expect(byReference.items[0]!.booking.id).toBe(first.booking.id);
      expect(byReference.items[0]!.guestName).not.toBeNull();
      expect(byReference.items[0]!.organizationName).not.toBeNull();

      expect(await ids({ guestUserId: world.guest.userId })).toEqual(both);
      expect(await ids({ organizationId: world.agency })).toEqual(both);
      expect(await ids({ organizationId: world.ownerOrganization })).toEqual(both);
      expect(await ids({ organizationId: randomUUID() })).toEqual([]);
      expect(await ids({ status: BookingStatus.Requested })).toEqual([second.booking.id]);
      // From is inclusive and until is not.
      expect(await ids({ arrivalFrom: localDay(harness, 20) })).toEqual([second.booking.id]);
      expect(await ids({ arrivalUntil: localDay(harness, 20) })).toEqual([first.booking.id]);
    });
  });

  describe('the overview', () => {
    it('counts every state, zero included, and matches the tables', async () => {
      const view = await overview().execute(staff.get(PlatformRole.Analyst)!);
      const actual = async (table: string, column = 'status', where = 'true') =>
        Object.fromEntries(
          (
            await query<Array<{ value: string; count: number }>>(
              `SELECT ${column} AS value, count(*)::int AS count FROM ${table} WHERE ${where} GROUP BY 1`,
            )
          ).map((row) => [row.value, row.count]),
        );
      expect(counted(view.people.byStatus)).toMatchObject(await actual('users'));
      expect(counted(view.organizations.byStatus)).toMatchObject(await actual('organizations'));
      expect(counted(view.organizations.byType)).toMatchObject(
        await actual('organizations', 'type'),
      );
      expect(counted(view.listings.byStatus)).toMatchObject(await actual('listings'));
      expect(counted(view.listings.publishedByIntent)).toMatchObject(
        await actual('listings', 'intent', `status = 'published'`),
      );
      expect(counted(view.reservations.byStatus)).toMatchObject(await actual('bookings'));
      expect(view.people.byStatus.map(({ value }) => value)).toEqual(Object.values(UserStatus));
      expect(counted(view.people.byStatus)[UserStatus.Closed]).toBe(0);
      expect(view.listings.total).toBe(1);
      expect(view.people.total).toBe(
        view.people.byStatus.reduce((total, { count }) => total + count, 0),
      );
    });

    it('says which environment and payment provider the figures come from (ADM-033)', async () => {
      const { environment } = await overview().execute(administrator);
      expect(environment).toEqual({
        name: 'test',
        paymentProvider: 'sandbox',
        feeCollection: true,
      });
    });

    it('gives each queue its length and the arrival of its oldest item (ADM-008)', async () => {
      const queueOf = async (name: StaffQueue) =>
        (await overview().execute(administrator)).queues.find(({ queue }) => queue === name)!;
      expect((await overview().execute(administrator)).queues.map(({ queue }) => queue)).toEqual(
        Object.values(StaffQueue),
      );
      expect(await queueOf(StaffQueue.FinanceAlert)).toEqual({
        queue: StaffQueue.FinanceAlert,
        waiting: 0,
        oldestAt: null,
      });
      await query(
        `INSERT INTO finance_alerts (id, kind, subject_type, subject_id, dedupe_key, summary, details, raised_at, acknowledged_at, acknowledged_by)
         SELECT gen_random_uuid(), 'ledger_imbalance', 'ledger', n::text, 'fixture-' || n, 'Fixture', '{}',
                timestamptz '2027-02-01T00:00:00Z' + n * interval '1 day',
                CASE WHEN n = 1 THEN timestamptz '2027-02-20T00:00:00Z' END,
                CASE WHEN n = 1 THEN $1::uuid END
           FROM generate_series(1, 3) n`,
        [administrator.userId],
      );
      // The first is acknowledged, so the second is the oldest still waiting.
      expect(await queueOf(StaffQueue.FinanceAlert)).toEqual({
        queue: StaffQueue.FinanceAlert,
        waiting: 2,
        oldestAt: '2027-02-03T00:00:00.000Z',
      });
    });
  });

  describe('the audit trail', () => {
    it('drops no entry between pages, even written within one millisecond', async () => {
      const targetId = randomUUID();
      // Nine entries a tenth of a millisecond apart, and three at one instant.
      await query(
        `INSERT INTO audit_events (occurred_at, action, actor_type, target_type, target_id, correlation_id)
         SELECT timestamptz '2027-02-01T00:00:00Z' + least(n, 9) * interval '100 microseconds',
                'fixture.written', 'system', 'fixture', $1, 'fixture'
           FROM generate_series(1, 12) n`,
        [targetId],
      );
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await trail().execute(administrator, {
          targetId,
          limit: 2,
          ...(cursor && { cursor }),
        });
        seen.push(...page.items.map(({ event }) => event.id));
        cursor = page.pageInfo.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const expected = await query<Array<{ id: string }>>(
        `SELECT id FROM audit_events WHERE target_id = $1 ORDER BY occurred_at DESC, id DESC`,
        [targetId],
      );
      expect(seen).toEqual(expected.map(({ id }) => id));
    });

    it('filters by action or area, person, target and time', async () => {
      const suspended: Person = await person(harness, 'suspended@backoffice.test');
      await harness.moduleRef
        .get(SuspendAccountUseCase)
        .execute(administrator, suspended.userId, 'Repeated fraud, report 7.', ORIGIN);
      const byAction = await trail().execute(administrator, {
        action: AuditAction.UserSuspended,
        actorId: administrator.userId,
        targetType: 'user',
        targetId: suspended.userId,
      });
      expect(byAction.items).toHaveLength(1);
      expect(byAction.items[0]!.actorName).not.toBeNull();

      const area = await trail().execute(administrator, { action: 'user' });
      expect(area.items.length).toBeGreaterThan(0);
      expect(area.items.every(({ event }) => event.action.startsWith('user.'))).toBe(true);
      // A part of a word is not an area.
      expect((await trail().execute(administrator, { action: 'use' })).items).toEqual([]);

      await harness.moduleRef.get(AuditService).record({
        action: 'fixture.organization',
        targetType: 'fixture',
        targetId: 'one',
        organizationId: world.agency,
      });
      const within = await trail().execute(administrator, {
        action: 'fixture.organization',
        organizationId: world.agency,
      });
      expect(within.items).toHaveLength(1);

      const before = await trail().execute(administrator, {
        action: 'fixture.written',
        until: '2027-02-01T00:00:00.000Z',
      });
      expect(before.items).toEqual([]);
      const from = await trail().execute(administrator, {
        action: 'fixture.written',
        from: '2027-02-01T00:00:00.000Z',
        until: '2027-02-02T00:00:00.000Z',
      });
      expect(from.items).toHaveLength(12);
    });
  });
});
