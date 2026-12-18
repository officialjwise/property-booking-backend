import {
  FeatureFlag,
  SettingCategory,
  SettingKey,
  SettingKind,
} from '@officialjwise/property-booking-contracts';
import { buildAppConfig } from '@/config/app-config';
import { EnvironmentValidationError, parseEnv } from '@/config/env.schema';
import {
  FEATURE_FLAGS,
  needsSecondPerson,
  SETTINGS,
  settingDefinition,
  SWITCH_KEYS,
} from './catalogue';

const MINIMUM = {
  DATABASE_URL: 'postgresql://user@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  MFA_ENCRYPTION_KEY: 'm'.repeat(32),
} satisfies NodeJS.ProcessEnv;

const PRODUCTION = {
  ...MINIMUM,
  NODE_ENV: 'production',
  DATABASE_SSL: 'true',
  LOG_PRETTY: 'false',
  SWAGGER_ENABLED: 'false',
  OFFER_ACCEPTANCE_NOTICE_VERSION: 'counsel-2027-01',
  STOREFRONT_CONTENT_STANDARD_VERSION: 'counsel-2027-01',
} satisfies NodeJS.ProcessEnv;

/** The problems production reports with one more variable set, or none. */
function productionProblems(variable: string, value: string): readonly string[] {
  try {
    parseEnv({ ...PRODUCTION, [variable]: value });
    return [];
  } catch (error) {
    if (error instanceof EnvironmentValidationError) {
      return error.problems;
    }
    throw error;
  }
}

describe('the settings catalogue (ADM-028)', () => {
  it('defines every setting the contract names, once, and nothing else', () => {
    expect(SETTINGS.map((definition) => definition.key).sort()).toEqual(
      Object.values(SettingKey).sort(),
    );
    expect(new Set(SETTINGS.map((definition) => definition.key)).size).toBe(SETTINGS.length);
  });

  it('starts every number setting at its environment variable, inside its own range', () => {
    const config = buildAppConfig(parseEnv({ ...MINIMUM }));
    for (const definition of SETTINGS) {
      if (definition.kind !== SettingKind.Number) continue;
      const value = definition.environment(config);
      if (value === null) {
        expect(definition.nullable).toBe(true);
        continue;
      }
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(definition.minimum);
      expect(value).toBeLessThanOrEqual(definition.maximum);
    }
  });

  it('never lets a range go past what the environment itself refuses', () => {
    for (const definition of SETTINGS) {
      if (definition.kind !== SettingKind.Number) continue;
      expect(productionProblems(definition.variable, String(definition.minimum))).toEqual([]);
      expect(productionProblems(definition.variable, String(definition.maximum))).toEqual([]);
    }
  });

  it('keeps raw positions 24 hours at most, whatever is set (TRK-037)', () => {
    expect(settingDefinition(SettingKey.TrackingRawRetentionHours)).toMatchObject({
      maximum: 24,
      category: SettingCategory.Retention,
    });
  });

  it('asks a second administrator for every change to money, retention or legal compliance, and for no other (ADM-032)', () => {
    for (const definition of SETTINGS) {
      expect(needsSecondPerson(definition)).toBe(
        definition.category !== SettingCategory.Operations,
      );
    }
    expect(
      SETTINGS.filter((definition) => needsSecondPerson(definition)).map((d) => d.key),
    ).toEqual([
      SettingKey.SearchPromotedMaxPercent,
      SettingKey.SubscriptionBaselineStaffSeats,
      SettingKey.TrackingRawRetentionHours,
      SettingKey.ReferralTrackingSwitch,
      SettingKey.PartnerFeedSwitch,
      SettingKey.ChannelSyncSwitch,
    ]);
  });

  it('gives each switchable feature one switch, a legal compliance setting', () => {
    for (const [feature, key] of Object.entries(SWITCH_KEYS)) {
      expect(settingDefinition(key)).toMatchObject({
        kind: SettingKind.FeatureSwitch,
        feature,
        category: SettingCategory.LegalCompliance,
      });
    }
  });
});

describe('the feature flags (ADM-030, ADM-031)', () => {
  const variables = Object.keys(parseEnv({ ...MINIMUM })).filter((key) =>
    key.startsWith('FEATURE_'),
  );

  it('lists every FEATURE_ variable the environment reads, first-class, once', () => {
    expect(FEATURE_FLAGS.map((flag) => flag.variable).sort()).toEqual([...variables].sort());
    expect(FEATURE_FLAGS.map((flag) => flag.flag).sort()).toEqual(
      Object.values(FeatureFlag).sort(),
    );
  });

  it('defaults every one of them to off (ADM-030)', () => {
    const env = parseEnv({ ...MINIMUM });
    const config = buildAppConfig(env);
    for (const flag of FEATURE_FLAGS) {
      expect(env[flag.variable as keyof typeof env]).toBe(false);
      expect(flag.environment(config)).toBe(false);
    }
  });

  it('says production refuses a flag exactly when production refuses to start with it on (ADM-031)', () => {
    for (const flag of FEATURE_FLAGS) {
      const refused = productionProblems(flag.variable, 'true').some((problem) =>
        problem.startsWith(`${flag.variable}:`),
      );
      expect({ flag: flag.variable, refused }).toEqual({
        flag: flag.variable,
        refused: flag.refusedInProduction,
      });
    }
  });

  it('reads each flag from its own variable', () => {
    for (const flag of FEATURE_FLAGS) {
      const config = buildAppConfig(parseEnv({ ...MINIMUM, [flag.variable]: 'true' }));
      expect(flag.environment(config)).toBe(true);
      for (const other of FEATURE_FLAGS.filter((candidate) => candidate !== flag)) {
        expect(other.environment(config)).toBe(false);
      }
    }
  });

  it('gives a runtime switch to the gated features that can stop without a deployment, and to no other', () => {
    expect(
      FEATURE_FLAGS.filter((flag) => flag.switchable !== null).map((flag) => flag.variable),
    ).toEqual(['FEATURE_PARTNER_FEED', 'FEATURE_CHANNEL_SYNC', 'FEATURE_REFERRAL_TRACKING']);
  });
});
