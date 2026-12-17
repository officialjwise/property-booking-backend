import { parseEnv, type Env } from './env.schema';

/**
 * The shape the application actually reads.
 *
 * Grouped by concern so a module depends on `config.database` rather than on a
 * flat bag of twenty unrelated keys, and so adding a key to one area cannot
 * silently widen another module's surface.
 */
export interface AppConfig {
  readonly env: Env['NODE_ENV'];
  readonly role: Env['APP_ROLE'];
  readonly isProduction: boolean;
  readonly isTest: boolean;
  readonly commit: string;

  readonly http: {
    readonly port: number;
    readonly globalPrefix: string;
    readonly appUrl: string;
    /** The frontend origin, which emailed links point at. */
    readonly webAppUrl: string;
    readonly corsOrigins: readonly string[];
  };

  readonly logging: {
    readonly level: Env['LOG_LEVEL'];
    readonly pretty: boolean;
  };

  readonly database: {
    readonly url: string;
    readonly ssl: boolean;
    readonly logging: boolean;
    readonly poolMax: number;
  };

  readonly redis: {
    readonly url: string;
  };

  readonly auth: {
    readonly accessSecret: string;
    readonly refreshSecret: string;
    readonly accessTtlSeconds: number;
    /** Absolute session lifetime. */
    readonly refreshTtlSeconds: number;
    /** A session unused for this long is over. */
    readonly sessionIdleTimeoutSeconds: number;
    readonly mfaIssuer: string;
    /** Encrypts TOTP secrets at rest and keys recovery code digests. */
    readonly mfaEncryptionKey: string;
  };

  readonly throttle: {
    readonly ttlSeconds: number;
    readonly limit: number;
    readonly authLimit: number;
    /** Failed sign-ins from one address before progressive delay, then refusal. */
    readonly addressFreeFailures: number;
    readonly addressMaxFailures: number;
  };

  /** The notice versions in force. Acceptance must name these exactly. */
  readonly legal: {
    readonly termsOfServiceVersion: string;
    readonly privacyNoticeVersion: string;
    readonly marketingNoticeVersion: string;
  };

  readonly domain: {
    readonly holdTtlSeconds: number;
    readonly quoteTtlSeconds: number;
    /** RATE-023: how many days ahead of today, on the property's clock, a stay may end. */
    readonly bookingHorizonDays: number;
    /** BOOK-014: the most active holds one guest may have at once. */
    readonly holdLimitPerGuest: number;
    /** BOOK-045: how long the listing organization has to answer a free reservation. */
    readonly reservationResponseSeconds: number;
    readonly trackingSessionMaxMinutes: number;
    readonly trackingRawRetentionHours: number;
    readonly defaultCurrency: string;
    readonly defaultTimezone: string;
  };

  readonly payments: {
    readonly provider: 'sandbox';
    readonly webhookSecret: string;
  };

  /** Listing fees (ADR-0010). */
  readonly fees: {
    /** FEE-018: the one currency fees are scheduled, quoted and invoiced in. */
    readonly currency: string;
    /** Days before a paid period ends that its organization is reminded. */
    readonly reminderDays: number;
    /** PAY-052: days an unresolved reconciliation item waits before finance is alerted. */
    readonly reconciliationAlertDays: number;
    /** ADS-020: staff seats with no subscription in force. Null: unlimited. */
    readonly baselineStaffSeats: number | null;
  };

  /** Partners (PRT-001 to PRT-014). */
  readonly partners: {
    /** PRT-011: seconds between runs of the feed's sync job: the stated bound for a delete. */
    readonly feedSyncSeconds: number;
    /** PRT-003: hours a replaced credential keeps working. */
    readonly credentialOverlapHours: number;
  };

  /** Referrals (PRT-015 to PRT-022). */
  readonly referrals: {
    /** PRT-016: the HMAC secret links are signed with. Never logged, never served. */
    readonly signingSecret: string;
    /** PRT-017: days from a counted arrival in which a conversion can be credited to it. */
    readonly attributionDays: number;
  };

