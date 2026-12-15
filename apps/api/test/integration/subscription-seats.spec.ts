import { ErrorCode, OrganizationRole } from '@officialjwise/property-booking-contracts';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
} from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import { truncateAll } from '../database-harness';
import { authorityWorld, type AuthorityWorld } from '../support/authority-flows';
import { signedInAgain } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person, type Person } from '../support/organization-flows';
import {
  EVERYTHING,
  LITTLE,
  changeSubscription,
  paySubscription,
  publishPlan,
  runSubscriptionBilling,
  subscribe,
} from '../support/subscription-flows';

interface Refusal {
  readonly code?: string;
  readonly details?: ReadonlyArray<{ field: string; rule: string; message: string }>;
}

const START = '2027-05-03T09:00:00.000Z';

/**
 * Staff seats, one of a subscription's entitlements (ADS-020 to ADS-022).
 * Booted with `SUBSCRIPTION_BASELINE_STAFF_SEATS=2`: what an organization
 * holds with no subscription in force. A seat is an active member or an
 * open invitation. Fewer seats never remove anyone: they stop the next
 * invitation, and an acceptance past the count, and say how to restore them.
 */
describe('staff seats (ADS-020 to ADS-022)', () => {
  let harness: ApplicationHarness;
  let world: AuthorityWorld;

  const administrator = () => signedInAgain(harness, world.agent);
  const invite = async (email: string) =>
    harness.moduleRef
      .get(InviteMemberUseCase)
      .execute(await (await administrator()).subject(), world.agency, {
        email,
        role: OrganizationRole.Agent,
      });
  const accept = async (who: Person, invitationId: string) =>
    harness.moduleRef
      .get(AcceptInvitationUseCase)
      .execute(await (await signedInAgain(harness, who)).subject(), invitationId);
  const members = async () =>
    (
      await harness.dataSource.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM organization_memberships
          WHERE organization_id = $1 AND status = 'active'`,
        [world.agency],
      )
    )[0]!.n;
  const people = () =>
    harness.dataSource.query<Array<{ memberships: unknown; invitations: unknown }>>(
      `SELECT (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM organization_memberships m
                WHERE m.organization_id = $1) AS memberships,
              (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM organization_invitations i
                WHERE i.organization_id = $1) AS invitations`,
      [world.agency],
    );
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return error as Refusal;
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const restore = `To restore: GET /subscription-plans, then POST or PATCH /organizations/`;

  beforeAll(async () => {
    harness = await bootApplication(START, { baselineStaffSeats: 2 });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await authorityWorld(harness);
  });

  it('counts an active member or an open invitation as a seat, and refuses the next invitation past the baseline, naming the route to restore and writing nothing', async () => {
    expect(await members()).toBe(1);
    const first = await invite('first@agency.test');

    const before = await people();
    const refusal = await refusalOf(() => invite('second@agency.test'));
    expect(refusal).toMatchObject({
      code: ErrorCode.ENTITLEMENT_REQUIRED,
      details: [expect.objectContaining({ field: 'staff_seats', rule: 'entitlement' })],
    });
    expect(refusal.details![0]!.message).toBe(
      `2 of 2 seats in use. ${restore}${world.agency}/subscription.`,
    );
    expect(await people()).toEqual(before);

    // Accepting the open invitation takes the seat it held, and no other.
    await accept(await person(harness, 'first@agency.test'), first.invitation.id);
    expect(await members()).toBe(2);
  });

  it('sends one invitation when six race for the last seat, in rounds, and refuses the rest', async () => {
    expect(await members()).toBe(1);
    const inviteMember = harness.moduleRef.get(InviteMemberUseCase);
    for (let round = 0; round < 3; round += 1) {
      // Each round starts with one seat free: the last round's invitation has lapsed.
      harness.clock.set(new Date(Date.parse(START) + round * 15 * 86_400_000).toISOString());
      const subject = await (await administrator()).subject();
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, racer) =>
          inviteMember.execute(subject, world.agency, {
            email: `race-${round}-${racer}@agency.test`,
            role: OrganizationRole.Agent,
          }),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(
        results
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => (result.reason as Refusal).code),
      ).toEqual(Array<string>(5).fill(ErrorCode.ENTITLEMENT_REQUIRED));
      const [open] = await harness.dataSource.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM organization_invitations
          WHERE organization_id = $1 AND status = 'pending' AND expires_at > $2`,
        [world.agency, harness.clock.now()],
      );
      expect(open!.n).toBe(1);
    }
    expect(await members()).toBe(1);
  });

  it('a plan with more seats lifts the count; a downgrade removes nobody, and refuses the next invitation and an acceptance past it, the invitation staying open', async () => {
    const top = await publishPlan(harness, { entitlements: EVERYTHING });
    const basic = await publishPlan(harness, { entitlements: LITTLE, priceMinor: 50_00 });
    const record = await subscribe(harness, await administrator(), world.agency, top.version.id);
    await paySubscription(harness, await administrator(), record.openInvoiceId!);
    for (const name of ['a', 'b', 'c']) {
      const joining = await person(harness, `${name}@agency.test`);
      const { invitation } = await invite(joining.email);
      await accept(joining, invitation.id);
    }
    expect(await members()).toBe(4);

    harness.clock.set('2027-05-10T09:00:00.000Z');
    await changeSubscription(harness, await administrator(), world.agency, {
      nextPlanVersionId: basic.version.id,
    });
    harness.clock.set('2027-05-27T09:00:00.000Z');
    await runSubscriptionBilling(harness);
    const [renewal] = await harness.dataSource.query<Array<{ id: string }>>(
      `SELECT id FROM subscription_invoices WHERE subscription_id = $1 AND status = 'issued'`,
      [record.subscription.id],
    );
    await paySubscription(harness, await administrator(), renewal!.id);
    harness.clock.set('2027-06-01T09:00:00.000Z');
    const late = await person(harness, 'late@agency.test');
    const { invitation: lateInvitation } = await invite(late.email);

    // The lower month begins: two seats. Nobody is removed.
    harness.clock.set('2027-06-03T00:00:00.000Z');
    expect(await members()).toBe(4);
    const before = await people();
    const invited = await refusalOf(() => invite('next@agency.test'));
    expect(invited).toMatchObject({ code: ErrorCode.ENTITLEMENT_REQUIRED });
    expect(invited.details![0]!.message).toBe(
      `5 of 2 seats in use. ${restore}${world.agency}/subscription.`,
    );
    const accepted = await refusalOf(() => accept(late, lateInvitation.id));
    expect(accepted).toMatchObject({
      code: ErrorCode.ENTITLEMENT_REQUIRED,
      details: [expect.objectContaining({ field: 'staff_seats' })],
    });
    expect(accepted.details![0]!.message).toContain('4 of 2 seats in use.');
    expect(await people()).toEqual(before);

    // More seats again at once: an upgrade is in force when it is made, and
    // the month already paid for runs out on it (the product owner's rule of
    // 2026-12-15, as revised that day). The invitation refused a place, still
    // open, is accepted at once, with nothing new to pay until the next month.
    harness.clock.set('2027-06-10T09:00:00.000Z');
    const upgraded = await changeSubscription(harness, await administrator(), world.agency, {
      nextPlanVersionId: top.version.id,
    });
    expect(upgraded.openInvoiceId).toBeNull();
    await accept(late, lateInvitation.id);
    expect(await members()).toBe(5);
    await invite('another@agency.test');
    harness.clock.set('2027-06-26T09:00:00.000Z');
    await runSubscriptionBilling(harness);
    const [higher] = await harness.dataSource.query<Array<{ id: string; total: string }>>(
      `SELECT id, total_amount_minor::text AS total FROM subscription_invoices
        WHERE subscription_id = $1 AND status = 'issued'`,
      [record.subscription.id],
    );
    expect(higher!.total).toBe('25000');
    await paySubscription(harness, await administrator(), higher!.id);
    harness.clock.set('2027-07-03T00:00:00.000Z');
    expect(await members()).toBe(5);

    // Lapsed or not, the baseline's seats remove nobody either.
    harness.clock.set('2027-09-01T00:00:00.000Z');
    await runSubscriptionBilling(harness);
    expect(await members()).toBe(5);
    expect(await refusalOf(() => invite('after@agency.test'))).toMatchObject({
      code: ErrorCode.ENTITLEMENT_REQUIRED,
    });
  });
});
