import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OutboxModule } from '@/modules/outbox/public';
import {
  ContentReportsController,
  ModerationAppealsController,
  ModerationDecisionsController,
  ModerationFlagsController,
  ModerationQueueController,
  ModerationTakedownsController,
  OrganizationModerationDecisionsController,
} from './api/moderation.controller';
import {
  AppealModerationDecisionUseCase,
  DecideModerationAppealUseCase,
  ListOrganizationModerationDecisionsUseCase,
  ModerationAppealQueueUseCase,
} from './application/appeal.use-cases';
import { ModeratedContentRegistry } from './application/moderation-support';
import { TakedownHooks } from './application/takedown-hooks';
import { ModerationQueries } from './application/moderation-queries';
import {
  ClaimModerationFlagUseCase,
  DecideModerationFlagUseCase,
  GetModerationFlagUseCase,
  ModerationQueueUseCase,
  ReleaseModerationClaimUseCase,
} from './application/queue.use-cases';
import { ReportContentUseCase } from './application/report.use-case';
import { TakeDownContentUseCase } from './application/takedown.use-case';

/**
 * Moderation: reports, the moderators' queue, decisions, take-downs and
 * appeals. TRU-026 to TRU-033, ADM-006 to ADM-011. It imports none of the
 * modules whose content it moderates: they register resolvers in
 * `ModeratedContentRegistry`, read `ModerationQueries` before they serve,
 * and react to its events.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, OutboxModule],
  controllers: [
    ContentReportsController,
    ModerationQueueController,
    ModerationFlagsController,
    ModerationDecisionsController,
    ModerationTakedownsController,
    ModerationAppealsController,
    OrganizationModerationDecisionsController,
  ],
  providers: [
    ModeratedContentRegistry,
    TakedownHooks,
    ModerationQueries,
    ReportContentUseCase,
    ModerationQueueUseCase,
    GetModerationFlagUseCase,
    ClaimModerationFlagUseCase,
    ReleaseModerationClaimUseCase,
    DecideModerationFlagUseCase,
    TakeDownContentUseCase,
    ListOrganizationModerationDecisionsUseCase,
    AppealModerationDecisionUseCase,
    ModerationAppealQueueUseCase,
    DecideModerationAppealUseCase,
  ],
  exports: [ModeratedContentRegistry, ModerationQueries, TakedownHooks],
})
export class ModerationModule {}