  readonly storage: {
    readonly driver: Env['STORAGE_DRIVER'];
    readonly localPath: string;
    readonly s3: {
      readonly endpoint: string;
      readonly region: string;
      readonly privateBucket: string;
      readonly publicBucket: string;
      readonly accessKeyId: string;
      readonly secretAccessKey: string;
    };
  };

  /** Providers behind the verification module's ports. TRU-008 to TRU-013. */
  readonly verification: {
    readonly malwareScanner: Env['MALWARE_SCANNER'];
    readonly licenceRegistry: Env['LICENCE_REGISTRY'];
    /** How long evidence is kept after its case is decided, or after upload if it never is. */
    readonly evidenceRetentionDays: number;
  };

  /** The catalogue's publication rules. PROP-015, PROP-016, PROP-020 to PROP-022. */
  readonly catalogue: {
    readonly publicationDays: number;
    readonly expiryWarningDays: number;
    readonly materialPriceChangePercent: number;
    readonly reviewRequiredIntents: readonly Env['LISTING_REVIEW_REQUIRED_INTENTS'][number][];
    readonly eligibilitySweepMinutes: number;
    /** Listings re-checked per transaction; a run walks every page. */
    readonly eligibilitySweepBatch: number;
    /**
     * Listings the expiry, fee lapse and fee billing jobs read per page. A
     * run walks every page by a cursor (phase 7 slice 7).
     */
    readonly jobBatch: number;
  };

  /** A listing's media. PROP-025 to PROP-033. */
  readonly media: {
    readonly maxBytes: number;
    readonly uploadIntentMinutes: number;
    readonly linkProviders: readonly string[];
  };

  /** Profile photos and organization logos. */
  readonly profileImages: {
    readonly maxBytes: number;
  };

  /** Storefronts. ADS-001 to ADS-006. */
  readonly storefronts: {
    /**
     * The content standard storefront text is screened and reviewed against
     * (ADS-006, `[GATE-LEGAL]`). Production refuses a placeholder.
     */
    readonly contentStandardVersion: string;
  };

  /** Enquiries, leads, offers and contact details. LEAD-001 to LEAD-026. */
  readonly leads: {
    readonly repeatWindowDays: number;
    readonly firstResponseMinutes: number;
    readonly sweepSeconds: number;
    readonly acceptanceNoticeVersion: string;
    readonly contactDisclosureDefault: Env['CONTACT_DISCLOSURE_DEFAULT'];
    readonly contactDisclosurePoints: Readonly<Record<string, Env['CONTACT_DISCLOSURE_DEFAULT']>>;
    readonly contactTextDefault: Env['CONTACT_TEXT_POLICY_DEFAULT'];
    readonly contactTextPolicies: Readonly<Record<string, Env['CONTACT_TEXT_POLICY_DEFAULT']>>;
  };

  /** Consented live tracking. TRK-016 to TRK-042, ADR-0003. */
  readonly tracking: {
    readonly leadMinutes: number;
    readonly graceMinutes: number;
    readonly minimumAccuracyMetres: number;
    readonly staleAfterSeconds: number;
    readonly sweepSeconds: number;
  };

  /** Public search and the map. SEA-001 to SEA-029. */
  readonly search: {
    readonly maxResults: number;
    readonly promotedMaxPercent: number;
    readonly throttleLimit: number;
    readonly mapMaxCells: number;
    readonly mapMaxPoints: number;
  };

  readonly notifications: {
    readonly mailDriver: Env['MAIL_DRIVER'];
    readonly mailFrom: string;
    readonly resend: {
      readonly apiKey: string;
      readonly apiUrl: string;
    };
  };

  readonly geo: {
    readonly provider: string;
    readonly apiKey: string;
  };

  readonly features: {
    readonly swagger: boolean;
    readonly liveTracking: boolean;
    /** Collecting listing fees through the payment port (ADR-0010). */
    readonly payments: boolean;
    /** The dormant guest-payment path. Off everywhere but its own specs; production refuses it. */
    readonly guestPayments: boolean;
    /** PRT-005, [GATE-PARTNER]: the partner feed. Production refuses it. */
    readonly partnerFeed: boolean;
    /** PRT-023, [GATE-PARTNER]: nothing is built behind it. Production refuses it. */
    readonly channelSync: boolean;
    /**
     * ADS-019: a third-party advertising network, tracker or pixel. None is
     * built; production refuses the switch until [GATE-DPIA] clears.
     */
    readonly thirdPartyAdTracking: boolean;
    /** PRT-020, [GATE-DPIA]: referral arrivals, claims and attribution. Production refuses it. */
    readonly referralTracking: boolean;
  };
}

