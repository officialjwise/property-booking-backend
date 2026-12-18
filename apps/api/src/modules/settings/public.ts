/**
 * The settings module's public surface. A module reads a setting through
 * `PlatformSettings`, at every use, and nothing else.
 */
export { SettingsModule } from './settings.module';
export { PlatformSettings, type WholeNumberSettingKey } from './application/platform-settings';
export type { SwitchableFeature } from './application/catalogue';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { SETTINGS_ENTITIES } from './infrastructure/settings.entities';
