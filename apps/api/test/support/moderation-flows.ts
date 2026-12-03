import {
  ModeratedContentType,
  ModerationAction,
  ReportReason,
} from '@officialjwise/property-booking-contracts';
import { ReportContentUseCase } from '../../src/modules/moderation/application/report.use-case';
import {
  ClaimModerationFlagUseCase,
  DecideModerationFlagUseCase,
} from '../../src/modules/moderation/application/queue.use-cases';
import { ModerationTables } from '../../src/modules/moderation/infrastructure/moderation-tables';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import type { ApplicationHarness } from './identity-harness';
import type { Person } from './organization-flows';

/** Reports an organization's profile through the use-case. */
export async function reportProfile(
  harness: ApplicationHarness,
  reporter: Person,
  organizationId: string,
  reason: ReportReason = ReportReason.Misleading,
  details?: string,
): Promise<void> {
  await harness.moduleRef.get(ReportContentUseCase).execute(await reporter.subject(), {
    contentType: ModeratedContentType.Profile,
    contentId: organizationId,
    reason,
    ...(details ? { details } : {}),
  });
}

/** The open flag on an organization's profile, read past every scope. */
export async function openFlagOf(harness: ApplicationHarness, organizationId: string) {
  return ModerationTables.flags.findOne(
    harness.dataSource.manager,
    OrganizationScope.forSystem('scheduled-sweep'),
    { contentType: ModeratedContentType.Profile, contentId: organizationId, status: 'open' },
  );
}

/**
 * A profile reported, claimed and taken down by `moderator`. Returns the
 * flag and the decision.
 */
export async function takenDownProfile(
  harness: ApplicationHarness,
  reporter: Person,
  moderator: Person,
  organizationId: string,
  reason = 'Claims a licence it does not hold.',
): Promise<{ readonly flagId: string; readonly decisionId: string }> {
  await reportProfile(harness, reporter, organizationId, ReportReason.Fraud);
  const flag = (await openFlagOf(harness, organizationId))!;
  await harness.moduleRef
    .get(ClaimModerationFlagUseCase)
    .execute(await moderator.subject(), flag.id);
  const decision = await harness.moduleRef
    .get(DecideModerationFlagUseCase)
    .execute(await moderator.subject(), flag.id, { action: ModerationAction.TakeDown, reason });
  return { flagId: flag.id, decisionId: decision.id };
}
