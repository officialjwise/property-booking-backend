import { Client } from 'pg';
import { AdDeliveryStop, ErrorCode } from '@officialjwise/property-booking-contracts';
import {
  ChangeAdCampaignUseCase,
  GetAdCampaignUseCase,
  type AdCampaignRecord,
} from '../../src/modules/advertising/application/ad-campaigns.use-cases';
import {
  AdDelivery,
  type DeliveryCandidate,
} from '../../src/modules/advertising/application/ad-delivery';
import { truncateAll } from '../database-harness';
import {
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  advertisingWorld,
  ledgerOfSpend,
  priceSlot,
  rawImpression,
  startCampaign,
  viewer,
  type AdvertisingWorld,
} from '../support/advertising-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
}

const START = '2027-05-03T09:00:00.000Z';

/**
 * ADS-014: budget enforced server-side with a hard cap; delivery stops when
 * the cap is reached rather than overspending and reconciling later.
 *
 * Held to the standard of INV-A and INV-B12. The guard is the database's: a
 * trigger prices every delivery under the campaign's row lock and adds its
 * charge to the spend in place, and `ad_campaigns_spend_within_budget`
 * refuses any spend past the budget. These tests make deliveries compete for
 * the last of a budget: through the application, all reading the budget
 * with room left before any of them spends; through raw SQL from separate
 * connections; and in a forced interleaving seen waiting in
 * `pg_stat_activity`. In every one, the spend stops at the cap and equals
 * the sum of the deliveries' charges.
 */
