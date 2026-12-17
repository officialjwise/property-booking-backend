import { z } from 'zod';
import { parseCorsOrigin } from './cors-origins';

/**
 * The environment contract.
 *
 * The process refuses to start unless every key below validates. A service
 * that boots with a missing secret and fails three hours later under load is
 * worse than one that refuses to boot, so this is deliberately strict.
 */

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) =>
    typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()),
  );

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInt = z.coerce.number().int().positive();

/**
 * A per-market setting: `GH:after_enquiry,NG:on_request`. A market is an
 * ISO 3166-1 alpha-2 country code; a market not named takes the default.
 */
function marketMap<T extends string>(values: readonly [T, ...T[]]) {
  return z
    .string()
    .default('')
    .transform((value, ctx) => {
      const map: Record<string, T> = {};
      for (const entry of value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)) {
        const [market, setting] = entry.split(':').map((part) => part.trim());
        if (!market || !/^[A-Z]{2}$/.test(market) || !values.includes(setting as T)) {
          ctx.addIssue({
            code: 'custom',
            message: `"${entry}" must be MARKET:setting, MARKET a country code and setting one of ${values.join(', ')}`,
          });
          return z.NEVER;
        }
        map[market] = setting as T;
      }
      return map;
    });
}

const csv = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )
  .pipe(z.array(z.string()));

