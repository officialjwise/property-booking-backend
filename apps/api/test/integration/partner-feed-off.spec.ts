import {
  ChannelAdapterStatus,
  ErrorCode,
  PartnerAccessRefusal,
} from '@officialjwise/property-booking-contracts';
import { presentPartner } from '../../src/modules/partners/api/presenters';
import { ListChannelAdaptersUseCase } from '../../src/modules/partners/application/channel-adapters';
import { ReadPartnersUseCase } from '../../src/modules/partners/application/partner-registry.use-cases';
import { truncateAll } from '../database-harness';
import { catalogueWorld, moderatorOf, publish, readyListing } from '../support/catalogue-flows';
import { feeAdministrator } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { contractedPartner, partnerProfile, readFeed, syncFeeds } from '../support/partner-flows';
import { entitled } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';

/**
 * Phase 8 slice 4, both switches the other way round from the rest of the
 * suite: the partner feed off, as production has it until [GATE-PARTNER],
 * and channel synchronization on, which production refuses at boot
 * (`env.schema.spec.ts`). The switch is read at every request and every
 * run, so nothing a partner was given before reaches it while it is off.
 */
describe('the partner feed switched off, and channel sync switched on (PRT-005, PRT-023, PRT-024, INV-E4)', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication(START, { partnerFeed: false, channelSync: true });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
  });

  it('serves no partner, logs each refusal, and its sync writes nothing (PRT-005)', async () => {
    const world = await catalogueWorld(harness);
    const listingId = await readyListing(harness, world, await moderatorOf(harness), 'owner');
    await publish(harness, world.owner, listingId);
    await harness.deliverOutbox();
    await entitled(harness, world.owner, world.ownerOrganization);
    const partner = await contractedPartner(harness);

    for (const read of [
      () => readFeed(harness, partner.key),
      () => partnerProfile(harness, partner.key),
    ]) {
      await expect(read()).rejects.toMatchObject({
        code: ErrorCode.FEATURE_DISABLED,
        httpStatus: 403,
      });
    }
    expect(
      await harness.dataSource.query(
        `SELECT status_code, refusal, items_served FROM partner_access_log WHERE partner_id = $1`,
        [partner.id],
      ),
    ).toEqual([
      { status_code: 403, refusal: ErrorCode.FEATURE_DISABLED, items_served: 0 },
      { status_code: 403, refusal: ErrorCode.FEATURE_DISABLED, items_served: 0 },
    ]);
    await syncFeeds(harness);
    expect(await harness.dataSource.query(`SELECT 1 FROM partner_feed_changes`)).toEqual([]);
    expect(await harness.dataSource.query(`SELECT 1 FROM partner_feed_items`)).toEqual([]);
    const admin = await (await feeAdministrator(harness)).subject();
    expect(
      presentPartner(await harness.moduleRef.get(ReadPartnersUseCase).one(admin, partner.id)),
    ).toMatchObject({
      accessRefusal: PartnerAccessRefusal.FeedOff,
    });
  });

  it('reports the channel adapter unconfigured with the switch on: nothing is built behind it (PRT-023, PRT-024, INV-E4)', async () => {
    const admin = await (await feeAdministrator(harness)).subject();
    const page = await harness.moduleRef.get(ListChannelAdaptersUseCase).execute(admin, {});
    expect(page.items).toEqual([
      {
        code: 'outbound-channel',
        status: ChannelAdapterStatus.Unconfigured,
        reason: expect.stringContaining('[GATE-PARTNER]') as string,
        featureEnabled: true,
        // Signing the administrator in moves the clock; the check is at the read.
        checkedAt: harness.clock.now().toISOString(),
      },
    ]);
    expect(page.pageInfo).toEqual({ nextCursor: null, hasNextPage: false, limit: 20 });
  });
});