describe('the hard budget cap (ADS-014)', () => {
  let harness: ApplicationHarness;
  let world: AdvertisingWorld;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const delivery = () => use(AdDelivery);
  const candidateOf = (record: AdCampaignRecord): DeliveryCandidate => ({
    campaignId: record.campaign.id,
    organizationId: record.campaign.organizationId,
    listingId: record.campaign.listingId,
  });
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      const driver = (error as { driverError?: Refusal }).driverError;
      return driver ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const connection = async (): Promise<Client> => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    return client;
  };
  const waitUntilSomeoneWaits = async (): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const [row] = await harness.dataSource.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (row!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('no backend ever waited on the held lock');
  };
  const stopsOf = async (record: AdCampaignRecord) =>
    (
      await use(GetAdCampaignUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        record.campaign.id,
      )
    ).stops;

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await advertisingWorld(harness);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 100);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Click, 250);
  });

  it('stops concurrent impressions exactly at the cap, in rounds, each reading the budget with room left', async () => {
    for (let round = 0; round < 5; round += 1) {
      // 10 impressions at 100 fit a budget of 1,050; the 50 left pays for none.
      const record = await startCampaign(harness, world, { budgetMinor: 1_050 });
      const [candidate] = (
        await delivery().candidates(AdPlacement.SearchResult, harness.clock.now(), null)
      ).filter((entry) => entry.campaignId === record.campaign.id);
      expect(candidate).toBeDefined();

      // Every request was handed the campaign while it had all its budget left.
      const served = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          delivery().serve(AdPlacement.SearchResult, [candidate!], viewer(round * 100 + index), 1),
        ),
      );

      expect(served.filter((page) => page.length === 1)).toHaveLength(10);
      expect(await ledgerOfSpend(harness, record.campaign.id)).toEqual({
        budget: 1_050,
        spent: 1_000,
        charged: 1_000,
        deliveries: 10,
        charges: 10,
      });
      expect(await stopsOf(record)).toEqual([AdDeliveryStop.BudgetSpent]);
      // End it, so the next round's campaign competes alone.
      await use(ChangeAdCampaignUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        record.campaign.id,
        { version: record.campaign.version, state: 'ended' },
      );
    }
  });

  it('spends a budget that divides exactly to the last minor unit, and not one more', async () => {
    const record = await startCampaign(harness, world, { budgetMinor: 1_000 });
    const candidate = candidateOf(record);

    const served = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        delivery().serve(AdPlacement.SearchResult, [candidate], viewer(index), 1),
      ),
    );

    expect(served.flat()).toHaveLength(10);
    expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
      budget: 1_000,
      spent: 1_000,
      charged: 1_000,
    });
    // Spent: no candidate any more, and a stale candidate is refused by the database.
    expect(
      await delivery().candidates(AdPlacement.SearchResult, harness.clock.now(), null),
    ).toEqual([]);
    expect(await delivery().serve(AdPlacement.SearchResult, [candidate], viewer(99), 1)).toEqual(
      [],
    );
    expect((await ledgerOfSpend(harness, record.campaign.id)).spent).toBe(1_000);
  });

  it('stops raw inserts from separate connections at the cap, whoever writes', async () => {
    for (let round = 0; round < 3; round += 1) {
      const record = await startCampaign(harness, world, { budgetMinor: 550 });
      const clients = await Promise.all(Array.from({ length: 12 }, () => connection()));
      try {
        const outcomes = await Promise.allSettled(
          clients.map(async (client) => {
            await client.query('BEGIN');
            try {
              await rawImpression(client, record, harness.clock.now());
              await client.query('COMMIT');
            } catch (error) {
              await client.query('ROLLBACK');
              throw error;
            }
          }),
        );

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(5);
        const refusals = outcomes
          .filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
          .map((outcome) => outcome.reason as Refusal);
        expect(refusals).toHaveLength(7);
        for (const refusal of refusals) {
          expect(refusal).toMatchObject({
            code: '23514',
            constraint: 'ad_campaigns_spend_within_budget',
          });
        }
        expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
          budget: 550,
          spent: 500,
          charged: 500,
          deliveries: 5,
        });
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
    }
  });

  it('makes the second writer for the last unit wait, then refuses it when the first commits', async () => {
    const record = await startCampaign(harness, world, { budgetMinor: 200 });
    await delivery().serve(AdPlacement.SearchResult, [candidateOf(record)], viewer(1), 1);
    const first = await connection();
    const second = await connection();
    try {
      await first.query('BEGIN');
      await rawImpression(first, record, harness.clock.now());
      // The first holds the campaign's row lock, its last unit spent and not committed.
      await second.query('BEGIN');
      const racing = rawImpression(second, record, harness.clock.now()).then(
        () => null,
        (error: Refusal) => error,
      );
      await waitUntilSomeoneWaits();
      await first.query('COMMIT');

      expect(await racing).toMatchObject({
        code: '23514',
        constraint: 'ad_campaigns_spend_within_budget',
      });
      await second.query('ROLLBACK');
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        budget: 200,
        spent: 200,
        charged: 200,
        deliveries: 2,
      });
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('gives the last unit to the waiting writer when the first rolls back', async () => {
    const record = await startCampaign(harness, world, { budgetMinor: 200 });
    await delivery().serve(AdPlacement.SearchResult, [candidateOf(record)], viewer(1), 1);
    const first = await connection();
    const second = await connection();
    try {
      await first.query('BEGIN');
      await rawImpression(first, record, harness.clock.now());
      await second.query('BEGIN');
      const racing = rawImpression(second, record, harness.clock.now()).then(
        () => null,
        (error: Refusal) => error,
      );
      await waitUntilSomeoneWaits();
      await first.query('ROLLBACK');

      expect(await racing).toBeNull();
      await second.query('COMMIT');
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        spent: 200,
        charged: 200,
        deliveries: 2,
      });
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('makes a delivery wait behind a pause, then refuses it when the pause commits', async () => {
    // The trigger reads the campaign under its row lock, so a change in flight
    // is waited for and then seen. Read without the lock, the campaign would
    // still look active, and the charge would land after the pause.
    const record = await startCampaign(harness, world, { budgetMinor: 1_000 });
    const pauser = await connection();
    const writer = await connection();
    try {
      await pauser.query('BEGIN');
      await pauser.query(
        `UPDATE ad_campaigns SET state = 'paused', version = version + 1 WHERE id = $1`,
        [record.campaign.id],
      );
      await writer.query('BEGIN');
      const racing = rawImpression(writer, record, harness.clock.now()).then(
        () => null,
        (error: Refusal) => error,
      );
      await waitUntilSomeoneWaits();
      await pauser.query('COMMIT');

      expect(await racing).toMatchObject({
        code: '23514',
        constraint: 'ad_deliveries_campaign_active',
      });
      await writer.query('ROLLBACK');
      expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
        spent: 0,
        charged: 0,
        deliveries: 0,
      });
    } finally {
      await pauser.end();
      await writer.end();
    }
  });

  it('charges a traffic campaign by the click, and stops its clicks at the cap', async () => {
    // Four clicks at 250 fit 1,000. Impressions cost nothing.
    const record = await startCampaign(harness, world, {
      objective: AdObjective.Traffic,
      budgetMinor: 1_000,
    });
    const candidate = candidateOf(record);
    const impressions = (
      await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          delivery().serve(AdPlacement.SearchResult, [candidate], viewer(index), 1),
        ),
      )
    ).flat();
    expect(impressions).toHaveLength(10);
    expect((await ledgerOfSpend(harness, record.campaign.id)).spent).toBe(0);

    const counted = await Promise.all(
      impressions.map((served, index) => delivery().recordClick(served.clickToken, viewer(index))),
    );

    expect(counted.filter(Boolean)).toHaveLength(4);
    expect(await ledgerOfSpend(harness, record.campaign.id)).toMatchObject({
      budget: 1_000,
      spent: 1_000,
      charged: 1_000,
      charges: 4,
    });
    // It cannot pay for another click, so it is not shown again either.
    expect(await delivery().serve(AdPlacement.SearchResult, [candidate], viewer(50), 1)).toEqual(
      [],
    );
    expect(await stopsOf(record)).toEqual([AdDeliveryStop.BudgetSpent]);
  });

  it('never lets a budget fall below the spend, with deliveries racing the change', async () => {
    for (let round = 0; round < 5; round += 1) {
      const record = await startCampaign(harness, world, { budgetMinor: 1_000 });
      const candidate = candidateOf(record);
      for (let index = 0; index < 5; index += 1) {
        await delivery().serve(
          AdPlacement.SearchResult,
          [candidate],
          viewer(round * 50 + index),
          1,
        );
      }
      // Spent 500. The advertiser cuts the budget to 500 while five more race for it.
      const [change, ...deliveries] = await Promise.allSettled([
        use(ChangeAdCampaignUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          record.campaign.id,
          { version: record.campaign.version, budgetMinor: 500 },
        ),
        ...Array.from({ length: 5 }, (_, index) =>
          delivery().serve(
            AdPlacement.SearchResult,
            [candidate],
            viewer(round * 50 + 10 + index),
            1,
          ),
        ),
      ]);

      const after = await ledgerOfSpend(harness, record.campaign.id);
      expect(after.spent).toBe(after.charged);
      expect(after.spent).toBeLessThanOrEqual(after.budget);
      const won = deliveries.filter(
        (outcome) => outcome.status === 'fulfilled' && outcome.value.length === 1,
      ).length;
      if (change.status === 'fulfilled') {
        // The cut landed while the spend was 500 or less: nothing after it was charged past it.
        expect(after.budget).toBe(500);
        expect(after.spent).toBe(500);
        expect(won).toBe(0);
      } else {
        expect(change.reason).toMatchObject({ code: ErrorCode.AD_BUDGET_BELOW_SPEND });
        expect(after.budget).toBe(1_000);
        expect(after.spent).toBe(500 + won * 100);
        expect(won).toBeGreaterThan(0);
      }
      await use(ChangeAdCampaignUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        record.campaign.id,
        {
          version: (
            await harness.dataSource.query<Array<{ version: number }>>(
              `SELECT version FROM ad_campaigns WHERE id = $1`,
              [record.campaign.id],
            )
          )[0]!.version,
          state: 'ended',
        },
      );
    }
  });

  it('refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL', async () => {
    const record = await startCampaign(harness, world, { budgetMinor: 1_000 });
    await delivery().serve(AdPlacement.SearchResult, [candidateOf(record)], viewer(1), 1);
    const id = record.campaign.id;

    expect(
      await refusalOf(() =>
        harness.dataSource.query(`UPDATE ad_campaigns SET spent_minor = 0 WHERE id = $1`, [id]),
      ),
    ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_spend_by_delivery_only' });
    expect(
      await refusalOf(() =>
        harness.dataSource.query(`UPDATE ad_campaigns SET spent_minor = 900 WHERE id = $1`, [id]),
      ),
    ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_spend_by_delivery_only' });
    expect(
      await refusalOf(() =>
        harness.dataSource.query(`UPDATE ad_campaigns SET budget_minor = 50 WHERE id = $1`, [id]),
      ),
    ).toMatchObject({ code: '23514', constraint: 'ad_campaigns_spend_within_budget' });
    expect(
      await refusalOf(() =>
        harness.dataSource.query(
          `UPDATE ad_deliveries SET charged_minor = 0 WHERE campaign_id = $1`,
          [id],
        ),
      ),
    ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_append_only' });
    expect(
      await refusalOf(() =>
        harness.dataSource.query(`DELETE FROM ad_deliveries WHERE campaign_id = $1`, [id]),
      ),
    ).toMatchObject({ code: '23514', constraint: 'ad_deliveries_append_only' });
    expect(await ledgerOfSpend(harness, id)).toMatchObject({ spent: 100, charged: 100 });
  });
});
