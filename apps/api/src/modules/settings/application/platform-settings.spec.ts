import { buildAppConfig, type AppConfig } from '@/config/app-config';
import { parseEnv } from '@/config/env.schema';
import type { DataSource } from 'typeorm';
import type { SwitchableFeature } from './catalogue';
import { PlatformSettings } from './platform-settings';

const MINIMUM = {
  DATABASE_URL: 'postgresql://user@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  MFA_ENCRYPTION_KEY: 'm'.repeat(32),
} satisfies NodeJS.ProcessEnv;

const FEATURES: readonly SwitchableFeature[] = ['referralTracking', 'partnerFeed', 'channelSync'];

/** A data source whose one query answers with the given rows, counting each call. */
function storedRows(rows: readonly object[]): { dataSource: DataSource; calls: () => number } {
  let calls = 0;
  const manager = {
    query: (): Promise<readonly object[]> => {
      calls += 1;
      return Promise.resolve(rows);
    },
  };
  return { dataSource: { manager } as unknown as DataSource, calls: () => calls };
}

function configWith(on: boolean): AppConfig {
  const config = buildAppConfig(parseEnv({ ...MINIMUM }));
  return {
    ...config,
    features: {
      ...config.features,
      referralTracking: on,
      partnerFeed: on,
      channelSync: on,
    },
  };
}

const applied = (value: boolean | null, followsEnvironment: boolean) => ({
  id: '11111111-1111-4111-8111-111111111111',
  setting_key: 'features.partner_feed',
  value,
  follows_environment: followsEnvironment,
  version: 1,
  decided_by: '22222222-2222-4222-8222-222222222222',
  decided_at: new Date('2026-06-01T12:00:00.000Z'),
});

/**
 * ADM-030 and the product owner's condition: a feature switch read at
 * runtime never turns on anything the environment has off, which is
 * everything production refuses at boot. The environment is asked first,
 * and nothing stored is read when it says no.
 */
describe('a runtime feature switch', () => {
  it.each(FEATURES)(
    'never turns %s on when the environment has it off, whatever is stored, and reads nothing',
    async (feature) => {
      for (const row of [applied(true, false), applied(null, true), applied(false, false)]) {
        const store = storedRows([row]);
        const settings = new PlatformSettings(store.dataSource, configWith(false));
        expect(await settings.featureOn(feature)).toBe(false);
        expect(store.calls()).toBe(0);
      }
    },
  );

  it.each(FEATURES)('turns %s off when the environment has it on', async (feature) => {
    const store = storedRows([applied(false, false)]);
    expect(await new PlatformSettings(store.dataSource, configWith(true)).featureOn(feature)).toBe(
      false,
    );
    expect(store.calls()).toBe(1);
  });

  it.each(FEATURES)(
    'leaves %s on with no change, or after following the environment again',
    async (feature) => {
      for (const rows of [[], [applied(null, true)]]) {
        const store = storedRows(rows);
        const settings = new PlatformSettings(store.dataSource, configWith(true));
        expect(await settings.featureOn(feature)).toBe(true);
      }
    },
  );
});

describe('a number setting', () => {
  it('is the environment’s until a change is applied, the change’s after, and the environment’s again when it follows it', async () => {
    const config = configWith(false);
    const row = (value: number | null, followsEnvironment: boolean) => ({
      ...applied(null, followsEnvironment),
      setting_key: 'reservations.response_hours',
      value,
    });
    const read = (rows: readonly object[]) =>
      new PlatformSettings(storedRows(rows).dataSource, config).wholeNumber(
        'reservations.response_hours',
      );
    expect(await read([])).toBe(24);
    expect(await read([row(6, false)])).toBe(6);
    expect(await read([row(null, true)])).toBe(24);
  });

  it('takes no limit for the baseline staff seats when the change says so', async () => {
    const config = {
      ...configWith(false),
      fees: { ...configWith(false).fees, baselineStaffSeats: 5 },
    };
    const row = {
      ...applied(null, false),
      setting_key: 'subscriptions.baseline_staff_seats',
      value: null,
    };
    expect(await new PlatformSettings(storedRows([]).dataSource, config).baselineStaffSeats()).toBe(
      5,
    );
    expect(
      await new PlatformSettings(storedRows([row]).dataSource, config).baselineStaffSeats(),
    ).toBeNull();
  });
});
