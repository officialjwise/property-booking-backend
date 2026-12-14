import { ErrorCode, PlatformRole } from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import {
  AdChargeUnit,
  AdPlacement,
  advertisingWorld,
  priceSlot,
  startCampaign,
  type AdvertisingWorld,
} from '../support/advertising-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson } from '../support/organization-flows';
import { CreateAdCampaignUseCase } from '../../src/modules/advertising/application/ad-campaigns.use-cases';

const START = '2027-05-03T09:00:00.000Z';

/**
 * ADS-017 posts each campaign's charges to the ledger as a receivable, which
 * is collected through payment collection. While that is switched off, as
 * it is in production until [GATE-PSP], a campaign could run up a debt
 * nobody can pay, so none is started: the same answer FEE-017 gave the
 * listing fee. The rate card is still kept, because pricing a slot charges
 * nobody.
 */
describe('starting a campaign while payment collection is off (ADS-017)', () => {
  let harness: ApplicationHarness;
  let world: AdvertisingWorld;

  beforeAll(async () => {
    harness = await bootApplication(START, { payments: false });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await advertisingWorld(harness);
    await priceSlot(harness, AdPlacement.SearchResult, AdChargeUnit.Impression, 100);
  });

  it('is refused ADVERTISING_BILLING_OFF, and nothing is written', async () => {
    await expect(startCampaign(harness, world)).rejects.toMatchObject({
      code: ErrorCode.ADVERTISING_BILLING_OFF,
    });
    const counts = await harness.dataSource.query<Array<{ campaigns: number; audits: number }>>(
      `SELECT (SELECT count(*)::int FROM ad_campaigns) AS campaigns,
              (SELECT count(*)::int FROM audit_events WHERE action LIKE 'ad_campaign.%') AS audits`,
    );
    expect(counts).toEqual([{ campaigns: 0, audits: 0 }]);
  });

  it('still tells someone outside the organization that nothing is there, before saying collection is off', async () => {
    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    await expect(
      harness.moduleRef
        .get(CreateAdCampaignUseCase)
        .execute(await support.subject(), world.ownerOrganization, {
          listingId: world.listingId,
          name: 'Not theirs',
          objective: 'reach',
          placements: [AdPlacement.SearchResult],
          pricingModel: 'fixed_price',
          budgetMinor: 1_000,
          currency: 'GHS',
          startsAt: harness.clock.now(),
          endsAt: new Date(harness.clock.nowMs() + 86_400_000),
          targeting: undefined,
        }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
