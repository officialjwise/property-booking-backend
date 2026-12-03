import { api, bootHttp, type HttpHarness } from '../support/http-harness';

/**
 * SEA-029: one client cannot walk the catalogue at will. With the page-size
 * and depth caps, the `search` throttler bounds how much of it one address
 * can read in a window: `SEARCH_THROTTLE_LIMIT` requests to search, and as
 * many to the map, each counted on its own. Booted with a limit of three.
 */
describe('search rate limit (SEA-029)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    // Set before boot: the throttler reads it once.
    process.env.SEARCH_THROTTLE_LIMIT = '3';
    harness = await bootHttp();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('refuses a search past the limit in the window', async () => {
    for (let request = 0; request < 3; request += 1) {
      await harness.http().get(api('/published-listings?intent=sale')).expect(200);
    }
    const refused = await harness.http().get(api('/published-listings?intent=sale')).expect(429);
    expect(refused.headers['x-correlation-id']).toBeDefined();
  });

  it('refuses a map request past the limit in the window', async () => {
    const viewport = api('/published-listing-clusters?intent=sale&zoom=10&bbox=5.5,-0.3,5.7,-0.1');
    for (let request = 0; request < 3; request += 1) {
      await harness.http().get(viewport).expect(200);
    }
    await harness.http().get(viewport).expect(429);
    // Other public routes keep their own, wider limit.
    await harness.http().get(api('/health/live')).expect(200);
  });
});
