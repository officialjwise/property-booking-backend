import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformRole,
  SettingKey,
  type CursorPage,
  type FeatureFlagView,
  type SettingChangeView,
  type SettingView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentUser,
  RequireStepUp,
  Roles,
  type UserSubject,
} from '@/modules/authorization/public';
import { ListFeatureFlagsUseCase } from '../application/feature-flags';
import {
  ApproveSettingChangeUseCase,
  GetSettingUseCase,
  ListSettingChangesUseCase,
  ListSettingsUseCase,
  RefuseSettingChangeUseCase,
  RequestSettingChangeUseCase,
} from '../application/setting-changes';
import { presentFeatureFlag, presentSetting, presentSettingChange } from './presenters';
import {
  FeatureFlagPageDto,
  SettingChangeDecisionRequestDto,
  SettingChangePageDto,
  SettingChangeRequestDto,
  SettingChangesQueryDto,
  SettingChangeViewDto,
  SettingHistoryQueryDto,
  SettingPageDto,
  SettingViewDto,
} from './settings.dto';
import { CursorPageQueryDto } from '@/common/pagination/cursor';

const ADMIN_REFUSALS = [
  403,
  'FORBIDDEN without the administrator role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

const KEY_PARAM = { name: 'key', enum: Object.values(SettingKey) } as const;

/**
 * Settings changed without a deployment (ADM-028, ADM-029, ADM-032).
 * Administrators.
 */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/settings')
export class AdminSettingsController {
  constructor(
    private readonly listSettings: ListSettingsUseCase,
    private readonly getSetting: GetSettingUseCase,
    private readonly listChanges: ListSettingChangesUseCase,
    private readonly requestChange: RequestSettingChangeUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Settings',
    description:
      'ADM-028. Every setting the platform reads at runtime, with the environment’s value, the value in force, ' +
      'its version, who changed it last, and any change waiting for a second administrator.',
  })
  @ApiOkResponse({ type: SettingPageDto })
  @ApiErrors(ADMIN_REFUSALS, [422, 'A bad cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<SettingView>> {
    const page = await this.listSettings.execute(subject, query);
    return { items: page.items.map(presentSetting), pageInfo: { ...page.pageInfo } };
  }

  @Get(':key')
  @Roles(PlatformRole.Administrator)
  @ApiOperation({ summary: 'A setting', description: 'ADM-028. One setting, as it stands.' })
  @ApiParam(KEY_PARAM)
  @ApiOkResponse({ type: SettingViewDto })
  @ApiErrors(ADMIN_REFUSALS, [404, 'No such setting'])
  async get(@CurrentUser() subject: UserSubject, @Param('key') key: string): Promise<SettingView> {
    return presentSetting(await this.getSetting.execute(subject, key));
  }

  @Get(':key/changes')
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'A setting’s history',
    description: 'ADM-029. Every change to it, newest first: applied, waiting or refused.',
  })
  @ApiParam(KEY_PARAM)
  @ApiOkResponse({ type: SettingChangePageDto })
  @ApiErrors(ADMIN_REFUSALS, [404, 'No such setting'], [422, 'An unknown state, or a bad cursor'])
  async history(
    @CurrentUser() subject: UserSubject,
    @Param('key') key: string,
    @Query() query: SettingHistoryQueryDto,
  ): Promise<CursorPage<SettingChangeView>> {
    const page = await this.listChanges.execute(subject, { ...query, key: key as SettingKey });
    return { items: page.items.map(presentSettingChange), pageInfo: { ...page.pageInfo } };
  }

  @Post(':key/changes')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Change a setting',
    description:
      'ADM-028, ADM-029, ADM-032. Exactly one of `value`, `followEnvironment: true` or `restoresChangeId`, ' +
      'with a reason. An `operations` setting changes at once, as its next version. A `money`, `retention` or ' +
      '`legal_compliance` setting waits, `pending`, for a second administrator. A feature switch takes ' +
      '`value: false` alone: it turns its feature off and never on; only the environment turns one on. Read ' +
      'at every use, so a change is in force on every node from the next request.',
  })
  @ApiParam(KEY_PARAM)
  @ApiCreatedResponse({ type: SettingChangeViewDto })
  @ApiErrors(
    [403, `${ADMIN_REFUSALS[1]}; STEP_UP_REQUIRED without a fresh step-up`],
    [404, 'No such setting, or no such change of it to restore'],
    [
      409,
      'SETTING_CHANGE_PENDING while a change to it waits for a decision; CONFLICT to restore a change that was never applied',
    ],
    [
      422,
      'Not exactly one of value, followEnvironment and restoresChangeId; a value outside the setting’s range; a switch given anything but false; a missing reason',
    ],
  )
  async change(
    @CurrentUser() subject: UserSubject,
    @Param('key') key: string,
    @Body() body: SettingChangeRequestDto,
  ): Promise<SettingChangeView> {
    return presentSettingChange(await this.requestChange.execute(subject, key, body));
  }
}

