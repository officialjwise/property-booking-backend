import {
  fileAt,
  filesUnder,
  openApi,
  postmanCollection,
  sourceStrings,
  type Text,
} from '../support/published-text';

/**
 * ADS-019 [GATE-DPIA]: no third-party ad network, tracker or pixel. Nothing
 * is built behind `FEATURE_THIRD_PARTY_AD_TRACKING`, which is off by default
 * and refused in production until a privacy assessment is signed off
 * (`env.schema.spec.ts`), the pattern `FEATURE_LIVE_TRACKING` set.
 * Inspections, recorded: every package installed and every string the API,
 * its contracts and its documents carry.
 */

/**
 * Ad networks, analytics trackers and attribution SDKs, by package name.
 * Checked against every package in the lockfile, transitive ones included.
 */
const AD_TECH_PACKAGE =
  /^(?:@segment\/.+|analytics-node|@amplitude\/.+|amplitude-js|mixpanel(?:-browser)?|posthog-(?:js|node)|@google-analytics\/.+|universal-analytics|react-ga4?|ga-4-react|@googleads\/.+|google-ads-api|facebook-nodejs-business-sdk|react-facebook-pixel|tiktok-business-api-sdk|@hotjar\/.+|@fullstory\/.+|react-native-appsflyer|appsflyer-.+|branch-sdk|react-native-branch|react-native-adjust|@adjustcom\/.+|@snowplow\/.+|@heap\/.+|keen-tracking|@datadog\/browser-rum|prebid\.js|@criteo\/.+|@taboola\/.+|@outbrain\/.+)$/i;

/** Their hosts and their loaders: what a page, an email or a call to one would name. */
const TRACKER =
  /doubleclick\.net|googlesyndication\.com|googleadservices\.com|google-analytics\.com|googletagmanager\.com|googletagservices\.com|connect\.facebook\.net|facebook\.com\/tr\b|analytics\.tiktok\.com|ads\.tiktok\.com|ads\.linkedin\.com|snap\.licdn\.com|bat\.bing\.com|static\.ads-twitter\.com|analytics\.twitter\.com|amazon-adsystem\.com|criteo\.(?:com|net)\b|taboola\.com|outbrain\.com|adnxs\.com|rubiconproject\.com|pubmatic\.com|openx\.net|adsrvr\.org|hotjar\.(?:com|io)|segment\.(?:com|io)\b|mixpanel\.com|amplitude\.com|fullstory\.com|clarity\.ms|quantserve\.com|scorecardresearch\.com|appsflyer\.com|adjust\.com|app\.link\b|branch\.io|\bfbq\(|\bgtag\(|\b_gaq\b|\bdataLayer\.push\(/i;

/** Every package the lockfile installs, by name. */
function lockedPackages(): string[] {
  const lock = fileAt('pnpm-lock.yaml').text;
  const names = new Set<string>();
  for (const match of lock.matchAll(
    /^ {2}'?(@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)@[0-9]/gm,
  )) {
    names.add(match[1]!);
  }
  return [...names];
}

function declaredPackages(): string[] {
  return ['package.json', 'apps/api/package.json', 'packages/contracts/package.json'].flatMap(
    (path) => {
      const manifest = JSON.parse(fileAt(path).text) as Record<
        string,
        Record<string, string> | undefined
      >;
      return [
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies',
      ].flatMap((field) => Object.keys(manifest[field] ?? {}));
    },
  );
}

describe('ADS-019: no third-party ad network, tracker or pixel', () => {
  it.each([
    '@segment/analytics-node',
    'mixpanel',
    '@amplitude/analytics-node',
    'posthog-node',
    'universal-analytics',
    'facebook-nodejs-business-sdk',
    'react-facebook-pixel',
    'google-ads-api',
    '@googleads/google-ads',
    'react-native-appsflyer',
    'prebid.js',
  ])('recognises the package %s', (name) => {
    expect(AD_TECH_PACKAGE.test(name)).toBe(true);
  });

  it.each([
    'https://www.googletagmanager.com/gtag/js?id=G-XXXX',
    'https://connect.facebook.net/en_US/fbevents.js',
    'https://www.facebook.com/tr?id=1&ev=PageView',
    '<img src="https://ad.doubleclick.net/ddm/activity">',
    'https://analytics.tiktok.com/i18n/pixel/events.js',
    'https://px.ads.linkedin.com/collect',
    "fbq('track', 'Lead')",
    "gtag('event', 'conversion')",
    'https://api.segment.io/v1/track',
  ])('recognises %s', (text) => {
    expect(TRACKER.test(text)).toBe(true);
  });

  it.each([
    'Promoted listings are counted on this platform alone',
    'A segment of the page',
    'The campaign was adjusted',
  ])('does not mistake "%s" for one', (text) => {
    expect(TRACKER.test(text)).toBe(false);
  });

  it('installs none, directly or as a dependency of a dependency', () => {
    const declared = declaredPackages();
    const locked = lockedPackages();
    expect(declared.length).toBeGreaterThan(10);
    expect(locked.length).toBeGreaterThan(declared.length);
    expect([...declared, ...locked].filter((name) => AD_TECH_PACKAGE.test(name))).toEqual([]);
  });

  it('names none in anything it serves or publishes: the API’s strings, its document, Postman, the contracts', () => {
    const surfaces: Text[] = [
      ...sourceStrings(),
      openApi(),
      postmanCollection(),
      ...filesUnder('packages/contracts/src', '.ts'),
      fileAt('.env.example'),
    ];
    expect(
      surfaces
        .filter(({ text }) => TRACKER.test(text))
        .map(({ where, text }) => `${where}: ${TRACKER.exec(text)?.[0] ?? ''}`),
    ).toEqual([]);
  });

  it('has nothing behind the flag: no code outside the configuration reads it', () => {
    // Off by default and refused in production: `env.schema.spec.ts`.
    const readers = filesUnder('apps/api/src', '.ts')
      .filter(
        ({ where, text }) =>
          !where.startsWith('apps/api/src/config/') &&
          /thirdPartyAdTracking|FEATURE_THIRD_PARTY_AD_TRACKING/.test(text),
      )
      .map(({ where }) => where);
    expect(readers).toEqual([]);
  });
});
