import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ReferralExclusion,
  ReferralTargetKind,
  type ReferralConversionKind,
} from '@officialjwise/property-booking-contracts';
import { partnerStandingRefusal, type PartnerFacts } from './partner-rules';

/** A campaign name: lower-case letters, digits, `-` and `_`, at most 40. */
export const CAMPAIGN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** A search target: an already URL-encoded query string, without `?`, newlines or spaces. */
export const SEARCH_TARGET = /^[A-Za-z0-9_.~%&=+-]{1,500}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What a referral link says, and what its signature covers (PRT-016). */
export interface ReferralLinkParts {
  readonly partnerId: string;
  readonly targetKind: ReferralTargetKind;
  readonly target: string;
  readonly campaign: string | null;
}

/** Whether `target` is well formed for its kind: a UUID, or a search's query string. */
export function targetValid(kind: ReferralTargetKind, target: string): boolean {
  return kind === ReferralTargetKind.Search ? SEARCH_TARGET.test(target) : UUID.test(target);
}

/**
 * The string a link's signature covers: a version and the four values, one
 * a line. None of them may hold a newline (UUIDs, a URL-encoded query and
 * the campaign pattern cannot), so no two different links share one.
 */
export function canonicalLink(parts: ReferralLinkParts): string {
  return [
    'pmtp-referral-v1',
    parts.partnerId,
    parts.targetKind,
    parts.target,
    parts.campaign ?? '',
  ].join('\n');
}

/** HMAC-SHA256 of the canonical link with `REFERRAL_SIGNING_SECRET`, lower-case hex. */
export function signLink(parts: ReferralLinkParts, secret: string): string {
  return createHmac('sha256', secret).update(canonicalLink(parts), 'utf8').digest('hex');
}

/**
 * Whether `signature` is the link's, compared in constant time. Anything
 * altered, the partner, the target, its kind or the campaign, fails, and so
 * does a signature in any other spelling: upper case, padded or truncated.
 */