/** Every change to every setting, and the second administrator's decisions (ADM-029, ADM-032). */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/setting-changes')
export class AdminSettingChangesController {
  constructor(
    private readonly listChanges: ListSettingChangesUseCase,
    private readonly approveChange: ApproveSettingChangeUseCase,
    private readonly refuseChange: RefuseSettingChangeUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Setting changes',
    description:
      'ADM-029. Newest first. `state=pending` is the second administrator’s queue. Administrators.',
  })
  @ApiOkResponse({ type: SettingChangePageDto })
  @ApiErrors(ADMIN_REFUSALS, [422, 'An unknown state or key, or a bad cursor'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: SettingChangesQueryDto,
  ): Promise<CursorPage<SettingChangeView>> {
    const page = await this.listChanges.execute(subject, query);
    return { items: page.items.map(presentSettingChange), pageInfo: { ...page.pageInfo } };
  }

  @Post(':changeId/approvals')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Apply a change someone else asked for',
    description:
      'ADM-032, the second person: an administrator who did not ask for it, with a fresh step-up. It becomes ' +
      'the setting’s next version, in force from now.',
  })
  @ApiParam({ name: 'changeId', format: 'uuid' })
  @ApiCreatedResponse({ type: SettingChangeViewDto })
  @ApiErrors(
    [
      403,
      `${ADMIN_REFUSALS[1]}; FORBIDDEN for the administrator who asked; STEP_UP_REQUIRED without a fresh step-up`,
    ],
    [404, 'No such change'],
    [409, 'Already applied or refused'],
    [422, 'changeId is not a UUID, or the reason is missing'],
  )
  async approve(
    @CurrentUser() subject: UserSubject,
    @Param('changeId', uuidParam('changeId')) changeId: string,
    @Body() body: SettingChangeDecisionRequestDto,
  ): Promise<SettingChangeView> {
    return presentSettingChange(await this.approveChange.execute(subject, changeId, body.reason));
  }

  @Post(':changeId/refusals')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Refuse or withdraw a change',
    description:
      'ADM-032. Any administrator, the one who asked included, which is withdrawing it. It never took effect, ' +
      'and stays in the record.',
  })
  @ApiParam({ name: 'changeId', format: 'uuid' })
  @ApiCreatedResponse({ type: SettingChangeViewDto })
  @ApiErrors(
    ADMIN_REFUSALS,
    [404, 'No such change'],
    [409, 'Already applied or refused'],
    [422, 'changeId is not a UUID, or the reason is missing'],
  )
  async refuse(
    @CurrentUser() subject: UserSubject,
    @Param('changeId', uuidParam('changeId')) changeId: string,
    @Body() body: SettingChangeDecisionRequestDto,
  ): Promise<SettingChangeView> {
    return presentSettingChange(await this.refuseChange.execute(subject, changeId, body.reason));
  }
}

/** Every `FEATURE_*` the API reads (ADM-030, ADM-031). */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/feature-flags')
export class AdminFeatureFlagsController {
  constructor(private readonly listFlags: ListFeatureFlagsUseCase) {}

  @Get()
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Feature flags',
    description:
      'ADM-030, ADM-031. Each flag, its gate, whether production refuses to start with it on, whether this ' +
      'deployment’s environment turns it on, and whether a switch has turned it off, by whom and when. A flag ' +
      'is on only while both say so: a switch never turns on what the environment has off.',
  })
  @ApiOkResponse({ type: FeatureFlagPageDto })
  @ApiErrors(ADMIN_REFUSALS, [422, 'A bad cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<FeatureFlagView>> {
    const page = await this.listFlags.execute(subject, query);
    return { items: page.items.map(presentFeatureFlag), pageInfo: { ...page.pageInfo } };
  }
}
