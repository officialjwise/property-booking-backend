import {
  PartnerState,
  ReferralConversionKind,
  ReferralExclusion,
  ReferralTargetKind,
} from '@officialjwise/property-booking-contracts';
import {
  arrivalExclusion,
  canonicalLink,
  conversionRefusal,
  hashToken,
  isKnownBot,
  lastTouch,
  linkQuery,
  mintAttributionToken,
  signLink,
  signatureValid,
  targetValid,
  termsInForce,
  tokenWellFormed,
  type ClaimedArrival,
  type ReferralLinkParts,
} from './referral-rules';

const SECRET = 'referral-signing-secret-for-unit-tests-only';
const PARTNER = '0b3c3c1e-5f6a-4d8e-9a1b-2c3d4e5f6a7b';
const OTHER_PARTNER = '7a6f5e4d-3c2b-4a19-8e7d-6c5b4a392817';
const LISTING = '2f1e0d9c-8b7a-4695-a483-72615f4e3d2c';
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

const link: ReferralLinkParts = {
  partnerId: PARTNER,
  targetKind: ReferralTargetKind.Listing,
  target: LISTING,
  campaign: 'spring-2027',
};

describe('referral links are signed, and a forged or altered one fails (PRT-016, INV-E6)', () => {
  const signature = signLink(link, SECRET);

  it('verifies the link it signed', () => {
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(signatureValid(link, signature, SECRET)).toBe(true);
  });

  it.each([
    ['another partner', { ...link, partnerId: OTHER_PARTNER }],
    ['another listing', { ...link, target: '3f1e0d9c-8b7a-4695-a483-72615f4e3d2c' }],
    ['another kind of target', { ...link, targetKind: ReferralTargetKind.Storefront }],
    ['another campaign', { ...link, campaign: 'spring-2028' }],
    ['the campaign removed', { ...link, campaign: null }],
  ])('refuses the signature on %s', (_name, altered) => {
    expect(signatureValid(altered, signature, SECRET)).toBe(false);
  });

  it('refuses a signature made with another secret', () => {
    expect(signatureValid(link, signLink(link, `${SECRET}-other`), SECRET)).toBe(false);
  });

  it.each([
    ['upper case', signature.toUpperCase()],
    ['truncated', signature.slice(0, 63)],
    ['padded', `${signature}0`],
    ['empty', ''],
    ['not hex', 'z'.repeat(64)],
  ])('refuses the signature %s', (_name, spelled) => {
    expect(signatureValid(link, spelled, SECRET)).toBe(false);
  });

  it('gives no two different links the same canonical string', () => {
    const shifted: ReferralLinkParts = {
      partnerId: PARTNER,
      targetKind: ReferralTargetKind.Search,
      target: 'intent=sale',
      campaign: null,
    };
    expect(canonicalLink(link)).not.toBe(canonicalLink(shifted));
    expect(canonicalLink({ ...link, campaign: null })).not.toBe(canonicalLink(link));
  });

  it('carries the partner, the target, the campaign and the signature in the query', () => {
    const query = new URLSearchParams(linkQuery(link, signature));
    expect(Object.fromEntries(query)).toEqual({
      ref: PARTNER,
      rt: 'listing',
      rtk: LISTING,
      cmp: 'spring-2027',
      sig: signature,
    });
    expect(new URLSearchParams(linkQuery({ ...link, campaign: null }, signature)).has('cmp')).toBe(
      false,
    );
  });

  it('accepts a UUID for a listing or a storefront, and an encoded query string for a search', () => {
    expect(targetValid(ReferralTargetKind.Listing, LISTING)).toBe(true);
    expect(targetValid(ReferralTargetKind.Storefront, LISTING)).toBe(true);
    expect(targetValid(ReferralTargetKind.Listing, 'not-a-uuid')).toBe(false);
    expect(targetValid(ReferralTargetKind.Search, 'intent=sale&city=Accra')).toBe(true);
    expect(targetValid(ReferralTargetKind.Search, 'intent=sale\nx')).toBe(false);
    expect(targetValid(ReferralTargetKind.Search, 'intent=sale city')).toBe(false);
    expect(targetValid(ReferralTargetKind.Search, '')).toBe(false);
  });
});

describe('attribution tokens', () => {
  it('are random, well formed, and stored only as their hash', () => {
    const one = mintAttributionToken();
    const two = mintAttributionToken();
    expect(one.token).not.toBe(two.token);
    expect(tokenWellFormed(one.token)).toBe(true);
    expect(one.hash).toBe(hashToken(one.token));
    expect(one.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenWellFormed('rat_short')).toBe(false);
    expect(tokenWellFormed(`${one.token}x`)).toBe(false);
  });
});

