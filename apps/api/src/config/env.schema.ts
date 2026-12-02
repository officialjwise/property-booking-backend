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
    JWT_REFRESH_TTL: positiveInt.default(2_592_000),
    MFA_ISSUER: z.string().default('PropertyBooking'),

    /* -------------------------------------------------------- rate limit */
    THROTTLE_TTL: positiveInt.default(60),
    THROTTLE_LIMIT: positiveInt.default(120),
    AUTH_THROTTLE_LIMIT: positiveInt.default(10),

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
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_PATH: z.string().default('.local/storage'),
    S3_ENDPOINT: z.string().default(''),
    S3_REGION: z.string().default(''),
    S3_BUCKET_PRIVATE: z.string().default(''),
    S3_BUCKET_PUBLIC: z.string().default(''),
    S3_ACCESS_KEY_ID: z.string().default(''),
    S3_SECRET_ACCESS_KEY: z.string().default(''),

    /* ------------------------------------------------------ notifications */
    MAIL_DRIVER: z.enum(['log', 'smtp', 'provider']).default('log'),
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
    if (env.NODE_ENV !== 'production') {
      return;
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