export const envSchema = z
  .object({
    /* ------------------------------------------------------- application */
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    APP_ROLE: z.enum(['api', 'worker', 'all']).default('api'),
    PORT: port.default(3000),
    API_PREFIX: z.string().default('api'),
    APP_URL: z.url().default('http://localhost:3000'),
    /** The frontend origin. Emailed links point here, never at the API. */
    WEB_APP_URL: z.url().default('http://localhost:5173'),
    /* Exact origins, or a pattern for preview deployments: cors-origins.ts. */
    CORS_ORIGINS: csv.default([]),
    GIT_COMMIT: z.string().default('unknown'),

    /* ----------------------------------------------------------- logging */
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    LOG_PRETTY: booleanish.default(false),

    /* ---------------------------------------------------------- database */
    DATABASE_URL: z.string().min(1),
    DATABASE_SSL: booleanish.default(false),
    DATABASE_LOGGING: booleanish.default(false),
    DATABASE_POOL_MAX: positiveInt.default(10),

    /* ------------------------------------------------------------- redis */
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

    /* -------------------------------------------------------------- auth */
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL: positiveInt.default(900),
    /** The absolute lifetime of a session. Refreshing never extends it. */
    JWT_REFRESH_TTL: positiveInt.default(2_592_000),
    /** A session not refreshed for this long is over, whatever its absolute lifetime. */
    SESSION_IDLE_TIMEOUT: positiveInt.default(1_209_600),
    /* Encrypts TOTP secrets at rest and keys the recovery code digests. Long
       lived: rotating it means re-encrypting every factor, unlike the JWT
       secrets, whose rotation only signs people out. */
    MFA_ENCRYPTION_KEY: z.string().min(32, 'MFA_ENCRYPTION_KEY must be at least 32 characters'),
    MFA_ISSUER: z.string().default('PropertyBooking'),

    /* -------------------------------------------------------- rate limit */
    THROTTLE_TTL: positiveInt.default(60),
    THROTTLE_LIMIT: positiveInt.default(120),
    AUTH_THROTTLE_LIMIT: positiveInt.default(10),
    /* Failed sign-ins tolerated from one source address within fifteen
       minutes before progressive delay starts, and before the address is
       refused outright. Generous on purpose: mobile carriers put many people
       behind one address. The per-identifier limits are fixed in code. */
    AUTH_ADDRESS_FREE_FAILURES: positiveInt.default(20),
    AUTH_ADDRESS_MAX_FAILURES: positiveInt.default(100),

    /* -------------------------------------------------------- legal notices */
    TERMS_OF_SERVICE_VERSION: z.string().min(1).default('2026-12-01'),
    PRIVACY_NOTICE_VERSION: z.string().min(1).default('2026-12-01'),
    MARKETING_NOTICE_VERSION: z.string().min(1).default('2026-12-01'),

    /* ----------------------------------------------------- domain settings */
    BOOKING_HOLD_TTL_SECONDS: positiveInt.default(900),
    QUOTE_TTL_SECONDS: positiveInt.default(1_800),
    /* How far ahead a stay may be booked, in days, on the property's clock (RATE-023). */
    BOOKING_HORIZON_DAYS: positiveInt.max(1_095).default(730),
    /* The most holds one guest may have at once, so nobody floods inventory (BOOK-014). */
    BOOKING_HOLD_LIMIT: positiveInt.max(20).default(3),
    /* How long the listing organization has to answer a free reservation before it
       expires and its nights go back, in hours (BOOK-045, ADR-0010). A week at most. */
    RESERVATION_RESPONSE_HOURS: positiveInt.max(168).default(24),
    /* The longest a tracking consent may last, whatever is asked for (TRK-020). */
    TRACKING_SESSION_MAX_MINUTES: positiveInt.max(480).default(180),
    /* Raw samples are deleted this long after their session ends: 24 at most (TRK-037). */
    TRACKING_RAW_RETENTION_HOURS: positiveInt.max(24).default(24),
    DEFAULT_CURRENCY: z.string().length(3).default('GHS'),
    DEFAULT_TIMEZONE: z.string().default('Africa/Accra'),

    /* ----------------------------------------------------------- payments */
    /* The sandbox is the only adapter there is (PAY-003, PAY-010). A
       licensed provider joins this list when [GATE-PSP] closes: an executed
       merchant agreement and a passing certification, not an engineering
       decision. Until then there is nothing else to name. */
    PAYMENT_PROVIDER: z.enum(['sandbox']).default('sandbox'),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16).default('sandbox-webhook-secret-placeholder'),
    // ADR-0010, FEE-018: listing fees are scheduled, quoted and invoiced in
    // this one currency, whatever a listing is priced in.
    LISTING_FEE_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/, 'LISTING_FEE_CURRENCY is an ISO 4217 code')
      .default('GHS'),
    // How many days before a paid period ends its organization is reminded.
    LISTING_FEE_REMINDER_DAYS: positiveInt.max(28).default(7),
    // PAY-052: an unresolved reconciliation item older than this alerts finance.
    FEE_RECONCILIATION_ALERT_DAYS: positiveInt.max(90).default(3),
    // ADS-020: the staff seats an organization holds with no subscription in
    // force: members plus open invitations. Unset: unlimited, as before
    // subscriptions existed. Lowering it never removes anyone; it stops new
    // invitations past it.
    SUBSCRIPTION_BASELINE_STAFF_SEATS: z.preprocess(
      (value) => (value === '' ? undefined : value),
      positiveInt.max(100_000).optional(),
    ),

    /* ------------------------------------------------------------ partners */
    /* PRT-011: how often each partner's feed is brought up to date. A
       listing that stops being offered is a delete in the feed within one
       period. */
    PARTNER_FEED_SYNC_SECONDS: positiveInt.min(30).max(3600).default(300),
    /* PRT-003: how long a replaced partner credential keeps working. */
    PARTNER_CREDENTIAL_OVERLAP_HOURS: positiveInt.max(168).default(24),
    /* PRT-016: the secret referral links are signed with. The placeholder is
       readable here, so anyone could forge attribution with it: production
       refuses it. */
    REFERRAL_SIGNING_SECRET: z
      .string()
      .min(32)
      .default('referral-signing-secret-placeholder-not-for-production'),
    /* PRT-017: the attribution window, in days from a counted arrival. */
    REFERRAL_ATTRIBUTION_DAYS: positiveInt.max(90).default(30),

    /* ------------------------------------------------------------ storage */
    /* `memory` keeps evidence in process, for the test suites only. */
    STORAGE_DRIVER: z.enum(['local', 's3', 'memory']).default('local'),
    STORAGE_LOCAL_PATH: z.string().default('.local/storage'),
    S3_ENDPOINT: z.string().default(''),
    S3_REGION: z.string().default(''),
    S3_BUCKET_PRIVATE: z.string().default(''),
    S3_BUCKET_PUBLIC: z.string().default(''),
    S3_ACCESS_KEY_ID: z.string().default(''),
    S3_SECRET_ACCESS_KEY: z.string().default(''),

    /* ------------------------------------------------------- verification */
    /* No scanner or licensing register is contracted. `fail_closed` keeps
       every upload quarantined; `signature_fake` and `deterministic_fake`
       are for local development and tests, and production refuses them. */
    MALWARE_SCANNER: z.enum(['fail_closed', 'signature_fake']).default('fail_closed'),
    LICENCE_REGISTRY: z.enum(['none', 'deterministic_fake']).default('none'),
    EVIDENCE_RETENTION_DAYS: positiveInt.default(365),

    /* --------------------------------------------------------- catalogue */
    /* How long a publication lasts unless renewed, and how long before that
       the organization is warned. PROP-016. */
    LISTING_PUBLICATION_DAYS: positiveInt.default(90),
    LISTING_EXPIRY_WARNING_DAYS: positiveInt.default(7),
    /* A price change of at least this percentage on a published listing
       returns it to review before the change is public. PROP-015. */
    LISTING_MATERIAL_PRICE_CHANGE_PERCENT: positiveInt.max(1000).default(10),
    /* The intents whose publication a moderator reviews first: the publish
       gate's moderation condition. Comma-separated; empty for none. */
    LISTING_REVIEW_REQUIRED_INTENTS: z
      .string()
      .default('sale,long_term_rent,commercial_lease,short_stay')
      .transform((value) =>
        value
          .split(',')
          .map((intent) => intent.trim())
          .filter((intent) => intent.length > 0),
      )
      .pipe(z.array(z.enum(['sale', 'long_term_rent', 'commercial_lease', 'short_stay']))),
    /* How often published listings are re-checked against the gate's
       authority conditions, which bounds how long a lapse that emits no
       event, such as a licence passing its expiry date, stays public. PROP-022. */
    LISTING_ELIGIBILITY_SWEEP_MINUTES: positiveInt.max(1440).default(15),
    // Listings the sweep re-checks per transaction. Each run walks every page.
    LISTING_ELIGIBILITY_SWEEP_BATCH: positiveInt.max(5000).default(200),
    // Listings the expiry, fee lapse and fee billing jobs read per page. Each
    // run walks every page by a cursor.
    LISTING_JOB_BATCH: positiveInt.max(5000).default(200),

    /* --------------------------------------------------------------- media */
    /* The largest photo accepted, in bytes. PROP-026. */
    MEDIA_MAX_BYTES: positiveInt.max(100 * 1024 * 1024).default(15 * 1024 * 1024),
    /* How long an upload intent stays open for its file. PROP-025. */
    MEDIA_UPLOAD_INTENT_MINUTES: positiveInt.max(1440).default(15),
    /* The hosts a video or tour link may point at, over HTTPS. PROP-032. */
    MEDIA_LINK_PROVIDERS: z
      .string()
      .default(
        'www.youtube.com,youtube.com,youtu.be,vimeo.com,player.vimeo.com,my.matterport.com,kuula.co',
      )
      .transform((value) =>
        value
          .split(',')
          .map((host) => host.trim().toLowerCase())
          .filter((host) => host.length > 0),
      ),

    /* ------------------------------------------- profile photos and logos */
    /* The largest profile photo or organization logo accepted, in bytes. */
    PROFILE_IMAGE_MAX_BYTES: positiveInt.max(15 * 1024 * 1024).default(5 * 1024 * 1024),

    /* --------------------------------------------- enquiries and leads */
    /* A repeat enquiry within this many days of the person's last one on a
       listing joins that lead, even a closed one, instead of opening another
       (LEAD-004). */
    LEAD_REPEAT_WINDOW_DAYS: positiveInt.max(365).default(30),
    /* The first-response target for an organization that has not set its own (LEAD-012). */
    LEAD_FIRST_RESPONSE_MINUTES: positiveInt.min(5).max(10_080).default(240),
    /* How often leads past their target are escalated, and offers past their expiry lapsed. */
    LEAD_SWEEP_SECONDS: positiveInt.max(3600).default(60),
    /* The acceptance notice shown and recorded on every accepted offer
       (LEAD-018). A placeholder until counsel's wording is added as a new
       version; production refuses a placeholder. */
    OFFER_ACCEPTANCE_NOTICE_VERSION: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/)
      .default('placeholder-2026-12'),
    /* The rules on claims a storefront's text is screened and reviewed
       against (ADS-006, [GATE-LEGAL]). A placeholder until counsel's wording
       is added as a new version; production refuses a placeholder. */
    STOREFRONT_CONTENT_STANDARD_VERSION: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/)
      .default('placeholder-2026-12'),
    /* When a listing's contact details may be disclosed (LEAD-023), and what
       is done with contact details written into an enquiry or a message
       (LEAD-025), by default and per market. */
    CONTACT_DISCLOSURE_DEFAULT: z
      .enum(['never', 'after_enquiry', 'on_request'])
      .default('after_enquiry'),
    CONTACT_DISCLOSURE_POINTS: marketMap(['never', 'after_enquiry', 'on_request']),
    CONTACT_TEXT_POLICY_DEFAULT: z.enum(['mask', 'warn', 'allow']).default('mask'),
    CONTACT_TEXT_POLICIES: marketMap(['mask', 'warn', 'allow']),

    /* ------------------------------------------------------ live tracking */
    /* How long before a viewing starts a session may be opened (TRK-016). */
    TRACKING_LEAD_MINUTES: positiveInt.max(720).default(120),
    /* How long after a viewing's end a consent may still run (TRK-020). */
    TRACKING_GRACE_MINUTES: positiveInt.max(120).default(15),
    /* A reading less accurate than this is refused (TRK-032). */
    TRACKING_MIN_ACCURACY_METRES: positiveInt.max(5000).default(150),
    /* A position older than this is marked stale (TRK-031). */
    TRACKING_STALE_SECONDS: positiveInt.max(3600).default(120),
    /* How often open sessions and streams are re-checked with no event to prompt it (TRK-020, TRK-025). */
    TRACKING_SWEEP_SECONDS: positiveInt.max(300).default(15),

    /* -------------------------------------------------------------- search */
    /* The most results one query can page through, organic. SEA-019, SEA-029. */
    SEARCH_MAX_RESULTS: positiveInt.max(10_000).default(1000),
    /* The largest share of a results page that paid placement may take. SEA-022. */
    SEARCH_PROMOTED_MAX_PERCENT: z.coerce.number().int().min(0).max(50).default(20),
    /* Requests per window, per address, to search and to the map each. SEA-029. */
    SEARCH_THROTTLE_LIMIT: positiveInt.default(60),
    /* The most cells a map viewport may span, and points it may return. SEA-014, SEA-016. */
    SEARCH_MAP_MAX_CELLS: positiveInt.max(10_000).default(1024),
    SEARCH_MAP_MAX_POINTS: positiveInt.max(2000).default(300),

    /* ------------------------------------------------------ notifications */
    /* `memory` holds messages in process for the test suites to read.
       `resend` sends real email through Resend: staging, and production once
       contracted. Local development and CI keep `log` and `memory`. There is
       no SMS: CR-002 withdrew it, and email is the channel for everything. */
    MAIL_DRIVER: z.enum(['log', 'memory', 'resend']).default('log'),
    /* The sender, on a domain verified with the provider. "Name <address>"
       is accepted. */
    MAIL_FROM: z.string().default('no-reply@example.test'),
    /* A secret. Required when MAIL_DRIVER=resend; never logged. */
    RESEND_API_KEY: z.string().default(''),
    /* Only the adapter's tests point this elsewhere. */
    RESEND_API_URL: z.url().default('https://api.resend.com'),

    /* ---------------------------------------------------------------- geo */
    GEO_PROVIDER: z.string().default('none'),
    GEO_API_KEY: z.string().default(''),

    /* ----------------------------------------------------------- features */
    SWAGGER_ENABLED: booleanish.default(true),
    FEATURE_LIVE_TRACKING: booleanish.default(false),
    FEATURE_PAYMENTS: booleanish.default(false),
    /* The guest-payment path ADR-0010 retired: payment intents for stays,
       confirmation by payment, commission, guest refunds and payout details.
       Off everywhere; only the specs that prove the dormant path turn it on. */
    FEATURE_GUEST_PAYMENTS: booleanish.default(false),
    /* PRT-005, [GATE-PARTNER]: the partner feed. On in development and tests;
       production refuses it until a partner agreement is signed. */
    FEATURE_PARTNER_FEED: booleanish.default(false),
    /* PRT-023, [GATE-PARTNER]: channel synchronization with an external
       marketplace. No adapter is built behind it; production refuses it. */
    FEATURE_CHANNEL_SYNC: booleanish.default(false),
    /* ADS-019, [GATE-DPIA]: the switch any third-party advertising network,
       tracker or pixel would sit behind. Nothing is built behind it. */
    FEATURE_THIRD_PARTY_AD_TRACKING: booleanish.default(false),
    /* PRT-020, [GATE-DPIA]: referral tracking: arrivals, claims and
       attribution. On in development and tests; production refuses it until
       the impact assessment is signed off and the notices cover it. */
    FEATURE_REFERRAL_TRACKING: booleanish.default(false),
  })
  .superRefine((env, ctx) => {
    for (const entry of env.CORS_ORIGINS) {
      try {
        parseCorsOrigin(entry);
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGINS'],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (env.SESSION_IDLE_TIMEOUT > env.JWT_REFRESH_TTL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_IDLE_TIMEOUT'],
        message:
          'SESSION_IDLE_TIMEOUT cannot exceed JWT_REFRESH_TTL, the absolute session lifetime',
      });
    }
    if (env.AUTH_ADDRESS_FREE_FAILURES >= env.AUTH_ADDRESS_MAX_FAILURES) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_ADDRESS_FREE_FAILURES'],
        message: 'AUTH_ADDRESS_FREE_FAILURES must be lower than AUTH_ADDRESS_MAX_FAILURES',
      });
    }

    // Checked in every environment: a mail driver that cannot send must not
    // boot and quietly drop every verification and reset link.
    if (env.MAIL_DRIVER === 'resend') {
      if (env.RESEND_API_KEY.trim() === '' || env.RESEND_API_KEY.startsWith('replace-me')) {
        ctx.addIssue({
          code: 'custom',
          path: ['RESEND_API_KEY'],
          message:
            'MAIL_DRIVER=resend needs RESEND_API_KEY, and the example placeholder is not a key',
        });
      }
      if (!env.MAIL_FROM.includes('@') || /example\.test>?\s*$/i.test(env.MAIL_FROM)) {
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_FROM'],
          message: 'MAIL_DRIVER=resend needs MAIL_FROM on a domain verified with Resend',
        });
      }
    }

    if (env.NODE_ENV !== 'production') {
      return;
    }
    if (env.MAIL_DRIVER === 'memory') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_DRIVER'],
        message: 'MAIL_DRIVER=memory drops every message and must never run in production',
      });
    }
    if (env.STORAGE_DRIVER === 'memory') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_DRIVER'],
        message:
          'STORAGE_DRIVER=memory loses every file on restart and must never run in production',
      });
    }
    // A fake is never an integration (INV-E): it must not stand in for one.
    if (env.MALWARE_SCANNER === 'signature_fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['MALWARE_SCANNER'],
        message:
          'MALWARE_SCANNER=signature_fake recognises only test signatures and must never run in production',
      });
    }
    if (env.LICENCE_REGISTRY === 'deterministic_fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['LICENCE_REGISTRY'],
        message:
          'LICENCE_REGISTRY=deterministic_fake is a test double and must never run in production',
      });
    }
    // Production is where a careless default becomes an incident.
    if (env.LOG_PRETTY) {
      ctx.addIssue({
        code: 'custom',
        path: ['LOG_PRETTY'],
        message: 'LOG_PRETTY must be false in production: structured logs only',
      });
    }
    if (env.SWAGGER_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['SWAGGER_ENABLED'],
        message: 'SWAGGER_ENABLED must be false in production',
      });
    }
    if (!env.DATABASE_SSL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_SSL'],
        message: 'DATABASE_SSL must be true in production',
      });
    }
    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }
    if ([env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET].includes(env.MFA_ENCRYPTION_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['MFA_ENCRYPTION_KEY'],
        message: 'MFA_ENCRYPTION_KEY must differ from both JWT secrets',
      });
    }
    // Live tracking holds the most sensitive data in the product. It stays
    // off wherever real people's data is, until the data protection impact
    // assessment is signed off (TRK-042, ADR-0003).
    if (env.FEATURE_LIVE_TRACKING) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_LIVE_TRACKING'],
        message:
          'FEATURE_LIVE_TRACKING must never be enabled in production before the data protection impact assessment is signed off',
      });
    }
    // ADS-019: no third-party advertising network, tracker or pixel without
    // a completed privacy assessment and a lawful basis. None is built, and
    // production refuses the switch one would need until [GATE-DPIA] clears.
    if (env.FEATURE_THIRD_PARTY_AD_TRACKING) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_THIRD_PARTY_AD_TRACKING'],
        message:
          'FEATURE_THIRD_PARTY_AD_TRACKING must never be enabled in production before a privacy assessment is completed and a lawful basis recorded (ADS-019)',
      });
    }
    // PRT-023, PRT-025, [GATE-PARTNER]: no outside party reads production
    // data, and no marketplace is synchronized, before a signed agreement,
    // issued credentials and passing end-to-end tests. Lifting either is a
    // reviewed change, made with the gate's evidence.
    if (env.FEATURE_PARTNER_FEED) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_PARTNER_FEED'],
        message:
          'FEATURE_PARTNER_FEED must never be enabled in production before [GATE-PARTNER] closes: a signed partner agreement, and the database role ADR-0008 owes for partner reads',
      });
    }
    // PRT-020: attribution is stored only with a lawful basis, under a
    // cookie and privacy notice that covers it. Neither exists yet.
    if (env.FEATURE_REFERRAL_TRACKING) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_REFERRAL_TRACKING'],
        message:
          'FEATURE_REFERRAL_TRACKING must never be enabled in production before [GATE-DPIA] closes: a signed-off impact assessment, a lawful basis, and a cookie and privacy notice that cover referral attribution (PRT-020)',
      });
    }
    if (env.FEATURE_CHANNEL_SYNC) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_CHANNEL_SYNC'],
        message:
          'FEATURE_CHANNEL_SYNC must never be enabled in production before [GATE-PARTNER] closes: a signed marketplace agreement, issued credentials and passing end-to-end adapter tests (PRT-023)',
      });
    }
    // The placeholder acceptance wording was never reviewed by counsel and
    // must not reach a real person (LEAD-018).
    if (env.OFFER_ACCEPTANCE_NOTICE_VERSION.startsWith('placeholder')) {
      ctx.addIssue({
        code: 'custom',
        path: ['OFFER_ACCEPTANCE_NOTICE_VERSION'],
        message:
          'OFFER_ACCEPTANCE_NOTICE_VERSION names placeholder wording, which must never be shown in production',
      });
    }
    // ADS-006, [GATE-LEGAL]: the placeholder content standard was never
    // reviewed by counsel, so storefront content screened against it must
    // not reach the public.
    if (env.STOREFRONT_CONTENT_STANDARD_VERSION.startsWith('placeholder')) {
      ctx.addIssue({
        code: 'custom',
        path: ['STOREFRONT_CONTENT_STANDARD_VERSION'],
        message:
          'STOREFRONT_CONTENT_STANDARD_VERSION names placeholder wording, which must never be used in production',
      });
    }
    // PAY-003: no payment is collected anywhere real before [GATE-PSP]
    // closes. Switching payments on in production is refused whatever
    // provider is named, so adding one to the list above cannot do it alone.
    if (env.FEATURE_PAYMENTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_PAYMENTS'],
        message:
          'FEATURE_PAYMENTS must never be enabled in production before [GATE-PSP] closes: an executed merchant agreement and a passing provider certification',
      });
    }
    // ADR-0010: guests do not pay through the platform. The code that took
    // their money is kept, switched off, and never switched on where real
    // people are.
    if (env.FEATURE_GUEST_PAYMENTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['FEATURE_GUEST_PAYMENTS'],
        message:
          'FEATURE_GUEST_PAYMENTS must never be enabled in production: guests reserve for free and do not pay through the platform (ADR-0010)',
      });
    }
    if (env.PAYMENT_PROVIDER === 'sandbox' && env.FEATURE_PAYMENTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_PROVIDER'],
        message: 'The sandbox payment adapter must never be enabled in production',
      });
    }
    // A webhook signed with a secret anyone can read in this repository is
    // forged by anyone: no payment is taken on its word.
    if (
      env.FEATURE_PAYMENTS &&
      (env.PAYMENT_WEBHOOK_SECRET === 'sandbox-webhook-secret-placeholder' ||
        env.PAYMENT_WEBHOOK_SECRET.startsWith('replace-me'))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_WEBHOOK_SECRET'],
        message:
          'PAYMENT_WEBHOOK_SECRET is a placeholder, which must never verify a payment in production',
      });
    }
    // A link signed with a secret anyone can read in this repository is
    // forged by anyone: no attribution is taken on its word.
    if (
      env.FEATURE_REFERRAL_TRACKING &&
      (env.REFERRAL_SIGNING_SECRET.includes('placeholder') ||
        env.REFERRAL_SIGNING_SECRET.startsWith('replace-me'))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFERRAL_SIGNING_SECRET'],
        message:
          'REFERRAL_SIGNING_SECRET is a placeholder, which must never sign a referral link in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Thrown at startup. Lists every problem at once, not just the first. */
export class EnvironmentValidationError extends Error {
  constructor(public readonly problems: readonly string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
    );
    this.name = 'EnvironmentValidationError';
  }
}

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (result.success) {
    return result.data;
  }
  const problems = result.error.issues.map((issue) => {
    const path = issue.path.join('.') || '(root)';
    return `${path}: ${issue.message}`;
  });
  throw new EnvironmentValidationError(problems);
}
