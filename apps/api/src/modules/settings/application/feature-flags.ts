import { Inject, Injectable } from '@nestjs/common';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { FEATURE_FLAGS, SWITCH_KEYS, type FeatureFlagDefinition } from './catalogue';
import { PlatformSettings, type AppliedSetting } from './platform-settings';
import { listPage } from './setting-changes';

/** A feature flag as it stands, and the switch change in force on it, if any. */
export interface FeatureFlagRecord {
  readonly definition: FeatureFlagDefinition;
  readonly environmentEnabled: boolean;
  readonly switchChange: AppliedSetting | null;
  readonly enabled: boolean;
}

/**
 * `GET /admin/feature-flags`. ADM-030, ADM-031. Every `FEATURE_*` the API
 * reads: its gate, whether production refuses it at boot, whether this
 * deployment's environment turns it on, and whether a switch has turned it
 * off. A flag is on only while both say so. Administrators.
 */
@Injectable()
export class ListFeatureFlagsUseCase {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<FeatureFlagRecord>> {
    this.authorization.ensure(subject, Action.SettingRead, { type: 'platform_setting' });
    const page = listPage(
      FEATURE_FLAGS,
      (flag) => flag.flag,
      query,
      (flag) => flag,
    );
    const applied = await this.settings.everyApplied();
    return {
      items: page.items.map((definition) => {
        const environmentEnabled = definition.environment(this.config);
        const switchChange =
          definition.switchable === null
            ? null
            : (applied.get(SWITCH_KEYS[definition.switchable]) ?? null);
        return {
          definition,
          environmentEnabled,
          switchChange,
          enabled: environmentEnabled && switchChange?.value !== false,
        };
      }),
      pageInfo: page.pageInfo,
    };
  }
}
