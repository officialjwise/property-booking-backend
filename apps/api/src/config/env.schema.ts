import { z } from 'zod';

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
    TRACKING_SESSION_MAX_MINUTES: positiveInt.default(180),
    TRACKING_RAW_RETENTION_HOURS: positiveInt.default(24),
    DEFAULT_CURRENCY: z.string().length(3).default('GHS'),
    DEFAULT_TIMEZONE: z.string().default('Africa/Accra'),

    /* ----------------------------------------------------------- payments */
    PAYMENT_PROVIDER: z.string().default('sandbox'),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16).default('sandbox-webhook-secret-placeholder'),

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
    /* `memory` holds messages in process for the test suites to read. */
    MAIL_DRIVER: z.enum(['log', 'memory', 'smtp', 'provider']).default('log'),
    SMS_DRIVER: z.enum(['log', 'provider']).default('log'),
    MAIL_FROM: z.string().default('no-reply@example.test'),

    /* ---------------------------------------------------------------- geo */
    GEO_PROVIDER: z.string().default('none'),
    GEO_API_KEY: z.string().default(''),

    /* ----------------------------------------------------------- features */
    SWAGGER_ENABLED: booleanish.default(true),
    FEATURE_LIVE_TRACKING: booleanish.default(false),
    FEATURE_PAYMENTS: booleanish.default(false),
    FEATURE_PARTNER_FEED: booleanish.default(false),
    FEATURE_CHANNEL_SYNC: booleanish.default(false),
  })
  .superRefine((env, ctx) => {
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
    if (env.PAYMENT_PROVIDER === 'sandbox' && env.FEATURE_PAYMENTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_PROVIDER'],
        message: 'The sandbox payment adapter must never be enabled in production',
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
