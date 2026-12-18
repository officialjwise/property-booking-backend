import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformRole,
  asIsoDateTime,
  type AppealView,
  type ContentReportReceipt,
  type CursorPage,
  type ModerationDecisionView,
  type ModerationFlagDetailView,
  type ModerationFlagView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  AppealModerationDecisionUseCase,
  DecideModerationAppealUseCase,
  ListOrganizationModerationDecisionsUseCase,
  ModerationAppealQueueUseCase,
} from '../application/appeal.use-cases';
import {
  ClaimModerationFlagUseCase,
  DecideModerationFlagUseCase,
  GetModerationFlagUseCase,
  ModerationQueueUseCase,
  ReleaseModerationClaimUseCase,
} from '../application/queue.use-cases';
import { ReportContentUseCase } from '../application/report.use-case';
import { TakeDownContentUseCase } from '../application/takedown.use-case';
import {
  AppealDecisionRequestDto,
  AppealRequestDto,
  AppealViewDto,
  ContentReportReceiptDto,
  ContentReportRequestDto,
  DirectTakedownRequestDto,
  ModerationDecisionPageDto,
  ModerationDecisionRequestDto,
  ModerationDecisionViewDto,
  ModerationFlagDetailViewDto,
  ModerationFlagPageDto,
  ModerationFlagViewDto,
} from './moderation.dto';
import { presentAppeal, presentDecision, presentFlag, presentFlagDetail } from './presenters';

const MODERATORS_ONLY = [
  403,
  'FORBIDDEN unless a moderator; MFA_ENROLMENT_REQUIRED when the role is held in a password-only session',
] as const;

/** Reports of published content. TRU-026. */
@ApiTags('Moderation')
@ApiSession()
@Controller('content-reports')
export class ContentReportsController {
  constructor(private readonly report: ReportContentUseCase) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Report published content',
    description:
      'Anyone signed in. Reports of one item collect on one flag in the moderators’ queue, ranked by the most ' +
      'severe reason. The reporter learns only that it was received, and the content’s organization never ' +
      'learns who reported it. Repeating a report of an item still waiting changes nothing.',
  })
  @ApiCreatedResponse({ type: ContentReportReceiptDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating'],
    [404, 'No such published content, or already taken down'],
    [422, 'VALIDATION_FAILED'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: ContentReportRequestDto,
  ): Promise<ContentReportReceipt> {
    const { receivedAt } = await this.report.execute(subject, {
      contentType: body.contentType,
      contentId: body.contentId,
      reason: body.reason,
      ...(body.details ? { details: body.details } : {}),
    });
    return { status: 'received', receivedAt: asIsoDateTime(receivedAt) };
  }
}

/** The moderators' queue. ADM-006, TRU-027. */
@ApiTags('Moderation')
@ApiSession()
@Controller('moderation-queue')
export class ModerationQueueController {
  constructor(private readonly queue: ModerationQueueUseCase) {}

  @Get()
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Flags waiting for a moderator',
    description:
      'Most severe first, then oldest first, without those another moderator holds. Cursor paginated.',
  })
  @ApiOkResponse({ type: ModerationFlagPageDto })
  @ApiErrors(MODERATORS_ONLY, [422, 'Invalid cursor or limit'])
  async waiting(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ModerationFlagView>> {
    const page = await this.queue.execute(subject, query);
    return { items: page.items.map(presentFlag), pageInfo: { ...page.pageInfo } };
  }
}

/** Working a flag: read, claim, release, decide. TRU-028, ADM-007 to ADM-011. */
@ApiTags('Moderation')
@ApiSession()
@Controller('moderation-flags')
export class ModerationFlagsController {
  constructor(
    private readonly getFlag: GetModerationFlagUseCase,
    private readonly claimFlag: ClaimModerationFlagUseCase,
    private readonly releaseClaim: ReleaseModerationClaimUseCase,
    private readonly decideFlag: DecideModerationFlagUseCase,
  ) {}

