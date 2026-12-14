import { StorefrontClaimRule } from '@officialjwise/property-booking-contracts';
import { containsPhrase, screenContent, slugProblem } from './storefront-rules';

describe('storefront slugs (ADS-005)', () => {
  it.each(['accra-homes', 'abc', 'mensah-family-2', 'a'.repeat(60), 'homes-help'])(
    'accepts %s',
    (slug) => {
      expect(slugProblem(slug)).toBeNull();
    },
  );

  it.each([
    'ab',
    'a'.repeat(61),
    'Accra-Homes',
    '-accra',
    'accra-',
    'accra--homes',
    'accra_homes',
    'accra homes',
    'accrá',
  ])('refuses %s as malformed', (slug) => {
    expect(slugProblem(slug)).toBe('format');
  });

  it.each(['admin', 'help', 'storefront', 'official-homes', 'accra-verified', 'trusted-agents'])(
    'refuses %s as reserved: a platform page, or an endorsement (ADS-003)',
    (slug) => {
      expect(slugProblem(slug)).toBe('reserved');
    },
  );
});

describe('the storefront claim screen (ADS-003, ADS-006)', () => {
  const STANDARD = ['guaranteed return', 'risk-free', 'roi', 'clean title'];

  it('matches whole words, whatever the case, hyphens or spacing', () => {
    expect(containsPhrase('A 12% ROI, every year', 'roi')).toBe(true);
    expect(containsPhrase('Troika Homes', 'roi')).toBe(false);
    expect(containsPhrase('Completely RISK FREE', 'risk-free')).toBe(true);
    expect(containsPhrase('risk–free', 'risk free')).toBe(true);
    expect(containsPhrase('Guaranteed   returns', 'guaranteed return')).toBe(false);
  });

  it('treats a phrase as text, never as a pattern', () => {
    expect(containsPhrase('a.b', 'a.b')).toBe(true);
    expect(containsPhrase('axb', 'a.b')).toBe(false);
    expect(containsPhrase('anything', '.*')).toBe(false);
  });

  it('passes an honest description', () => {
    expect(
      screenContent(
        {
          tagline: 'Homes to let and to buy in Greater Accra',
          about: 'A family agency since 2004, letting and selling homes near the airport.',
        },
        STANDARD,
      ),
    ).toEqual([]);
  });

  it('finds every endorsement and every claim, in each field', () => {
    expect(
      screenContent(
        {
          tagline: 'Verified by the platform. Risk-free.',
          about: 'Official partner. Guaranteed return and a clean title on every home.',
        },
        STANDARD,
      ),
    ).toEqual([
      { field: 'tagline', rule: StorefrontClaimRule.Endorsement, phrase: 'verified by' },
      { field: 'tagline', rule: StorefrontClaimRule.UnsubstantiatedClaim, phrase: 'risk-free' },
      { field: 'about', rule: StorefrontClaimRule.Endorsement, phrase: 'official partner' },
      {
        field: 'about',
        rule: StorefrontClaimRule.UnsubstantiatedClaim,
        phrase: 'guaranteed return',
      },
      { field: 'about', rule: StorefrontClaimRule.UnsubstantiatedClaim, phrase: 'clean title' },
    ]);
  });

  it('screens with whatever phrases the standard in force names, and only those', () => {
    const content = { tagline: 'Below market value', about: null };
    expect(screenContent(content, STANDARD)).toEqual([]);
    expect(screenContent(content, ['below market value'])).toEqual([
      {
        field: 'tagline',
        rule: StorefrontClaimRule.UnsubstantiatedClaim,
        phrase: 'below market value',
      },
    ]);
  });
});
