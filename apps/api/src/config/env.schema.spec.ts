import { EnvironmentValidationError, parseEnv } from './env.schema';

const MINIMUM = {
  DATABASE_URL: 'postgresql://user@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  MFA_ENCRYPTION_KEY: 'm'.repeat(32),
} satisfies NodeJS.ProcessEnv;

describe('environment schema', () => {
  it('accepts the minimum set and fills in defaults', () => {
    const env = parseEnv({ ...MINIMUM });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.BOOKING_HOLD_TTL_SECONDS).toBe(900);
    expect(env.FEATURE_PAYMENTS).toBe(false);
    // ADR-0010: guests reserve for free, and have 24 hours of the host's attention.
    expect(env.FEATURE_GUEST_PAYMENTS).toBe(false);
    expect(env.RESERVATION_RESPONSE_HOURS).toBe(24);
    // ADS-019 [GATE-DPIA]: no third-party ad network, tracker or pixel unless switched on.
    expect(env.FEATURE_THIRD_PARTY_AD_TRACKING).toBe(false);
    // PRT-005, PRT-023 [GATE-PARTNER]: no partner reads and no channel syncs unless switched on.
    expect(env.FEATURE_PARTNER_FEED).toBe(false);
    expect(env.FEATURE_CHANNEL_SYNC).toBe(false);
    // PRT-011: a withdrawal reaches a partner's feed as a delete within this, plus the run.
    expect(env.PARTNER_FEED_SYNC_SECONDS).toBe(300);
    // PRT-003: a replaced partner credential keeps working this long.
    expect(env.PARTNER_CREDENTIAL_OVERLAP_HOURS).toBe(24);
    // PRT-020 [GATE-DPIA]: no referral tracking unless switched on; DEC-21's 30-day window.
    expect(env.FEATURE_REFERRAL_TRACKING).toBe(false);
    expect(env.REFERRAL_ATTRIBUTION_DAYS).toBe(30);
  });

  it('bounds the partner feed sync to between half a minute and an hour, and the credential overlap to between an hour and a week (PRT-003, PRT-011)', () => {
    expect(
      parseEnv({ ...MINIMUM, PARTNER_FEED_SYNC_SECONDS: '30' }).PARTNER_FEED_SYNC_SECONDS,
    ).toBe(30);
    expect(
      parseEnv({ ...MINIMUM, PARTNER_FEED_SYNC_SECONDS: '3600' }).PARTNER_FEED_SYNC_SECONDS,
    ).toBe(3600);
    for (const seconds of ['29', '3601', '1.5']) {
      expect(() => parseEnv({ ...MINIMUM, PARTNER_FEED_SYNC_SECONDS: seconds })).toThrow(
        /PARTNER_FEED_SYNC_SECONDS/,
      );
    }
    // An overlap of nothing would be no overlap: PRT-003 asks for one.
    expect(
      parseEnv({ ...MINIMUM, PARTNER_CREDENTIAL_OVERLAP_HOURS: '1' })
        .PARTNER_CREDENTIAL_OVERLAP_HOURS,
    ).toBe(1);
    expect(
      parseEnv({ ...MINIMUM, PARTNER_CREDENTIAL_OVERLAP_HOURS: '168' })
        .PARTNER_CREDENTIAL_OVERLAP_HOURS,
    ).toBe(168);
    for (const hours of ['0', '169', '1.5']) {
      expect(() => parseEnv({ ...MINIMUM, PARTNER_CREDENTIAL_OVERLAP_HOURS: hours })).toThrow(
        /PARTNER_CREDENTIAL_OVERLAP_HOURS/,
      );
    }
  });

  it('bounds the time a host has to answer a request to a week (BOOK-045)', () => {
    expect(
      parseEnv({ ...MINIMUM, RESERVATION_RESPONSE_HOURS: '168' }).RESERVATION_RESPONSE_HOURS,
    ).toBe(168);
    for (const hours of ['0', '169', '1.5']) {
      expect(() => parseEnv({ ...MINIMUM, RESERVATION_RESPONSE_HOURS: hours })).toThrow(
        /RESERVATION_RESPONSE_HOURS/,
      );
    }
  });

  it('reports every problem at once, not just the first', () => {
    // A service that fails one variable at a time wastes a deploy per fix.
    try {
      parseEnv({});
      throw new Error('expected validation to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentValidationError);
      const problems = (error as EnvironmentValidationError).problems;
      expect(problems).toHaveLength(4);
      expect(problems.join('\n')).toMatch(/DATABASE_URL/);
      expect(problems.join('\n')).toMatch(/JWT_ACCESS_SECRET/);
      expect(problems.join('\n')).toMatch(/JWT_REFRESH_SECRET/);
      expect(problems.join('\n')).toMatch(/MFA_ENCRYPTION_KEY/);
    }
  });

  it('rejects a short signing secret', () => {
    expect(() => parseEnv({ ...MINIMUM, JWT_ACCESS_SECRET: 'too-short' })).toThrow(
      /at least 32 characters/,
    );
  });

  it('coerces the string forms the shell actually provides', () => {
    const env = parseEnv({ ...MINIMUM, PORT: '8080', LOG_PRETTY: 'true', DATABASE_SSL: 'yes' });

    expect(env.PORT).toBe(8080);
    expect(env.LOG_PRETTY).toBe(true);
    expect(env.DATABASE_SSL).toBe(true);
  });

  it('treats an unknown truthy-looking string as false rather than guessing', () => {
    expect(parseEnv({ ...MINIMUM, LOG_PRETTY: 'maybe' }).LOG_PRETTY).toBe(false);
  });

  it('parses a comma separated list and trims it', () => {
    const env = parseEnv({ ...MINIMUM, CORS_ORIGINS: 'https://a.test, https://b.test ,' });

    expect(env.CORS_ORIGINS).toEqual(['https://a.test', 'https://b.test']);
  });

  it('names no payment provider but the sandbox until [GATE-PSP] closes (PAY-003, PAY-010)', () => {
    expect(parseEnv({ ...MINIMUM }).PAYMENT_PROVIDER).toBe('sandbox');
    expect(() => parseEnv({ ...MINIMUM, PAYMENT_PROVIDER: 'acme-payments' })).toThrow(
      /PAYMENT_PROVIDER/,
    );
  });

  it('rejects a port outside the valid range', () => {
    expect(() => parseEnv({ ...MINIMUM, PORT: '70000' })).toThrow(/PORT/);
    expect(() => parseEnv({ ...MINIMUM, PORT: '0' })).toThrow(/PORT/);
  });

  describe('mail', () => {
    const RESEND = {
      ...MINIMUM,
      MAIL_DRIVER: 'resend',
      RESEND_API_KEY: 'fake-resend-key-for-tests',
      MAIL_FROM: 'Bookings <no-reply@mail.example.com>',
    };

    it('accepts Resend with a key and a real sender, and defaults to its public API', () => {
      const env = parseEnv(RESEND);

      expect(env.MAIL_DRIVER).toBe('resend');
      expect(env.RESEND_API_URL).toBe('https://api.resend.com');
    });

    it('refuses Resend without a key, or with the example placeholder, in every environment', () => {
      expect(() => parseEnv({ ...RESEND, RESEND_API_KEY: '' })).toThrow(/RESEND_API_KEY/);
      expect(() =>
        parseEnv({ ...RESEND, RESEND_API_KEY: 'replace-me-with-your-resend-api-key' }),
      ).toThrow(/RESEND_API_KEY/);
    });

    it('refuses Resend with the example sender, which no provider will send from', () => {
      expect(() => parseEnv({ ...RESEND, MAIL_FROM: 'no-reply@example.test' })).toThrow(
        /MAIL_FROM/,
      );
      expect(() => parseEnv({ ...RESEND, MAIL_FROM: 'Bookings <no-reply@example.test>' })).toThrow(
        /MAIL_FROM/,
      );
    });

    it('needs no key for the drivers that send nothing', () => {
      expect(() => parseEnv({ ...MINIMUM, MAIL_DRIVER: 'log' })).not.toThrow();
      expect(() => parseEnv({ ...MINIMUM, MAIL_DRIVER: 'memory' })).not.toThrow();
    });

    it('has no SMS driver: CR-002 withdrew SMS (MSG-012)', () => {
      expect(Object.keys(parseEnv({ ...MINIMUM }))).not.toContain('SMS_DRIVER');
      expect(() => parseEnv({ ...MINIMUM, MAIL_DRIVER: 'smtp' })).toThrow(/MAIL_DRIVER/);
    });
  });

  describe('production guards', () => {
    const production = {
      ...MINIMUM,
      NODE_ENV: 'production',
      DATABASE_SSL: 'true',
      LOG_PRETTY: 'false',
      SWAGGER_ENABLED: 'false',
      // Wording counsel has reviewed, published as its own notice version.
      OFFER_ACCEPTANCE_NOTICE_VERSION: 'counsel-2027-01',
      // Counsel's storefront content standard, likewise its own version.
      STOREFRONT_CONTENT_STANDARD_VERSION: 'counsel-2027-01',
    } satisfies NodeJS.ProcessEnv;

    it('accepts a correctly configured production environment', () => {
      expect(() => parseEnv({ ...production })).not.toThrow();
    });

    it('refuses pretty logging in production', () => {
      expect(() => parseEnv({ ...production, LOG_PRETTY: 'true' })).toThrow(/structured logs only/);
    });

    it('refuses a public API explorer in production', () => {
      expect(() => parseEnv({ ...production, SWAGGER_ENABLED: 'true' })).toThrow(
        /SWAGGER_ENABLED must be false/,
      );
    });

    it('refuses an unencrypted database connection in production', () => {
      expect(() => parseEnv({ ...production, DATABASE_SSL: 'false' })).toThrow(
        /DATABASE_SSL must be true/,
      );
    });

    it('refuses the same secret for access and refresh tokens', () => {
      const shared = 'c'.repeat(32);
      expect(() =>
        parseEnv({ ...production, JWT_ACCESS_SECRET: shared, JWT_REFRESH_SECRET: shared }),
      ).toThrow(/must differ/);
    });

    it('refuses an MFA key shared with a JWT secret', () => {
      // Rotating a JWT secret is routine; rotating this one strands every
      // enrolled authenticator. Sharing them would couple the two.
      expect(() =>
        parseEnv({ ...production, MFA_ENCRYPTION_KEY: production.JWT_ACCESS_SECRET }),
      ).toThrow(/MFA_ENCRYPTION_KEY must differ/);
    });

    it('refuses the sandbox payment adapter with payments switched on', () => {
      // The one mistake that would take real money through a fake provider.
      expect(() =>
        parseEnv({ ...production, PAYMENT_PROVIDER: 'sandbox', FEATURE_PAYMENTS: 'true' }),
      ).toThrow(/sandbox payment adapter/);
    });

    it('refuses taking payments in production before [GATE-PSP] closes (PAY-003)', () => {
      expect(() =>
        parseEnv({
          ...production,
          FEATURE_PAYMENTS: 'true',
          PAYMENT_WEBHOOK_SECRET: 'w'.repeat(40),
        }),
      ).toThrow(/FEATURE_PAYMENTS must never be enabled in production before \[GATE-PSP\]/);
    });

    it('refuses a placeholder webhook secret with payments on, and says so alongside (PAY-014)', () => {
      expect(() => parseEnv({ ...production, FEATURE_PAYMENTS: 'true' })).toThrow(
        /PAYMENT_WEBHOOK_SECRET is a placeholder/,
      );
      expect(() =>
        parseEnv({
          ...production,
          FEATURE_PAYMENTS: 'true',
          PAYMENT_WEBHOOK_SECRET: 'replace-me-1234567',
        }),
      ).toThrow(/PAYMENT_WEBHOOK_SECRET is a placeholder/);
    });

    it('refuses guest payments in production: guests reserve for free (ADR-0010)', () => {
      expect(() => parseEnv({ ...production, FEATURE_GUEST_PAYMENTS: 'true' })).toThrow(
        /FEATURE_GUEST_PAYMENTS must never be enabled in production/,
      );
    });

    it('refuses live tracking in production until its impact assessment is signed off (TRK-042)', () => {
      expect(() => parseEnv({ ...production, FEATURE_LIVE_TRACKING: 'true' })).toThrow(
        /FEATURE_LIVE_TRACKING must never be enabled in production/,
      );
    });

    it('refuses third-party ad tracking in production until a privacy assessment clears it (ADS-019)', () => {
      expect(() => parseEnv({ ...production, FEATURE_THIRD_PARTY_AD_TRACKING: 'true' })).toThrow(
        /FEATURE_THIRD_PARTY_AD_TRACKING must never be enabled in production/,
      );
      expect(parseEnv(production).FEATURE_THIRD_PARTY_AD_TRACKING).toBe(false);
    });

    it('refuses the partner feed and channel sync in production until a partner agreement clears them (PRT-023, ADR-0008)', () => {
      expect(() => parseEnv({ ...production, FEATURE_PARTNER_FEED: 'true' })).toThrow(
        /FEATURE_PARTNER_FEED must never be enabled in production/,
      );
      expect(() => parseEnv({ ...production, FEATURE_CHANNEL_SYNC: 'true' })).toThrow(
        /FEATURE_CHANNEL_SYNC must never be enabled in production/,
      );
      expect(parseEnv(production).FEATURE_PARTNER_FEED).toBe(false);
      expect(parseEnv(production).FEATURE_CHANNEL_SYNC).toBe(false);
    });

    it('refuses referral tracking in production until a privacy assessment clears it, and a placeholder signing secret whenever it is on (PRT-016, PRT-020)', () => {
      expect(() => parseEnv({ ...production, FEATURE_REFERRAL_TRACKING: 'true' })).toThrow(
        /FEATURE_REFERRAL_TRACKING must never be enabled in production/,
      );
      expect(() => parseEnv({ ...production, FEATURE_REFERRAL_TRACKING: 'true' })).toThrow(
        /REFERRAL_SIGNING_SECRET is a placeholder/,
      );
      expect(() =>
        parseEnv({
          ...production,
          FEATURE_REFERRAL_TRACKING: 'true',
          REFERRAL_SIGNING_SECRET: 'replace-me-with-a-fourth-48-byte-random-string',
        }),
      ).toThrow(/REFERRAL_SIGNING_SECRET is a placeholder/);
      expect(parseEnv(production).FEATURE_REFERRAL_TRACKING).toBe(false);
    });

    it('bounds the referral window and the signing secret (PRT-016, PRT-017)', () => {
      expect(() => parseEnv({ ...MINIMUM, REFERRAL_ATTRIBUTION_DAYS: '91' })).toThrow();
      expect(() => parseEnv({ ...MINIMUM, REFERRAL_ATTRIBUTION_DAYS: '0' })).toThrow();
      expect(() => parseEnv({ ...MINIMUM, REFERRAL_SIGNING_SECRET: 'short' })).toThrow();
      expect(
        parseEnv({ ...MINIMUM, REFERRAL_ATTRIBUTION_DAYS: '90' }).REFERRAL_ATTRIBUTION_DAYS,
      ).toBe(90);
    });

    it('refuses placeholder offer wording in production (LEAD-018)', () => {
      expect(() =>
        parseEnv({ ...production, OFFER_ACCEPTANCE_NOTICE_VERSION: 'placeholder-2026-12' }),
      ).toThrow(/placeholder wording/);
      // Left unset, production falls back to the placeholder, and is refused.
      const { OFFER_ACCEPTANCE_NOTICE_VERSION: _reviewed, ...unset } = production;
      expect(() => parseEnv(unset)).toThrow(/OFFER_ACCEPTANCE_NOTICE_VERSION/);
    });

    it('refuses a placeholder storefront content standard in production (ADS-006)', () => {
      expect(() =>
        parseEnv({ ...production, STOREFRONT_CONTENT_STANDARD_VERSION: 'placeholder-2026-12' }),
      ).toThrow(/STOREFRONT_CONTENT_STANDARD_VERSION names placeholder wording/);
      // Left unset, production falls back to the placeholder, and is refused.
      const { STOREFRONT_CONTENT_STANDARD_VERSION: _reviewed, ...unset } = production;
      expect(() => parseEnv(unset)).toThrow(/STOREFRONT_CONTENT_STANDARD_VERSION/);
    });

    it('refuses the signature-only malware scanner in production', () => {
      expect(() => parseEnv({ ...production, MALWARE_SCANNER: 'signature_fake' })).toThrow(
        /signature_fake/,
      );
    });

    it('allows those same settings outside production', () => {
      expect(() =>
        parseEnv({
          ...MINIMUM,
          LOG_PRETTY: 'true',
          SWAGGER_ENABLED: 'true',
          FEATURE_LIVE_TRACKING: 'true',
          FEATURE_GUEST_PAYMENTS: 'true',
          FEATURE_THIRD_PARTY_AD_TRACKING: 'true',
          FEATURE_PARTNER_FEED: 'true',
          FEATURE_CHANNEL_SYNC: 'true',
          FEATURE_REFERRAL_TRACKING: 'true',
          MALWARE_SCANNER: 'signature_fake',
          OFFER_ACCEPTANCE_NOTICE_VERSION: 'placeholder-2026-12',
          STOREFRONT_CONTENT_STANDARD_VERSION: 'placeholder-2026-12',
        }),
      ).not.toThrow();
    });
  });
});