describe('exclusions (PRT-022)', () => {
  it.each([
    ['no user agent', undefined],
    ['an empty one', '   '],
    [
      'a search crawler',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    ],
    ['a link previewer', 'facebookexternalhit/1.1'],
    ['a headless browser', 'Mozilla/5.0 HeadlessChrome/120.0'],
    ['a scripted client', 'curl/8.4.0'],
    ['an API tool', 'PostmanRuntime/7.36.0'],
    ['a monitor', 'Pingdom.com_bot_version_1.4'],
  ])('treats %s as a bot', (_name, agent) => {
    expect(isKnownBot(agent)).toBe(true);
  });

  it('counts a browser', () => {
    expect(isKnownBot(BROWSER)).toBe(false);
  });

  it('decides bot, then internal, then self-referral', () => {
    const anonymous = { kind: 'anonymous' as const };
    const staff = { kind: 'user' as const, internal: true, organizationIds: ['org-1'] };
    const member = { kind: 'user' as const, internal: false, organizationIds: ['org-1'] };
    const visitor = { kind: 'user' as const, internal: false, organizationIds: ['org-2'] };
    expect(
      arrivalExclusion({ userAgent: 'curl/8', caller: staff, targetOrganizationId: 'org-1' }),
    ).toBe(ReferralExclusion.Bot);
    expect(
      arrivalExclusion({ userAgent: BROWSER, caller: staff, targetOrganizationId: 'org-1' }),
    ).toBe(ReferralExclusion.Internal);
    expect(
      arrivalExclusion({ userAgent: BROWSER, caller: member, targetOrganizationId: 'org-1' }),
    ).toBe(ReferralExclusion.SelfReferral);
    expect(
      arrivalExclusion({ userAgent: BROWSER, caller: visitor, targetOrganizationId: 'org-1' }),
    ).toBeNull();
    expect(
      arrivalExclusion({ userAgent: BROWSER, caller: member, targetOrganizationId: null }),
    ).toBeNull();
    expect(
      arrivalExclusion({ userAgent: BROWSER, caller: anonymous, targetOrganizationId: 'org-1' }),
    ).toBeNull();
  });
});

describe('last touch within the window (PRT-018, DEC-21)', () => {
  const day = 86_400_000;
  const t0 = Date.parse('2027-05-01T00:00:00.000Z');
  const arrival = (
    id: string,
    partnerId: string,
    arrivedDay: number,
    claimedDay = arrivedDay,
    windowDays = 30,
  ): ClaimedArrival => ({
    id,
    partnerId,
    arrivedAt: new Date(t0 + arrivedDay * day),
    claimedAt: new Date(t0 + claimedDay * day),
    expiresAt: new Date(t0 + (arrivedDay + windowDays) * day),
  });
  const at = (dayNumber: number): Date => new Date(t0 + dayNumber * day);

  it('credits the latest arrival before the conversion, not the first', () => {
    const arrivals = [arrival('a', PARTNER, 0), arrival('b', OTHER_PARTNER, 5)];
    expect(lastTouch(arrivals, at(10))?.id).toBe('b');
    expect(lastTouch([...arrivals].reverse(), at(10))?.id).toBe('b');
  });

  it('ignores an arrival after the conversion', () => {
    expect(lastTouch([arrival('a', PARTNER, 0), arrival('b', OTHER_PARTNER, 12)], at(10))?.id).toBe(
      'a',
    );
  });

  it('counts the last day of the window and not a moment after it', () => {
    expect(lastTouch([arrival('a', PARTNER, 0)], at(30))?.id).toBe('a');
    expect(lastTouch([arrival('a', PARTNER, 0)], new Date(at(30).getTime() + 1))).toBeNull();
  });

  it('never falls back to an earlier partner when the latest touch has expired', () => {
    // b arrived later with a shorter window, now closed; a's is still open.
    const arrivals = [arrival('a', PARTNER, 0, 0, 30), arrival('b', OTHER_PARTNER, 5, 5, 1)];
    expect(lastTouch(arrivals, at(10))?.id).toBe('a');
  });

  it('ignores an arrival claimed only after the conversion', () => {
    expect(lastTouch([arrival('a', PARTNER, 0, 11)], at(10))).toBeNull();
  });

  it('breaks a tie on the instant by the greater id, whatever the order read', () => {
    const tied = [arrival('a', PARTNER, 3), arrival('b', OTHER_PARTNER, 3)];
    expect(lastTouch(tied, at(4))?.id).toBe('b');
    expect(lastTouch([...tied].reverse(), at(4))?.id).toBe('b');
  });

  it('credits nobody with no arrival', () => {
    expect(lastTouch([], at(4))).toBeNull();
  });
});

describe('what a conversion is credited for (PRT-019, PRT-022)', () => {
  const convertedAt = new Date('2027-05-10T12:00:00.000Z');
  const partner = {
    state: PartnerState.Active,
    contractReference: 'PA-2027-01',
    contractStartsAt: new Date('2027-01-01T00:00:00.000Z'),
    contractEndsAt: new Date('2028-01-01T00:00:00.000Z'),
  };
  const base = {
    kind: ReferralConversionKind.Enquiry,
    convertedAt,
    converterInternal: false,
    converterInOrganization: false,
    partner,
    countedKind: ReferralConversionKind.Enquiry,
  };

  it('credits the partner whose terms count the kind', () => {
    expect(conversionRefusal(base)).toBeNull();
  });

  it.each([
    ['internal', { converterInternal: true }],
    ['self_referral', { converterInOrganization: true }],
    ['partner_inactive', { partner: { ...partner, state: PartnerState.Suspended } }],
    ['partner_inactive', { partner: { ...partner, contractEndsAt: convertedAt } }],
    ['partner_inactive', { partner: { ...partner, contractStartsAt: null } }],
    ['partner_inactive', { partner: { ...partner, contractReference: null } }],
    ['no_terms', { countedKind: null }],
    ['kind_not_counted', { countedKind: ReferralConversionKind.Booking }],
  ])('credits nobody: %s', (reason, change) => {
    expect(conversionRefusal({ ...base, ...change })).toBe(reason);
  });

  it('reads the terms in force at the instant, never later ones', () => {
    const terms = [
      { version: 1, approvedAt: new Date('2027-01-01T00:00:00.000Z') },
      { version: 2, approvedAt: new Date('2027-06-01T00:00:00.000Z') },
    ];
    expect(termsInForce(terms, convertedAt)?.version).toBe(1);
    expect(termsInForce(terms, new Date('2027-07-01T00:00:00.000Z'))?.version).toBe(2);
    expect(termsInForce(terms, new Date('2026-12-01T00:00:00.000Z'))).toBeNull();
  });
});
