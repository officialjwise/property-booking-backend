import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  AD_HOMEPAGE_FEATURE_MAX,
  AD_LOCALITY_FEATURE_MAX,
  AdCampaignState,
  AdDeliveryStop,
  AdPlacement,
} from '@officialjwise/property-booking-contracts';

/* ------------------------------------------------------------ placements */

/** ADS-009: the slots there are, and the most each surface shows. */
export interface PlacementDefinition {
  readonly placement: AdPlacement;
  readonly surface: string;
  readonly maximumPerResponse: number | null;
  readonly sharesSearchCap: boolean;
  readonly description: string;
}

export const PLACEMENTS: readonly PlacementDefinition[] = [
  {
    placement: AdPlacement.SearchResult,
    surface: 'GET /api/v1/published-listings',
    maximumPerResponse: null,
    sharesSearchCap: true,
    description:
      'Opens the first page of a search the listing matches, labelled promoted. Shares the configured ' +
      'share of the page with platform promotions; never moves an organic result.',
  },
  {
    placement: AdPlacement.HomepageFeature,
    surface: 'GET /api/v1/promoted-listings?placement=homepage_feature',
    maximumPerResponse: AD_HOMEPAGE_FEATURE_MAX,
    sharesSearchCap: false,
    description:
      'The homepage feature, labelled promoted, for campaigns that target no locality: the homepage names none.',
  },
  {
    placement: AdPlacement.LocalityFeature,
    surface: 'GET /api/v1/promoted-listings?placement=locality_feature&locality={name}',
    maximumPerResponse: AD_LOCALITY_FEATURE_MAX,
    sharesSearchCap: false,
    description:
      'A locality page’s feature, labelled promoted, for campaigns targeting that locality.',
  },
];

/* ------------------------------------------------------------- targeting */

/**
 * ADS-018. The only targeting there is: the places a campaign is shown in.
 * Every other field is refused. These are named, so the refusal says what
 * was asked for and why, and the list is the record of what is covered.
 */
export const TARGETING_FIELDS = ['localities'] as const;

export type ProhibitedCategory =
  'protected_attribute' | 'inferred_sensitive_characteristic' | 'individual_location';

/**
 * Field names refused as targeting, by category, compared after lowering
 * case and dropping everything but letters and digits, so `date_of_birth`,
 * `dateOfBirth` and `DATE-OF-BIRTH` are one name.
 */
export const PROHIBITED_TARGETING: Readonly<Record<ProhibitedCategory, readonly string[]>> = {
  protected_attribute: [
    'age',
    'agerange',
    'agegroup',
    'birthdate',
    'dateofbirth',
    'dob',
    'yearofbirth',
    'gender',
    'sex',
    'genderidentity',
    'sexualorientation',
    'race',
    'ethnicity',
    'ethnicorigin',
    'colour',
    'color',
    'skincolour',
    'nationality',
    'nationalorigin',
    'citizenship',
    'immigrationstatus',
    'religion',
    'belief',
    'faith',
    'caste',
    'tribe',
    'disability',
    'disabled',
    'health',
    'healthcondition',
    'medicalcondition',
    'pregnancy',
    'pregnant',
    'maritalstatus',
    'familystatus',
    'children',
    'haschildren',
    'householdcomposition',
    'politicalopinion',
    'politics',
    'tradeunion',
    'unionmembership',
    'genetic',
    'biometric',
    'criminalrecord',
    'veteranstatus',
    'sourceofincome',
    'socialorigin',
    'language',
  ],
  inferred_sensitive_characteristic: [
    'income',
    'incomeband',
    'wealth',
    'networth',
    'creditscore',
    'creditworthiness',
    'financialstatus',
    'debt',
    'benefits',
    'welfare',
    'interests',
    'affinity',
    'segment',
    'audience',
    'lookalike',
    'behaviour',
    'behavior',
    'browsinghistory',
    'searchhistory',
    'persona',
    'lifestage',
  ],
  individual_location: [
    'latitude',
    'longitude',
    'lat',
    'lng',
    'lon',
    'coordinates',
    'coordinate',
    'point',
    'geo',
    'geolocation',
    'location',
    'userlocation',
    'devicelocation',
    'currentlocation',
    'gps',
    'near',
    'nearme',
    'radius',
    'radiusmetres',
    'radiusmeters',
    'radiuskm',
    'geofence',
    'ip',
    'ipaddress',
    'address',
    'homeaddress',
    'workaddress',
    'postcode',
    'postalcode',
    'zip',
    'zipcode',
    'digitaladdress',
  ],
};

/** Prefixes that mark a field as an inference about a person, whatever follows. */
const INFERENCE_PREFIXES = ['inferred', 'predicted', 'likely', 'estimated', 'modelled', 'modeled'];

