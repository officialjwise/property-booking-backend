import { randomUUID } from 'node:crypto';
import { ErrorCode, OrganizationRole, type Uuid } from '@officialjwise/property-booking-contracts';
import { OrganizationEntitlements } from '../../src/modules/fees/application/subscriptions/entitlements';
import { PaySubscriptionInSandboxUseCase } from '../../src/modules/fees/application/subscriptions/subscription-payments';
import { ListSubscriptionPlansUseCase } from '../../src/modules/fees/application/subscriptions/subscription-plans.use-cases';
import {
  ChangeSubscriptionUseCase,
  SubscribeUseCase,
} from '../../src/modules/fees/application/subscriptions/subscriptions.use-cases';
import { truncateAll } from '../database-harness';
import { authorityWorld, type AuthorityWorld } from '../support/authority-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person } from '../support/organization-flows';
import { EVERYTHING, publishPlan } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';

/**
 * Subscriptions are billed through payment collection, which is off in
 * production until [GATE-PSP]. While it is off nobody subscribes or
 * changes plan, because nobody could pay, the answer FEE-017 gave the
 * listing fee and ADS-017 advertising. Plans may still be published, which
 * charges nobody, and a subscription that began while it was on can still
 * be cancelled.
 */
describe('subscriptions while payment collection is off', () => {
  let harness: ApplicationHarness;
  let world: AuthorityWorld;

  const counts = () =>
    harness.dataSource.query<Array<{ subscriptions: number; invoices: number; audits: number }>>(
      `SELECT (SELECT count(*)::int FROM organization_subscriptions) AS subscriptions,
              (SELECT count(*)::int FROM subscription_invoices) AS invoices,
              (SELECT count(*)::int FROM audit_events WHERE action LIKE 'subscription.%') AS audits`,
    );

  beforeAll(async () => {
    harness = await bootApplication(START, { payments: false });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await authorityWorld(harness);
  });

  it('publishes and lists a plan, refuses SUBSCRIPTION_BILLING_OFF to subscribe, and writes nothing', async () => {
    const plan = await publishPlan(harness, { entitlements: EVERYTHING });
    expect(
      (await harness.moduleRef.get(ListSubscriptionPlansUseCase).execute({ limit: 10 })).items,
    ).toHaveLength(1);

    await expect(
      harness.moduleRef
        .get(SubscribeUseCase)
        .execute(
          await world.owner.subject(),
          world.ownerOrganization,
          { planVersionId: plan.version.id as Uuid, acceptTerms: true },
          `subscribe-${randomUUID()}`,
        ),
    ).rejects.toMatchObject({ code: ErrorCode.SUBSCRIPTION_BILLING_OFF });
    // Someone outside the organization learns nothing, before hearing that collection is off.
    const outsider = await person(harness, 'outsider@example.test');
    await expect(
      harness.moduleRef
        .get(SubscribeUseCase)
        .execute(
          await outsider.subject(),
          world.ownerOrganization,
          { planVersionId: plan.version.id as Uuid, acceptTerms: true },
          `subscribe-${randomUUID()}`,
        ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    // A member who could not subscribe anyway is told that first.
    const member = await person(harness, 'member@owner.test');
    await addMember(harness, world.owner, world.ownerOrganization, member, OrganizationRole.Agent);
    await expect(
      harness.moduleRef
        .get(SubscribeUseCase)
        .execute(
          await member.subject(),
          world.ownerOrganization,
          { planVersionId: plan.version.id as Uuid, acceptTerms: true },
          `subscribe-${randomUUID()}`,
        ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(await counts()).toEqual([{ subscriptions: 0, invoices: 0, audits: 0 }]);
    expect(
      (await harness.moduleRef.get(OrganizationEntitlements).of(null, world.ownerOrganization))
        .source,
    ).toBe('baseline');
  });

  it('refuses a plan change and a payment, and still lets a subscription begun while it was on be cancelled', async () => {
    const trial = await publishPlan(harness, { entitlements: EVERYTHING, trialDays: 14 });
    const other = await publishPlan(harness, { entitlements: EVERYTHING, priceMinor: 100_00 });
    // As if begun while collection was on: a trial, live.
    const subscriptionId = randomUUID();
    await harness.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO organization_subscriptions (id, organization_id, plan_version_id, state,
           trial_plan_id, cancel_at_period_end, terms_accepted_at, subscribe_key, started_by,
           started_at, version)
         VALUES ($1, $2, $3, 'live', $4, false, $5, 'begun-while-on', $6, $5, 1)`,
        [
          subscriptionId,
          world.ownerOrganization,
          trial.version.id,
          trial.plan.id,
          harness.clock.now(),
          world.owner.userId,
        ],
      );
      await manager.query(
        `INSERT INTO subscription_periods (id, subscription_id, invoice_id, plan_version_id, kind,
           period, granted_at)
         VALUES ($1, $2, NULL, $3, 'trial', daterange('2027-05-03', '2027-05-17', '[)'), $4)`,
        [randomUUID(), subscriptionId, trial.version.id, harness.clock.now()],
      );
    });
    const change = harness.moduleRef.get(ChangeSubscriptionUseCase);

    await expect(
      change.execute(await world.owner.subject(), world.ownerOrganization, {
        nextPlanVersionId: other.version.id as Uuid,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.SUBSCRIPTION_BILLING_OFF });
    await expect(
      harness.moduleRef
        .get(PaySubscriptionInSandboxUseCase)
        .execute(await world.owner.subject(), randomUUID(), 'succeeded'),
    ).rejects.toMatchObject({ code: ErrorCode.SUBSCRIPTION_BILLING_OFF });

    const cancelled = await change.execute(await world.owner.subject(), world.ownerOrganization, {
      cancelAtPeriodEnd: true,
    });
    expect(cancelled.subscription).toMatchObject({ state: 'live', cancelAtPeriodEnd: true });
    expect(cancelled.openInvoiceId).toBeNull();
  });
});