export function buildAppConfig(env: Env = parseEnv()): AppConfig {
  return {
    env: env.NODE_ENV,
    role: env.APP_ROLE,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    commit: env.GIT_COMMIT,

    http: {
      port: env.PORT,
      globalPrefix: env.API_PREFIX,
      appUrl: env.APP_URL,
      webAppUrl: env.WEB_APP_URL,
      corsOrigins: env.CORS_ORIGINS,
    },
    logging: {
      level: env.LOG_LEVEL,
      pretty: env.LOG_PRETTY,
    },
    database: {
      url: env.DATABASE_URL,
      ssl: env.DATABASE_SSL,
      logging: env.DATABASE_LOGGING,
      poolMax: env.DATABASE_POOL_MAX,
    },
    redis: {
      url: env.REDIS_URL,
    },
    auth: {
      accessSecret: env.JWT_ACCESS_SECRET,
      refreshSecret: env.JWT_REFRESH_SECRET,
      accessTtlSeconds: env.JWT_ACCESS_TTL,
      refreshTtlSeconds: env.JWT_REFRESH_TTL,
      sessionIdleTimeoutSeconds: env.SESSION_IDLE_TIMEOUT,
      mfaIssuer: env.MFA_ISSUER,
      mfaEncryptionKey: env.MFA_ENCRYPTION_KEY,
    },
    throttle: {
      ttlSeconds: env.THROTTLE_TTL,
      limit: env.THROTTLE_LIMIT,
      authLimit: env.AUTH_THROTTLE_LIMIT,
      addressFreeFailures: env.AUTH_ADDRESS_FREE_FAILURES,
      addressMaxFailures: env.AUTH_ADDRESS_MAX_FAILURES,
    },
    legal: {
      termsOfServiceVersion: env.TERMS_OF_SERVICE_VERSION,
      privacyNoticeVersion: env.PRIVACY_NOTICE_VERSION,
      marketingNoticeVersion: env.MARKETING_NOTICE_VERSION,
    },
    domain: {
      holdTtlSeconds: env.BOOKING_HOLD_TTL_SECONDS,
      quoteTtlSeconds: env.QUOTE_TTL_SECONDS,
      bookingHorizonDays: env.BOOKING_HORIZON_DAYS,
      holdLimitPerGuest: env.BOOKING_HOLD_LIMIT,
      reservationResponseSeconds: env.RESERVATION_RESPONSE_HOURS * 60 * 60,
      trackingSessionMaxMinutes: env.TRACKING_SESSION_MAX_MINUTES,
      trackingRawRetentionHours: env.TRACKING_RAW_RETENTION_HOURS,
      defaultCurrency: env.DEFAULT_CURRENCY,
      defaultTimezone: env.DEFAULT_TIMEZONE,
    },
    payments: {
      provider: env.PAYMENT_PROVIDER,
      webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
    },
    fees: {
      currency: env.LISTING_FEE_CURRENCY,
      reminderDays: env.LISTING_FEE_REMINDER_DAYS,
      reconciliationAlertDays: env.FEE_RECONCILIATION_ALERT_DAYS,
      baselineStaffSeats: env.SUBSCRIPTION_BASELINE_STAFF_SEATS ?? null,
    },
    partners: {
      feedSyncSeconds: env.PARTNER_FEED_SYNC_SECONDS,
      credentialOverlapHours: env.PARTNER_CREDENTIAL_OVERLAP_HOURS,
    },
    referrals: {
      signingSecret: env.REFERRAL_SIGNING_SECRET,
      attributionDays: env.REFERRAL_ATTRIBUTION_DAYS,
    },
    storage: {
      driver: env.STORAGE_DRIVER,
      localPath: env.STORAGE_LOCAL_PATH,
      s3: {
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        privateBucket: env.S3_BUCKET_PRIVATE,
        publicBucket: env.S3_BUCKET_PUBLIC,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    },
    verification: {
      malwareScanner: env.MALWARE_SCANNER,
      licenceRegistry: env.LICENCE_REGISTRY,
      evidenceRetentionDays: env.EVIDENCE_RETENTION_DAYS,
    },
    catalogue: {
      publicationDays: env.LISTING_PUBLICATION_DAYS,
      expiryWarningDays: env.LISTING_EXPIRY_WARNING_DAYS,
      materialPriceChangePercent: env.LISTING_MATERIAL_PRICE_CHANGE_PERCENT,
      reviewRequiredIntents: env.LISTING_REVIEW_REQUIRED_INTENTS,
      eligibilitySweepMinutes: env.LISTING_ELIGIBILITY_SWEEP_MINUTES,
      eligibilitySweepBatch: env.LISTING_ELIGIBILITY_SWEEP_BATCH,
      jobBatch: env.LISTING_JOB_BATCH,
    },
    media: {
      maxBytes: env.MEDIA_MAX_BYTES,
      uploadIntentMinutes: env.MEDIA_UPLOAD_INTENT_MINUTES,
      linkProviders: env.MEDIA_LINK_PROVIDERS,
    },
    profileImages: {
      maxBytes: env.PROFILE_IMAGE_MAX_BYTES,
    },
    storefronts: {
      contentStandardVersion: env.STOREFRONT_CONTENT_STANDARD_VERSION,
    },
    leads: {
      repeatWindowDays: env.LEAD_REPEAT_WINDOW_DAYS,
      firstResponseMinutes: env.LEAD_FIRST_RESPONSE_MINUTES,
      sweepSeconds: env.LEAD_SWEEP_SECONDS,
      acceptanceNoticeVersion: env.OFFER_ACCEPTANCE_NOTICE_VERSION,
      contactDisclosureDefault: env.CONTACT_DISCLOSURE_DEFAULT,
      contactDisclosurePoints: env.CONTACT_DISCLOSURE_POINTS,
      contactTextDefault: env.CONTACT_TEXT_POLICY_DEFAULT,
      contactTextPolicies: env.CONTACT_TEXT_POLICIES,
    },
    tracking: {
      leadMinutes: env.TRACKING_LEAD_MINUTES,
      graceMinutes: env.TRACKING_GRACE_MINUTES,
      minimumAccuracyMetres: env.TRACKING_MIN_ACCURACY_METRES,
      staleAfterSeconds: env.TRACKING_STALE_SECONDS,
      sweepSeconds: env.TRACKING_SWEEP_SECONDS,
    },
    search: {
      maxResults: env.SEARCH_MAX_RESULTS,
      promotedMaxPercent: env.SEARCH_PROMOTED_MAX_PERCENT,
      throttleLimit: env.SEARCH_THROTTLE_LIMIT,
      mapMaxCells: env.SEARCH_MAP_MAX_CELLS,
      mapMaxPoints: env.SEARCH_MAP_MAX_POINTS,
    },
    notifications: {
      mailDriver: env.MAIL_DRIVER,
      mailFrom: env.MAIL_FROM,
      resend: {
        apiKey: env.RESEND_API_KEY,
        apiUrl: env.RESEND_API_URL,
      },
    },
    geo: {
      provider: env.GEO_PROVIDER,
      apiKey: env.GEO_API_KEY,
    },
    features: {
      swagger: env.SWAGGER_ENABLED,
      liveTracking: env.FEATURE_LIVE_TRACKING,
      payments: env.FEATURE_PAYMENTS,
      guestPayments: env.FEATURE_GUEST_PAYMENTS,
      partnerFeed: env.FEATURE_PARTNER_FEED,
      channelSync: env.FEATURE_CHANNEL_SYNC,
      thirdPartyAdTracking: env.FEATURE_THIRD_PARTY_AD_TRACKING,
      referralTracking: env.FEATURE_REFERRAL_TRACKING,
    },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

/**
 * ADR-0010: guests reserve for free and do not pay through the platform.
 * The guest-payment path is kept, switched off, behind its own flag, which
 * production refuses; it also needs the payment port itself.
 */
export function guestPaymentsEnabled(config: AppConfig): boolean {
  return config.features.guestPayments && config.features.payments;
}