const normalise = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Why a field may never target a campaign, or null when it is not one of the named kinds. */
export function prohibitedCategory(field: string): ProhibitedCategory | null {
  const name = normalise(field);
  if (INFERENCE_PREFIXES.some((prefix) => name.startsWith(prefix) && name.length > prefix.length)) {
    return 'inferred_sensitive_characteristic';
  }
  for (const [category, names] of Object.entries(PROHIBITED_TARGETING) as Array<
    [ProhibitedCategory, readonly string[]]
  >) {
    if (names.includes(name)) {
      return category;
    }
  }
  return null;
}

export const MAX_TARGET_LOCALITIES = 20;

/** A locality is a place's name: letters, spaces and . ' - only. No digit, so no point, code or house number. */
const LOCALITY = /^[\p{L}][\p{L}\p{M} .'’-]{1,79}$/u;

export interface TargetingProblem {
  readonly field: string;
  readonly rule: string;
  readonly message: string;
}

export interface TargetingVerdict {
  /** Fields refused because they name a person (ADS-018): `AD_TARGETING_PROHIBITED`. */
  readonly prohibited: readonly TargetingProblem[];
  /** Anything else wrong: `VALIDATION_FAILED`. */
  readonly invalid: readonly TargetingProblem[];
  /** Distinct localities, as given, when nothing is wrong. */
  readonly localities: readonly string[];
}

/**
 * ADS-018. Reads a targeting object exactly as the client sent it. A field
 * naming a protected attribute, an inferred characteristic or a person's
 * location is prohibited; any other field but `localities` is unknown; a
 * locality that is not a place's name, such as a coordinate, a postcode or
 * an address, is a person's location and prohibited too.
 */
export function judgeTargeting(raw: unknown): TargetingVerdict {
  const prohibited: TargetingProblem[] = [];
  const invalid: TargetingProblem[] = [];
  if (raw === undefined || raw === null) {
    return { prohibited, invalid, localities: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    invalid.push({ field: 'targeting', rule: 'object', message: 'targeting must be an object' });
    return { prohibited, invalid, localities: [] };
  }
  const record = raw as Record<string, unknown>;
  for (const field of Object.keys(record)) {
    const category = prohibitedCategory(field);
    if (category !== null) {
      prohibited.push({
        field: `targeting.${field}`,
        rule: category,
        message: `targeting.${field} is a ${category.replace(/_/g, ' ')}, which advertising never targets`,
      });
    } else if (!(TARGETING_FIELDS as readonly string[]).includes(field)) {
      invalid.push({
        field: `targeting.${field}`,
        rule: 'whitelistValidation',
        message: `property targeting.${field} should not exist: targeting names localities only`,
      });
    }
  }
  const localities: string[] = [];
  const given = record.localities;
  if (given !== undefined) {
    if (!Array.isArray(given) || given.length > MAX_TARGET_LOCALITIES) {
      invalid.push({
        field: 'targeting.localities',
        rule: 'array',
        message: `targeting.localities must be a list of at most ${MAX_TARGET_LOCALITIES} names`,
      });
    } else {
      const seen = new Set<string>();
      given.forEach((value, index) => {
        const field = `targeting.localities[${index}]`;
        if (typeof value !== 'string' || value.trim().length === 0) {
          invalid.push({ field, rule: 'string', message: `${field} must be a locality name` });
          return;
        }
        const name = value.trim();
        if (/\d/.test(name)) {
          prohibited.push({
            field,
            rule: 'individual_location',
            message: `${field} reads as a coordinate, a code or an address: target a locality by name`,
          });
          return;
        }
        if (!LOCALITY.test(name)) {
          invalid.push({ field, rule: 'locality', message: `${field} is not a locality name` });
          return;
        }
        const key = name.toLocaleLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          localities.push(name);
        }
      });
    }
  }
  return { prohibited, invalid, localities };
}

/** Whether a campaign's targeting admits a surface asking for `locality`. */
export function targetsLocality(targets: readonly string[], locality: string | null): boolean {
  if (targets.length === 0) {
    return true;
  }
  if (locality === null) {
    return false;
  }
  const asked = locality.trim().toLocaleLowerCase();
  return targets.some((target) => target.toLocaleLowerCase() === asked);
}

/* ------------------------------------------------------- measurement (ADS-015) */

/**
 * Known automated clients, matched on the User-Agent header. A request with
 * none, or one of these, is never served a campaign and never counts a
 * click. Documented in the phase 8 evidence file.
 */
export const BOT_USER_AGENT =
  /bot\b|bot\/|crawl|spider|slurp|archiver|facebookexternalhit|embedly|preview|headless|phantomjs|selenium|puppeteer|playwright|lighthouse|pingdom|uptime|monitor|^curl\/|^wget\/|python-requests|python-urllib|aiohttp|httpx|httpclient|okhttp|^java\/|go-http-client|libwww|scrapy|node-fetch|axios\/|node-superagent|undici/i;

export function isAutomatedClient(userAgent: string | null | undefined): boolean {
  return userAgent === null || userAgent === undefined || userAgent.trim().length === 0
    ? true
    : BOT_USER_AGENT.test(userAgent);
}

/** An impression counts once per viewer per campaign in each of these windows. */
export const IMPRESSION_WINDOW_MS = 30 * 60 * 1000;

export function dedupBucket(at: Date): number {
  return Math.floor(at.getTime() / IMPRESSION_WINDOW_MS);
}

export interface Viewer {
  readonly address: string | null;
  readonly userAgent: string | null;
}

/**
 * Who saw an impression, as far as counting it once needs: a keyed digest of
 * the address and user agent, rotated each UTC day, so it links nothing
 * across days, cannot be reversed without the key, and is never shown.
 */
export function viewerDigest(key: Buffer, viewer: Viewer, at: Date): string {
  const day = at.toISOString().slice(0, 10);
  return createHmac('sha256', key)
    .update(`${day}\n${viewer.address ?? ''}\n${viewer.userAgent ?? ''}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

/** Derives a purpose-bound key, so the digest and click keys never coincide with each other or the secret. */
export function derivedKey(secret: string, purpose: string): Buffer {
  return createHmac('sha256', secret).update(`pmtp:${purpose}`, 'utf8').digest();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A click token: the impression's id and a tag over it. It names no campaign, price or advertiser. */
export function signClickToken(key: Buffer, impressionId: string): string {
  const id = Buffer.from(impressionId.replace(/-/g, ''), 'hex');
  const tag = createHmac('sha256', key).update(id).digest().subarray(0, 16);
  return Buffer.concat([id, tag]).toString('base64url');
}

/** The impression a token names, or null for anything forged, altered or malformed. */
export function verifyClickToken(key: Buffer, token: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return null;
  }
  const bytes = Buffer.from(token, 'base64url');
  // One spelling only: the last character carries two bits decoding
  // ignores, so a twin with them set would otherwise verify too.
  if (bytes.length !== 32 || bytes.toString('base64url') !== token) {
    return null;
  }
  const id = bytes.subarray(0, 16);
  const expected = createHmac('sha256', key).update(id).digest().subarray(0, 16);
  if (!timingSafeEqual(expected, bytes.subarray(16))) {
    return null;
  }
  const hex = id.toString('hex');
  const impressionId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return UUID.test(impressionId) ? impressionId : null;
}

/* ------------------------------------------------------- delivery status */

export interface DeliveryFacts {
  readonly state: AdCampaignState;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly budgetMinor: bigint;
  readonly spentMinor: bigint;
  /** The price of one unit at the campaign's cheapest placement. */
  readonly unitPriceMinor: bigint;
}

/** ADS-014: whether what is left can pay for one more unit at this price. */
export function canPayForOneMore(
  facts: Pick<DeliveryFacts, 'budgetMinor' | 'spentMinor' | 'unitPriceMinor'>,
): boolean {
  return facts.budgetMinor - facts.spentMinor >= facts.unitPriceMinor;
}

/**
 * Every reason a campaign does not deliver at `at`, in a fixed order.
 * Empty: it delivers. ADS-013's is read by the caller from the publish
 * gate at the same instant, and whether the organization's subscription
 * includes any of the campaign's placements (ADS-021) from its
 * entitlements at that instant.
 */
export function deliveryStops(
  facts: DeliveryFacts,
  at: Date,
  listingPublic: boolean,
  placementEntitled: boolean,
): AdDeliveryStop[] {
  const stops: AdDeliveryStop[] = [];
  if (facts.state === AdCampaignState.Ended) {
    stops.push(AdDeliveryStop.Ended);
  } else if (facts.state === AdCampaignState.Paused) {
    stops.push(AdDeliveryStop.PausedByAdvertiser);
  }
  if (at < facts.startsAt) {
    stops.push(AdDeliveryStop.NotStarted);
  }
  if (at >= facts.endsAt) {
    stops.push(AdDeliveryStop.ScheduleOver);
  }
  if (!listingPublic) {
    stops.push(AdDeliveryStop.ListingNotEligible);
  }
  if (!placementEntitled) {
    stops.push(AdDeliveryStop.PlacementNotEntitled);
  }
  // Spent when it cannot pay at its cheapest placement: anywhere dearer,
  // the database refuses the delivery at the same test.
  if (!canPayForOneMore(facts)) {
    stops.push(AdDeliveryStop.BudgetSpent);
  }
  return stops;
}
