import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import {
  AdminFeatureFlagsController,
  AdminSettingChangesController,
  AdminSettingsController,
} from './api/settings.controller';
import { ListFeatureFlagsUseCase } from './application/feature-flags';
import { PlatformSettings } from './application/platform-settings';
import {
  ApproveSettingChangeUseCase,
  GetSettingUseCase,
  ListSettingChangesUseCase,
  ListSettingsUseCase,
  RefuseSettingChangeUseCase,
  RequestSettingChangeUseCase,
} from './application/setting-changes';

/**
 * Settings and feature switches. ADM-028 to ADM-032.
 *
 * It reads audit and authorization alone, so every module that reads a
 * setting can import it without a cycle.
 */
@Module({
  imports: [AuditModule, AuthorizationModule],
  controllers: [
    AdminSettingsController,
    AdminSettingChangesController,
    AdminFeatureFlagsController,
  ],
  providers: [
    PlatformSettings,
    ListSettingsUseCase,
    GetSettingUseCase,
    ListSettingChangesUseCase,
    RequestSettingChangeUseCase,
    ApproveSettingChangeUseCase,
    RefuseSettingChangeUseCase,
    ListFeatureFlagsUseCase,
  ],
  exports: [PlatformSettings],
})
export class SettingsModule {}
