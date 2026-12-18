import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { SettingKey, SettingValue } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { settingDefinition, SWITCH_KEYS, type SwitchableFeature } from './catalogue';

/** A setting's latest applied change: the one in force. */
export interface AppliedSetting {
  readonly id: string;
  readonly value: SettingValue;
  readonly followsEnvironment: boolean;
  readonly version: number;
  readonly decidedBy: string;
  readonly decidedAt: Date;
}

interface AppliedRow {
  readonly id: string;
  readonly setting_key: SettingKey;
  readonly value: SettingValue;
  readonly follows_environment: boolean;
  readonly version: number;
  readonly decided_by: string;
  readonly decided_at: Date;
}

const APPLIED_COLUMNS =
  'id, setting_key, value, follows_environment, version, decided_by, decided_at';

function applied(row: AppliedRow): AppliedSetting {
  return {
    id: row.id,
    value: row.value,
    followsEnvironment: row.follows_environment,
    version: row.version,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
  };
}

/** The whole-number settings that always have a value. */
export type WholeNumberSettingKey =
  | 'reservations.response_hours'
  | 'bookings.hold_ttl_seconds'
  | 'bookings.hold_limit_per_guest'
  | 'leads.first_response_minutes'
  | 'search.promoted_max_percent'
  | 'tracking.raw_retention_hours';

/**
 * What a setting is now (ADM-028). Read at every use and never cached, so a
 * change is in force on every node from the next read after it commits: the
 * same rule as entitlements (ADS-021). One indexed row per read.
 *
 * A feature is on only while its environment variable turns it on and no
 * switch has turned it off. The environment is asked first, and a feature it
 * has off is off without reading anything else, so nothing stored can turn
 * on a feature production refused at boot.
 */
@Injectable()
export class PlatformSettings {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** A whole-number setting's value now: its latest applied change, or the environment's. */
  async wholeNumber(key: WholeNumberSettingKey, manager?: EntityManager): Promise<number> {
    const value = await this.number(key, manager);
    if (value === null) {
      throw new Error(`Setting ${key} has no value`);
    }
    return value;
  }

  /** The staff seats an organization holds with no subscription: `null` is no limit. */
  baselineStaffSeats(manager?: EntityManager): Promise<number | null> {
    return this.number('subscriptions.baseline_staff_seats', manager);
  }

  /** Whether a feature is on now: on in the environment, and not switched off. */
  async featureOn(feature: SwitchableFeature, manager?: EntityManager): Promise<boolean> {
    if (!this.config.features[feature]) {
      return false;
    }
    const current = await this.applied(SWITCH_KEYS[feature], manager);
    return current?.value !== false;
  }

  /** The latest applied change to a setting, or `null` while it has none. */
  async applied(key: SettingKey, manager?: EntityManager): Promise<AppliedSetting | null> {
    const [row] = await (manager ?? this.dataSource.manager).query<AppliedRow[]>(
      `SELECT ${APPLIED_COLUMNS}
         FROM setting_changes
        WHERE setting_key = $1 AND state = 'applied'
        ORDER BY version DESC
        LIMIT 1`,
      [key],
    );
    return row ? applied(row) : null;
  }

  /** The latest applied change to every setting that has one. */
  async everyApplied(manager?: EntityManager): Promise<ReadonlyMap<SettingKey, AppliedSetting>> {
    const rows = await (manager ?? this.dataSource.manager).query<AppliedRow[]>(
      `SELECT DISTINCT ON (setting_key) ${APPLIED_COLUMNS}
         FROM setting_changes
        WHERE state = 'applied'
        ORDER BY setting_key, version DESC`,
    );
    return new Map(rows.map((row) => [row.setting_key, applied(row)]));
  }

  private async number(key: SettingKey, manager?: EntityManager): Promise<number | null> {
    const definition = settingDefinition(key);
    if (definition?.kind !== 'number') {
      throw new Error(`Setting ${key} is not a number`);
    }
    const current = await this.applied(key, manager);
    if (current === null || current.followsEnvironment) {
      return definition.environment(this.config);
    }
    return typeof current.value === 'number' ? current.value : null;
  }
}