  @Get(':flagId')
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'A flag and what was reported',
    description: 'Moderators. The latest fifty reports: reason, details and time, never who.',
  })
  @ApiOkResponse({ type: ModerationFlagDetailViewDto })
  @ApiErrors(MODERATORS_ONLY, [404, 'No such flag'], [422, 'flagId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('flagId', uuidParam('flagId')) flagId: string,
  ): Promise<ModerationFlagDetailView> {
    return presentFlagDetail(await this.getFlag.execute(subject, flagId));
  }

  @Post(':flagId/claims')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Claim a flag to work it',
    description:
      'Moderators. Exclusive for thirty minutes or until decided or released; of two moderators claiming at ' +
      'once, one gets it.',
  })
  @ApiCreatedResponse({ type: ModerationFlagViewDto })
  @ApiErrors(
    MODERATORS_ONLY,
    [404, 'No such flag'],
    [409, 'QUEUE_ITEM_CLAIMED; CONFLICT when it is no longer open'],
    [422, 'flagId is not a UUID'],
  )
  async claim(
    @CurrentUser() subject: UserSubject,
    @Param('flagId', uuidParam('flagId')) flagId: string,
  ): Promise<ModerationFlagView> {
    return presentFlag(await this.claimFlag.execute(subject, flagId));
  }

  @Delete(':flagId/claims/current')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(PlatformRole.Moderator)
  @ApiOperation({ summary: 'Release your claim', description: 'The flag returns to the queue.' })
  @ApiNoContentResponse()
  @ApiErrors(
    MODERATORS_ONLY,
    [404, 'No such flag'],
    [409, 'QUEUE_ITEM_CLAIMED: you do not hold it'],
    [422, 'flagId is not a UUID'],
  )
  async release(
    @CurrentUser() subject: UserSubject,
    @Param('flagId', uuidParam('flagId')) flagId: string,
  ): Promise<void> {
    await this.releaseClaim.execute(subject, flagId);
  }

  @Post(':flagId/decisions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Decide a flag',
    description:
      'The moderator holding it only: dismiss it, or take the content down, with a reason. A take-down is ' +
      'unavailable to every public surface the moment it is made, and the organization is told why; its ' +
      'administrators may appeal once.',
  })
  @ApiCreatedResponse({ type: ModerationDecisionViewDto })
  @ApiErrors(
    MODERATORS_ONLY,
    [404, 'No such flag'],
    [409, 'QUEUE_ITEM_CLAIMED; CONFLICT when you do not hold the open flag'],
    [422, 'VALIDATION_FAILED'],
  )
  async decide(
    @CurrentUser() subject: UserSubject,
    @Param('flagId', uuidParam('flagId')) flagId: string,
    @Body() body: ModerationDecisionRequestDto,
  ): Promise<ModerationDecisionView> {
    const decision = await this.decideFlag.execute(subject, flagId, {
      action: body.action,
      reason: body.reason,
    });
    return presentDecision({ decision, appeal: null });
  }
}

/** Taking content down without a report. ADM-019. */
@ApiTags('Moderation')
@ApiSession()
@Controller('moderation-takedowns')
export class ModerationTakedownsController {
  constructor(private readonly takeDown: TakeDownContentUseCase) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Moderator, PlatformRole.Administrator)
  @ApiOperation({
    summary: 'Take content down at once',
    description:
      'ADM-019: a moderator or a platform administrator withdraws published content, a listing for one, ' +
      'without waiting for a report, with a category and a reason. It is unavailable to every public surface ' +
      'the moment this answers, a listing is withdrawn, and the organization is told the category and the ' +
      'reason (ADM-022). Its administrators may appeal once, at `POST /moderation-decisions/{decisionId}/appeals`, ' +
      'to a moderator other than whoever took it down; overturned, it is restored (ADM-023). An open report of ' +
      'the same content is decided by this.',
  })
  @ApiCreatedResponse({ type: ModerationDecisionViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN unless a moderator or a platform administrator, or while impersonating; MFA_ENROLMENT_REQUIRED when the role is held in a password-only session',
    ],
    [404, 'No such content, or nobody outside its organization can see it'],
    [409, 'Already taken down'],
    [422, 'VALIDATION_FAILED'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: DirectTakedownRequestDto,
  ): Promise<ModerationDecisionView> {
    const decision = await this.takeDown.execute(subject, {
      contentType: body.contentType,
      contentId: body.contentId,
      reasonCode: body.reasonCode,
      reason: body.reason,
    });
    return presentDecision({ decision, appeal: null });
  }
}

