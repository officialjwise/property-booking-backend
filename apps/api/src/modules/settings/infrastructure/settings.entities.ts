import { SettingChangeEntity } from './setting-change.entity';

/** Registered with the data source by name, never by glob. */
export const SETTINGS_ENTITIES = [SettingChangeEntity] as const;