export function signatureValid(
  parts: ReferralLinkParts,
  signature: string,
  secret: string,
): boolean {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = Buffer.from(signLink(parts, secret), 'hex');
  const given = Buffer.from(signature, 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The parameters a link carries, for the frontend to append to the target's URL. */
export function linkQuery(parts: ReferralLinkParts, signature: string): string {
  const query = new URLSearchParams({
    ref: parts.partnerId,
    rt: parts.targetKind,
    rtk: parts.target,
  });
  if (parts.campaign !== null) query.set('cmp', parts.campaign);
  query.set('sig', signature);
  return query.toString();
}

/** An attribution token: shown once, kept by the visitor, stored as its SHA-256. */
export function mintAttributionToken(): { readonly token: string; readonly hash: string } {
  const token = `rat_${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** The token's form; anything else is refused before it is looked up. */
export function tokenWellFormed(token: string): boolean {
  return /^rat_[A-Za-z0-9_-]{43}$/.test(token);
}

/**
 * Known bot traffic (PRT-022): a missing user agent, or one naming a
 * crawler, a link previewer, a monitor, a headless browser or a scripted
 * HTTP client. The list is published in the evidence file; a visitor it
 * misjudges is not credited, which is the safe side.
 */
export const BOT_USER_AGENTS: readonly RegExp[] = [
  /bot\b/i,
  /bot\//i,
  /crawl/i,
  /spider/i,
  /slurp/i,
  /preview/i,
  /facebookexternalhit/i,
  /embedly/i,
  /headless/i,
  /phantomjs/i,
  /lighthouse/i,
  /pingdom/i,
  /uptime/i,
  /monitor/i,
  /curl\//i,
  /wget\//i,
  /httpie/i,
  /python-requests/i,
  /python-urllib/i,
  /aiohttp/i,
  /go-http-client/i,
  /okhttp/i,
  /java\//i,
  /apache-httpclient/i,
  /node-fetch/i,
  /undici/i,
  /axios\//i,
  /postmanruntime/i,
  /insomnia/i,
];

export function isKnownBot(userAgent: string | undefined): boolean {
  const agent = (userAgent ?? '').trim();
  return agent.length === 0 || BOT_USER_AGENTS.some((pattern) => pattern.test(agent));
}

/** Who arrived, as far as the arrival can tell. */
export type ArrivingCaller =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'user';
      /** The account holds a platform role, or a support agent is acting as the person. */
      readonly internal: boolean;
      readonly organizationIds: readonly string[];
    };

/**
 * Why an arrival is not counted, or null when it is (PRT-022). Checked in
 * this order: a bot, internal traffic, then self-referral, which is the
 * caller belonging to the organization that owns the link's listing or
 * storefront.
 */
export function arrivalExclusion(facts: {
  readonly userAgent: string | undefined;
  readonly caller: ArrivingCaller;
  readonly targetOrganizationId: string | null;
}): ReferralExclusion | null {
  if (isKnownBot(facts.userAgent)) return ReferralExclusion.Bot;
  if (facts.caller.kind === 'user') {
    if (facts.caller.internal) return ReferralExclusion.Internal;
    if (
      facts.targetOrganizationId !== null &&
      facts.caller.organizationIds.includes(facts.targetOrganizationId)
    ) {
      return ReferralExclusion.SelfReferral;
    }
  }
  return null;
}

/** A counted arrival a person has claimed, as last touch reads it. */
export interface ClaimedArrival {
  readonly id: string;
  readonly partnerId: string;
  readonly arrivedAt: Date;
  readonly claimedAt: Date;
  readonly expiresAt: Date;
}

/**
 * Last touch (PRT-018, DEC-21): of the person's counted arrivals, the
 * latest that arrived before the conversion, was claimed by then, and whose
 * window had not closed. Ties on the instant go to the greater id, so the
 * answer never depends on the order rows are read in. Null: nobody.
 *
 * Only the last touch is ever considered. If its partner's terms do not
 * count the conversion, nobody is credited: an earlier partner never
 * inherits it.
 */
export function lastTouch(
  arrivals: readonly ClaimedArrival[],
  convertedAt: Date,
): ClaimedArrival | null {
  const at = convertedAt.getTime();
  let best: ClaimedArrival | null = null;
  for (const arrival of arrivals) {
    const eligible =
      arrival.arrivedAt.getTime() < at &&
      arrival.claimedAt.getTime() <= at &&
      at <= arrival.expiresAt.getTime();
    if (!eligible) continue;
    if (
      best === null ||
      arrival.arrivedAt.getTime() > best.arrivedAt.getTime() ||
      (arrival.arrivedAt.getTime() === best.arrivedAt.getTime() && arrival.id > best.id)
    ) {
      best = arrival;
    }
  }
  return best;
}

/** The terms in force: the highest version approved at or before the instant. */
export function termsInForce<T extends { readonly version: number; readonly approvedAt: Date }>(
  terms: readonly T[],
  at: Date,
): T | null {
  let best: T | null = null;
  for (const version of terms) {
    if (version.approvedAt.getTime() > at.getTime()) continue;
    if (best === null || version.version > best.version) best = version;
  }
  return best;
}

/**
 * Why a conversion is credited to nobody, or null when the last touch's
 * partner is credited. The converting person must not belong to the
 * organization whose listing converted, nor hold a platform role
 * (PRT-022); the partner must stand as the feed asks, active with its
 * contract in force, at the conversion; its terms in force then must count
 * this kind (PRT-019).
 */
export function conversionRefusal(facts: {
  readonly kind: ReferralConversionKind;
  readonly convertedAt: Date;
  readonly converterInternal: boolean;
  readonly converterInOrganization: boolean;
  readonly partner: PartnerFacts;
  readonly countedKind: ReferralConversionKind | null;
}): 'internal' | 'self_referral' | 'partner_inactive' | 'no_terms' | 'kind_not_counted' | null {
  if (facts.converterInternal) return 'internal';
  if (facts.converterInOrganization) return 'self_referral';
  if (partnerStandingRefusal(facts.partner, facts.convertedAt) !== null) return 'partner_inactive';
  if (facts.countedKind === null) return 'no_terms';
  if (facts.countedKind !== facts.kind) return 'kind_not_counted';
  return null;
}
