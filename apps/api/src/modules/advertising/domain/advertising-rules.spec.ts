import { randomUUID } from 'node:crypto';
import { AdCampaignState, AdDeliveryStop } from '@officialjwise/property-booking-contracts';
import {
  PROHIBITED_TARGETING,
  dedupBucket,
  deliveryStops,
  derivedKey,
  isAutomatedClient,
  judgeTargeting,
  prohibitedCategory,
  signClickToken,
  targetsLocality,
  verifyClickToken,
  viewerDigest,
  type DeliveryFacts,
} from './advertising-rules';

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 Safari/605.1.15';

describe('advertising rules', () => {
  /* ------------------------------------------------------------ ADS-018 */

  describe('targeting (ADS-018)', () => {
    it('refuses every named field by category, however it is spelt', () => {
      for (const [category, names] of Object.entries(PROHIBITED_TARGETING)) {
        for (const name of names) {
          expect(prohibitedCategory(name)).toBe(category);
          expect(prohibitedCategory(name.toUpperCase())).toBe(category);
        }
      }
      expect(prohibitedCategory('date_of_birth')).toBe('protected_attribute');
      expect(prohibitedCategory('Date-Of-Birth')).toBe('protected_attribute');
      expect(prohibitedCategory('sexualOrientation')).toBe('protected_attribute');
      expect(prohibitedCategory('household_composition')).toBe('protected_attribute');
      expect(prohibitedCategory('radius_km')).toBe('individual_location');
      expect(prohibitedCategory('IP-Address')).toBe('individual_location');
    });

    it('treats any field announcing an inference about a person as one, whatever it infers', () => {
      for (const field of [
        'inferredReligion',
        'predicted_income',
        'likelyParent',
        'estimatedAge',
        'modelledEthnicity',
        'modeledHealth',
      ]) {
        expect(prohibitedCategory(field)).toBe('inferred_sensitive_characteristic');
      }
      // The bare prefix is not a field that infers anything.
      expect(prohibitedCategory('likely')).toBeNull();
    });

    it('accepts localities by name only, and nothing else', () => {
      expect(judgeTargeting(undefined)).toEqual({ prohibited: [], invalid: [], localities: [] });
      expect(judgeTargeting({ localities: ['East Legon', 'Osu', 'east legon', 'Ridge'] })).toEqual({
        prohibited: [],
        invalid: [],
        localities: ['East Legon', 'Osu', 'Ridge'],
      });
      expect(judgeTargeting({ localities: ['Achimota', 'Dzorwulu'] }).localities).toHaveLength(2);
      expect(
        judgeTargeting({ localities: ['Saint-Étienne', 'Cape Coast', 'Kokrobite’s'] }).invalid,
      ).toEqual([]);
    });

    it('refuses a locality that reads as a coordinate, code or address as a person’s location', () => {
      const verdict = judgeTargeting({
        localities: ['5.6037,-0.1870', 'GA-183-8164', '14 Liberation Road', 'Osu'],
      });
      expect(verdict.prohibited.map((problem) => [problem.field, problem.rule])).toEqual([
        ['targeting.localities[0]', 'individual_location'],
        ['targeting.localities[1]', 'individual_location'],
        ['targeting.localities[2]', 'individual_location'],
      ]);
    });

    it('refuses as invalid what is neither a locality nor a named kind', () => {
      expect(judgeTargeting('Osu').invalid.map((problem) => problem.rule)).toEqual(['object']);
      expect(judgeTargeting(['Osu']).invalid.map((problem) => problem.rule)).toEqual(['object']);
      expect(judgeTargeting({ cities: ['Accra'] }).invalid.map((problem) => problem.field)).toEqual(
        ['targeting.cities'],
      );
      expect(judgeTargeting({ localities: 'Osu' }).invalid.map((problem) => problem.rule)).toEqual([
        'array',
      ]);
      expect(
        judgeTargeting({
          localities: Array.from({ length: 21 }, (_, index) => `Place ${'x'.repeat(index)}`),
        }).invalid.map((problem) => problem.rule),
      ).toEqual(['array']);
      expect(
        judgeTargeting({ localities: ['', 7, '<script>'] }).invalid.map((problem) => problem.rule),
      ).toEqual(['string', 'string', 'locality']);
    });

    it('matches a targeted campaign only where one of its localities is asked for', () => {
      expect(targetsLocality([], null)).toBe(true);
      expect(targetsLocality([], 'Osu')).toBe(true);
      expect(targetsLocality(['East Legon'], null)).toBe(false);
      expect(targetsLocality(['East Legon'], '  east legon ')).toBe(true);
      expect(targetsLocality(['East Legon'], 'East Legon Hills')).toBe(false);
    });
  });

  /* ------------------------------------------------------------ ADS-015 */

  describe('measurement (ADS-015)', () => {
    it('serves no campaign to a request without a user agent, or to a known automated client', () => {
      for (const userAgent of [
        null,
        undefined,
        '',
        '   ',
        'Googlebot/2.1 (+http://www.google.com/bot.html)',
        'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
        'Mozilla/5.0 (compatible; YandexBot/3.0)',
        'facebookexternalhit/1.1',
        'Mozilla/5.0 HeadlessChrome/120.0.0.0',
        'curl/8.4.0',
        'Wget/1.21.4',
        'python-requests/2.31.0',
        'Go-http-client/2.0',
        'okhttp/4.12.0',
        'axios/1.7.2',
        'node-fetch/1.0',
        'Scrapy/2.11',
      ]) {
        expect(isAutomatedClient(userAgent)).toBe(true);
      }
      for (const userAgent of [
        BROWSER,
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      ]) {
        expect(isAutomatedClient(userAgent)).toBe(false);
      }
    });

    it('counts an impression once per half-hour window', () => {
      const at = new Date('2027-05-03T09:00:00.000Z');
      expect(dedupBucket(new Date(at.getTime() + 29 * 60_000 + 59_999))).toBe(dedupBucket(at));
      expect(dedupBucket(new Date(at.getTime() + 30 * 60_000))).toBe(dedupBucket(at) + 1);
    });

    it('keys a viewer’s digest to the day, so it links nothing across days and holds no address', () => {
      const key = derivedKey('a-secret-of-thirty-two-characters!', 'ad-viewer-digest');
      const viewer = { address: '198.51.100.7', userAgent: BROWSER };
      const morning = viewerDigest(key, viewer, new Date('2027-05-03T00:00:00.000Z'));

      expect(morning).toMatch(/^[0-9a-f]{32}$/);
      expect(viewerDigest(key, viewer, new Date('2027-05-03T23:59:59.999Z'))).toBe(morning);
      expect(viewerDigest(key, viewer, new Date('2027-05-04T00:00:00.000Z'))).not.toBe(morning);
      expect(
        viewerDigest(key, { ...viewer, address: '198.51.100.8' }, new Date('2027-05-03T08:00:00Z')),
      ).not.toBe(morning);
      expect(
        viewerDigest(
          derivedKey('another-secret-of-thirty-two-chars', 'ad-viewer-digest'),
          viewer,
          new Date('2027-05-03T00:00:00.000Z'),
        ),
      ).not.toBe(morning);
    });

    it('derives a different key for each purpose', () => {
      const secret = 'a-secret-of-thirty-two-characters!';
      expect(
        derivedKey(secret, 'ad-viewer-digest').equals(derivedKey(secret, 'ad-click-token')),
      ).toBe(false);
    });

    it('signs a click token naming only the impression, and refuses one altered, forged or malformed', () => {
      const key = derivedKey('a-secret-of-thirty-two-characters!', 'ad-click-token');
      const impressionId = randomUUID();
      const token = signClickToken(key, impressionId);

      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(verifyClickToken(key, token)).toBe(impressionId);

      const flipped = `${token[0] === 'A' ? 'B' : 'A'}${token.slice(1)}`;
      expect(verifyClickToken(key, flipped)).toBeNull();
      expect(
        verifyClickToken(derivedKey('another-secret-of-thirty-two-chars', 'ad-click-token'), token),
      ).toBeNull();
      expect(
        verifyClickToken(key, signClickToken(key, randomUUID()).slice(0, 22) + token.slice(22)),
      ).toBeNull();
      for (const malformed of ['', 'x', `${token}=`, `${token}A`, token.slice(1), impressionId]) {
        expect(verifyClickToken(key, malformed)).toBeNull();
      }
    });

    it('accepts one spelling of a token only, not a twin that decodes to the same bytes', () => {
      const key = derivedKey('a-secret-of-thirty-two-characters!', 'ad-click-token');
      const token = signClickToken(key, randomUUID());
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      // The last character's two low bits are padding: flipping one changes no byte.
      const twin = `${token.slice(0, -1)}${alphabet[alphabet.indexOf(token.at(-1)!) ^ 1]}`;

      expect(twin).not.toBe(token);
      expect(Buffer.from(twin, 'base64url').equals(Buffer.from(token, 'base64url'))).toBe(true);
      expect(verifyClickToken(key, twin)).toBeNull();
    });
  });

  /* ---------------------------------------------------- ADS-013, ADS-014 */

  describe('why a campaign does not deliver', () => {
    const facts: DeliveryFacts = {
      state: AdCampaignState.Active,
      startsAt: new Date('2027-05-01T00:00:00.000Z'),
      endsAt: new Date('2027-06-01T00:00:00.000Z'),
      budgetMinor: 1_000n,
      spentMinor: 0n,
      unitPriceMinor: 100n,
    };
    const at = new Date('2027-05-15T12:00:00.000Z');

    it('names nothing while it delivers', () => {
      expect(deliveryStops(facts, at, true, true)).toEqual([]);
    });

    it('names every reason at once, in a fixed order', () => {
      expect(
        deliveryStops(
          { ...facts, state: AdCampaignState.Paused, spentMinor: 950n },
          new Date('2027-04-30T00:00:00.000Z'),
          false,
          false,
        ),
      ).toEqual([
        AdDeliveryStop.PausedByAdvertiser,
        AdDeliveryStop.NotStarted,
        AdDeliveryStop.ListingNotEligible,
        AdDeliveryStop.PlacementNotEntitled,
        AdDeliveryStop.BudgetSpent,
      ]);
      expect(
        deliveryStops({ ...facts, state: AdCampaignState.Ended }, facts.endsAt, true, true),
      ).toEqual([AdDeliveryStop.Ended, AdDeliveryStop.ScheduleOver]);
    });

    it('is spent when what is left cannot pay for one more unit, not only at zero', () => {
      expect(deliveryStops({ ...facts, spentMinor: 900n }, at, true, true)).toEqual([]);
      expect(deliveryStops({ ...facts, spentMinor: 901n }, at, true, true)).toEqual([
        AdDeliveryStop.BudgetSpent,
      ]);
      expect(deliveryStops({ ...facts, spentMinor: 1_000n }, at, true, true)).toEqual([
        AdDeliveryStop.BudgetSpent,
      ]);
    });

    it('ADS-021: stops, and says so, while the subscription includes none of its placements', () => {
      expect(deliveryStops(facts, at, true, false)).toEqual([AdDeliveryStop.PlacementNotEntitled]);
    });
  });
});
