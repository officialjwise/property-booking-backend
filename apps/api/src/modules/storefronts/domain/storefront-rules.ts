import { StorefrontClaimRule } from '@officialjwise/property-booking-contracts';

/**
 * ADS-005: a slug is 3 to 60 characters of `a-z`, `0-9` and single hyphens,
 * neither starting nor ending with one. The database holds the same rule
 * (`storefront_slugs_format`); this one is here to answer a caller clearly.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 60;

/**
 * Slugs that could pass for one of the platform's own pages. Refused only
 * as the whole slug: `homes-help` is a name, `help` is a page.
 */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'about',
  'account',
  'accounts',
  'admin',
  'administrator',
  'api',
  'app',
  'contact',
  'help',
  'legal',
  'login',
  'partner',
  'partners',
  'platform',
  'privacy',
  'register',
  'search',
  'security',
  'settings',
  'signin',
  'signup',
  'staff',
  'storefront',
  'support',
  'terms',
]);

/**
 * Words that imply the platform vouches for the organization (ADS-003).
 * Refused anywhere in the slug: `official-homes` reads as an endorsement
 * wherever the word falls.
 */
const ENDORSING_SLUG_WORDS: ReadonlySet<string> = new Set([
  'accredited',
  'approved',
  'certified',
  'endorsed',
  'moderator',
  'official',
  'recommended',
  'trusted',
  'verified',
  'vetted',
]);

export type SlugProblem = 'format' | 'reserved';

/** Why a slug cannot be claimed, or null when it can be, as far as its text goes. */
export function slugProblem(slug: string): SlugProblem | null {
  if (slug.length < SLUG_MIN_LENGTH || slug.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(slug)) {
    return 'format';
  }
  if (RESERVED_SLUGS.has(slug) || slug.split('-').some((word) => ENDORSING_SLUG_WORDS.has(word))) {
    return 'reserved';
  }
  return null;
}

/**
 * ADS-003: wording that implies the platform endorses, recommends or vouches
 * for the organization, or that claims an affiliation. The platform cannot
 * check an affiliation an organization writes about itself, so none is
 * accepted in its text: the only affiliations a storefront shows are the
 * platform's own trust signals, computed from verifications in force, and
 * licences where the market requires them. Moderators refuse what this list
 * misses.
 */
export const ENDORSEMENT_PHRASES: readonly string[] = [
  'accredited by',
  'affiliate of',
  'affiliated with',
  'approved by',
  'backed by',
  'certified by',
  'endorsed by',
  'in partnership with',
  'member of',
  'official agency',
  'official agent',
  'official partner',
  'platform partner',
  'platform verified',
  'preferred partner',
  'recommended by',
  'sponsored by',
  'trusted partner',
  'verified agency',
  'verified agent',
  'verified by',
  'vetted by',
];

/** A phrase found in submitted text, and the rule it breaks. */
export interface ClaimFinding {
  readonly field: 'tagline' | 'about';
  readonly rule: StorefrontClaimRule;
  readonly phrase: string;
}

/**
 * Lower case, curly quotes made straight, and hyphens and runs of space
 * made one space, so `Risk-Free` and `risk  free` read alike.
 */
function normalised(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐-―-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether `phrase` occurs in `text` as whole words: `roi` is found in
 * "a 12% ROI", not in "Troika". The phrase is matched as literal text, so a
 * phrase supplied in a content standard can never act as a pattern.
 */
export function containsPhrase(text: string, phrase: string): boolean {
  const target = normalised(phrase);
  if (target.length === 0) {
    return false;
  }
  return new RegExp(`(?<![a-z0-9])${escaped(target)}(?![a-z0-9])`).test(normalised(text));
}

/**
 * Screens a storefront's text before a moderator sees it (ADS-003, ADS-006).
 * Every finding is returned, never only the first. `screenedPhrases` comes
 * from the content standard in force, which is counsel's to write; the
 * endorsement phrases are the platform's own rule.
 */
export function screenContent(
  content: { readonly tagline: string | null; readonly about: string | null },
  screenedPhrases: readonly string[],
): ClaimFinding[] {
  const findings: ClaimFinding[] = [];
  for (const field of ['tagline', 'about'] as const) {
    const text = content[field];
    if (text === null) {
      continue;
    }
    for (const phrase of ENDORSEMENT_PHRASES) {
      if (containsPhrase(text, phrase)) {
        findings.push({ field, rule: StorefrontClaimRule.Endorsement, phrase });
      }
    }
    for (const phrase of screenedPhrases) {
      if (containsPhrase(text, phrase)) {
        findings.push({ field, rule: StorefrontClaimRule.UnsubstantiatedClaim, phrase });
      }
    }
  }
  return findings;
}