/** Appealing a decision. TRU-030. */
@ApiTags('Moderation')
@ApiSession()
@Controller('moderation-decisions')
export class ModerationDecisionsController {
  constructor(private readonly appealDecision: AppealModerationDecisionUseCase) {}

  @Post(':decisionId/appeals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Appeal a take-down',
    description:
      'Administrators of the organization whose content was taken down. Once per decision; a moderator ' +
      'other than the one who made it decides.',
  })
  @ApiCreatedResponse({ type: AppealViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member, but not an administrator, or while impersonating'],
    [404, 'No such decision, or not about your organization’s content'],
    [409, 'APPEAL_NOT_PERMITTED: already appealed, or not a take-down'],
    [422, 'VALIDATION_FAILED'],
  )
  async appeal(
    @CurrentUser() subject: UserSubject,
    @Param('decisionId', uuidParam('decisionId')) decisionId: string,
    @Body() body: AppealRequestDto,
  ): Promise<AppealView> {
    return presentAppeal(await this.appealDecision.execute(subject, decisionId, body.statement));
  }
}

/** Deciding appeals. TRU-030, TRU-031. */
@ApiTags('Moderation')
@ApiSession()
@Controller('moderation-appeals')
export class ModerationAppealsController {
  constructor(
    private readonly queue: ModerationAppealQueueUseCase,
    private readonly decideAppeal: DecideModerationAppealUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Appeals waiting for a moderator',
    description:
      'Oldest first, each with the decision appealed, without those you decided: you may not decide them.',
  })
  @ApiOkResponse({ type: ModerationDecisionPageDto })
  @ApiErrors(MODERATORS_ONLY, [422, 'Invalid cursor or limit'])
  async waiting(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ModerationDecisionView>> {
    const page = await this.queue.execute(subject, query);
    return { items: page.items.map(presentDecision), pageInfo: { ...page.pageInfo } };
  }

  @Post(':appealId/decisions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Decide an appeal',
    description:
      'A moderator other than the one who made the decision: uphold it, and the content stays down, or ' +
      'overturn it, and the content is restored at once. The organization is told either way, with the reason.',
  })
  @ApiCreatedResponse({ type: ModerationDecisionViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN unless a moderator who did not make the decision; MFA_ENROLMENT_REQUIRED in a password-only session',
    ],
    [404, 'No such appeal'],
    [409, 'APPEAL_NOT_PERMITTED: already decided'],
    [422, 'VALIDATION_FAILED'],
  )
  async decide(
    @CurrentUser() subject: UserSubject,
    @Param('appealId', uuidParam('appealId')) appealId: string,
    @Body() body: AppealDecisionRequestDto,
  ): Promise<ModerationDecisionView> {
    return presentDecision(
      await this.decideAppeal.execute(subject, appealId, {
        outcome: body.outcome,
        reason: body.reason,
      }),
    );
  }
}

/** What was decided about an organization's content. TRU-029. */
@ApiTags('Moderation')
@ApiSession()
@Controller('organizations/:organizationId/moderation-decisions')
export class OrganizationModerationDecisionsController {
  constructor(private readonly listDecisions: ListOrganizationModerationDecisionsUseCase) {}

  @Get()
  @ApiOperation({
    summary: 'Moderation decisions about the organization’s content',
    description:
      'Its members, and moderators. What was taken down or restored and why, with any appeal; never who ' +
      'reported it. Newest first, cursor paginated.',
  })
  @ApiOkResponse({ type: ModerationDecisionPageDto })
  @ApiErrors(
    [404, 'No such organization, or not one you belong to'],
    [422, 'organizationId is not a UUID, or an invalid cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ModerationDecisionView>> {
    const page = await this.listDecisions.execute(subject, organizationId, query);
    return { items: page.items.map(presentDecision), pageInfo: { ...page.pageInfo } };
  }
}
