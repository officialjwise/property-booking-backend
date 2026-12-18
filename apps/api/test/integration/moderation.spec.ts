import type { Type } from '@nestjs/common';
import {
  AppealStatus,
  AuditAction,
  ErrorCode,
  FlagStatus,
  ModeratedContentType,
  ModerationAction,
  ModerationSeverity,
  OrganizationNoticeKind,
  OrganizationRole,
  PlatformRole,
  ReportReason,
  VerificationLevel,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import {
  AppealModerationDecisionUseCase,
  DecideModerationAppealUseCase,
  ListOrganizationModerationDecisionsUseCase,
  ModerationAppealQueueUseCase,
} from '../../src/modules/moderation/application/appeal.use-cases';
import { ModerationQueries } from '../../src/modules/moderation/application/moderation-queries';
import {
  ClaimModerationFlagUseCase,
  DecideModerationFlagUseCase,
  GetModerationFlagUseCase,
  ModerationQueueUseCase,
  ReleaseModerationClaimUseCase,
} from '../../src/modules/moderation/application/queue.use-cases';
import { ReportContentUseCase } from '../../src/modules/moderation/application/report.use-case';
import { ModerationTables } from '../../src/modules/moderation/infrastructure/moderation-tables';
import { presentDecision } from '../../src/modules/moderation/api/presenters';
import { presentPublicProfile } from '../../src/modules/organizations/api/presenters';
import { ListOrganizationNoticesUseCase } from '../../src/modules/organizations/application/notices/organization-notices';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { GetPublicOrganizationProfileUseCase } from '../../src/modules/organizations/application/organizations/public-profile.use-case';
import { OutboxEventEntity } from '../../src/modules/outbox/infrastructure/outbox-event.entity';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { openFlagOf, reportProfile, takenDownProfile } from '../support/moderation-flows';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import { verifyOrganization } from '../support/verification-flows';

const DAY_MS = 86_400_000;

/**
 * Moderation and trust signals, through the use-cases against the real
 * schema. TRU-022 to TRU-033, ADM-006 to ADM-011 for the moderation queue.
 */
describe('moderation and trust signals (TRU-022 to TRU-033)', () => {
  let harness: ApplicationHarness;
  let officer: Person;
  let moderator: Person;
  let otherModerator: Person;
  let founder: Person;
  let organizationId: string;
  let legalCaseId: string;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    officer = await staffPerson(harness, 'officer@platform.test', [
      PlatformRole.VerificationOfficer,
    ]);
    moderator = await staffPerson(harness, 'moderator@platform.test', [PlatformRole.Moderator]);
    otherModerator = await staffPerson(harness, 'second.moderator@platform.test', [
      PlatformRole.Moderator,
    ]);
    founder = await person(harness, 'founder@agency.test');
    organizationId = await createOrganization(harness, founder);
    legalCaseId = await verifyOrganization(harness, founder, officer, organizationId, 365);
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const manager = () => harness.dataSource.manager;
  const reporter = (name: string) => person(harness, `${name}@public.test`);
  const allFlags = () =>
    ModerationTables.flags.find(manager(), OrganizationScope.forSystem('scheduled-sweep'));
  const allReports = () =>
    ModerationTables.reports.find(manager(), OrganizationScope.forSystem('scheduled-sweep'));
  const events = (eventType: string) =>
    harness.dataSource.getRepository(OutboxEventEntity).findBy({ eventType });
  const audited = (action: string) =>
    harness.dataSource.getRepository(AuditEventEntity).countBy({ action });
  const isTakenDown = (id = organizationId) =>
    use(ModerationQueries).isTakenDown(manager(), ModeratedContentType.Profile, id);
  const publicProfile = (id = organizationId) =>
    use(GetPublicOrganizationProfileUseCase).execute(id);
  const notices = async (kind: OrganizationNoticeKind) =>
    (
      await use(ListOrganizationNoticesUseCase).execute(await founder.subject(), organizationId, {})
    ).items.filter((notice) => notice.kind === kind);

  /** Another active organization; its id, and its administrator through `administrators`. */
  const administrators = new Map<string, Person>();
  async function activeOrganization(email: string, displayName: string): Promise<string> {
    const administrator = await person(harness, email);
    const id = await createOrganization(harness, administrator, { displayName });
    await verifyOrganization(harness, administrator, officer, id, 365);
    administrators.set(id, administrator);
    return id;
  }

  async function claimed(by: Person, id = organizationId): Promise<string> {
    const flag = (await openFlagOf(harness, id))!;
    await use(ClaimModerationFlagUseCase).execute(await by.subject(), flag.id);
    return flag.id;
  }

  describe('reports and the queue (TRU-026, TRU-027, ADM-006)', () => {
    it('collects reports of one item on one flag, at its worst reason, one per person', async () => {
      const first = await reporter('first');
      const second = await reporter('second');

      await reportProfile(harness, first, organizationId, ReportReason.Spam);
      await reportProfile(harness, first, organizationId, ReportReason.Fraud, 'Again, louder.');
      expect(await allFlags()).toMatchObject([
        { severity: ModerationSeverity.Low, reportCount: 1, reasons: [ReportReason.Spam] },
      ]);

      await reportProfile(harness, second, organizationId, ReportReason.PersonalData, 'My phone');
      const [flag] = await allFlags();
      expect(flag).toMatchObject({
        status: FlagStatus.Open,
        severity: ModerationSeverity.High,
        reportCount: 2,
        reasons: [ReportReason.Spam, ReportReason.PersonalData],
        organizationId,
      });
      expect(await allReports()).toHaveLength(2);
      expect(await audited(AuditAction.ContentReported)).toBe(2);
    });

    it('makes one flag of two first reports at once', async () => {
      const [first, second] = [await reporter('first'), await reporter('second')];

      await Promise.all([
        reportProfile(harness, first, organizationId, ReportReason.Spam),
        reportProfile(harness, second, organizationId, ReportReason.Offensive),
      ]);

      const flags = await allFlags();
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ reportCount: 2, severity: ModerationSeverity.Medium });
    });

    it('offers the most severe first, then the oldest, without what another moderator holds', async () => {
      const someone = await reporter('someone');
      const older = await activeOrganization('older@agency.test', 'Older Homes');
      const severe = await activeOrganization('severe@agency.test', 'Severe Homes');
      const newer = await activeOrganization('newer@agency.test', 'Newer Homes');
      await reportProfile(harness, someone, older, ReportReason.Spam);
      harness.clock.advanceMinutes(1);
      await reportProfile(harness, someone, severe, ReportReason.IllegalContent);
      harness.clock.advanceMinutes(1);
      await reportProfile(harness, someone, newer, ReportReason.Other);

      const queue = async (who: Person) =>
        (await use(ModerationQueueUseCase).execute(await who.subject(), {})).items.map(
          ({ flag }) => flag.contentId,
        );
      expect(await queue(moderator)).toEqual([severe, older, newer]);

      await claimed(moderator, severe);
      expect(await queue(otherModerator)).toEqual([older, newer]);
      expect(await queue(moderator)).toEqual([severe, older, newer]);

      // A later, more severe report moves an item up.
      await reportProfile(harness, await reporter('later'), newer, ReportReason.Fraud);
      expect(await queue(otherModerator)).toEqual([newer, older]);
    });

    it('pages the queue in order with a cursor', async () => {
      const someone = await reporter('someone');
      const ids = [
        await activeOrganization('a@agency.test', 'A Homes'),
        await activeOrganization('b@agency.test', 'B Homes'),
        await activeOrganization('c@agency.test', 'C Homes'),
      ];
      for (const id of ids) {
        await reportProfile(harness, someone, id, ReportReason.Misleading);
        harness.clock.advanceMinutes(1);
      }
      const subject = await moderator.subject();
      const first = await use(ModerationQueueUseCase).execute(subject, { limit: 2 });
      const second = await use(ModerationQueueUseCase).execute(subject, {
        limit: 2,
        cursor: first.pageInfo.nextCursor!,
      });

      expect([...first.items, ...second.items].map(({ flag }) => flag.contentId)).toEqual(ids);
      expect(second.pageInfo.hasNextPage).toBe(false);
    });

    it('refuses a report of what is not published: a draft, an unknown kind, or what is down', async () => {
      const someone = await reporter('someone');
      const draftOwner = await person(harness, 'draft@agency.test');
      const draft = await createOrganization(harness, draftOwner, { displayName: 'Draft Homes' });
      const report = async (contentType: ModeratedContentType, contentId: string) =>
        use(ReportContentUseCase).execute(await someone.subject(), {
          contentType,
          contentId,
          reason: ReportReason.Spam,
        });

      await expect(report(ModeratedContentType.Profile, draft)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      await expect(report(ModeratedContentType.Listing, organizationId)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      await takenDownProfile(harness, someone, moderator, organizationId);
      await expect(report(ModeratedContentType.Profile, organizationId)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      expect(await allReports()).toHaveLength(1);
    });

    it('shows a moderator what was reported, never who', async () => {
      const someone = await reporter('someone');
      await reportProfile(harness, someone, organizationId, ReportReason.Misleading, 'Fake awards');
      const flag = (await openFlagOf(harness, organizationId))!;

      const record = await use(GetModerationFlagUseCase).execute(
        await moderator.subject(),
        flag.id,
      );

      expect(record.reports).toHaveLength(1);
      expect(record.reports![0]).toMatchObject({
        reason: ReportReason.Misleading,
        details: 'Fake awards',
      });
      await expect(
        use(GetModerationFlagUseCase).execute(await officer.subject(), flag.id),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });
  });

  describe('claims and decisions (TRU-028, ADM-007 to ADM-011)', () => {
    beforeEach(async () => {
      await reportProfile(harness, await reporter('someone'), organizationId, ReportReason.Spam);
    });

    it('gives the flag to exactly one of two moderators claiming at once', async () => {
      const flag = (await openFlagOf(harness, organizationId))!;
      const results = await Promise.allSettled([
        use(ClaimModerationFlagUseCase).execute(await moderator.subject(), flag.id),
        use(ClaimModerationFlagUseCase).execute(await otherModerator.subject(), flag.id),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: ErrorCode.QUEUE_ITEM_CLAIMED },
      });
    });

    it('returns a lapsed or released claim to the queue', async () => {
      // Subjects taken now: their access tokens would have expired after the clock moves.
      const mine = await moderator.subject();
      const theirs = await otherModerator.subject();
      const flagId = await claimed(moderator);
      await expect(use(ClaimModerationFlagUseCase).execute(theirs, flagId)).rejects.toMatchObject({
        code: ErrorCode.QUEUE_ITEM_CLAIMED,
      });

      harness.clock.advanceMinutes(31);
      await use(ClaimModerationFlagUseCase).execute(theirs, flagId);
      await use(ReleaseModerationClaimUseCase).execute(theirs, flagId);
      await use(ClaimModerationFlagUseCase).execute(mine, flagId);

      expect(await audited(AuditAction.ModerationFlagClaimed)).toBe(3);
      expect(await audited(AuditAction.ModerationFlagReleased)).toBe(1);
    });

    it('lets only the claimant decide, and the decision ends the claim', async () => {
      const flag = (await openFlagOf(harness, organizationId))!;
      const decide = async (who: Person) =>
        use(DecideModerationFlagUseCase).execute(await who.subject(), flag.id, {
          action: ModerationAction.Dismiss,
          reason: 'Nothing misleading on the profile.',
        });

      await expect(decide(moderator)).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      await claimed(moderator);
      await expect(decide(otherModerator)).rejects.toMatchObject({
        code: ErrorCode.QUEUE_ITEM_CLAIMED,
      });
      const decision = await decide(moderator);

      const [after] = await allFlags();
      expect(decision).toMatchObject({
        action: ModerationAction.Dismiss,
        decidedBy: moderator.userId,
      });
      expect(after).toMatchObject({
        status: FlagStatus.Dismissed,
        claimedBy: null,
        claimedUntil: null,
      });
      expect(await audited(AuditAction.ModerationDecided)).toBe(1);
      // A dismissal takes nothing down and tells the organization nothing.
      expect(await isTakenDown()).toBe(false);
      expect(await events('moderation.content_taken_down')).toEqual([]);
    });
  });

  describe('take-down (TRU-029)', () => {
    it('takes content down at once, writes its event in the same transaction, and tells the organization why', async () => {
      expect(presentPublicProfile(await publicProfile()).id).toBe(organizationId);

      const { decisionId } = await takenDownProfile(
        harness,
        await reporter('someone'),
        moderator,
        organizationId,
        'Claims a licence it does not hold.',
      );

      // Before anything is delivered: gone from the direct link, and the event committed.
      expect(await isTakenDown()).toBe(true);
      await expect(publicProfile()).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      const [event] = await events('moderation.content_taken_down');
      expect(event!.payload).toMatchObject({
        decisionId,
        organizationId,
        contentType: ModeratedContentType.Profile,
        contentId: organizationId,
        reason: 'Claims a licence it does not hold.',
      });
      expect(await notices(OrganizationNoticeKind.ContentTakenDown)).toEqual([]);

      await harness.deliverOutbox();
      await harness.deliverOutbox();
      const told = await notices(OrganizationNoticeKind.ContentTakenDown);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        reason: 'Claims a licence it does not hold.',
        referenceType: 'moderation_decision',
        referenceId: decisionId,
      });
    });

    it('tells a take-down under its worst reason, and the database refuses one without a category (ADM-019, ADM-022)', async () => {
      await reportProfile(harness, await reporter('first'), organizationId, ReportReason.Spam);
      const { decisionId } = await takenDownProfile(
        harness,
        await reporter('second'),
        moderator,
        organizationId,
      );

      const [row] = await harness.dataSource.query<Array<{ reason_code: string }>>(
        `SELECT reason_code FROM moderation_decisions WHERE id = $1`,
        [decisionId],
      );
      expect(row?.reason_code).toBe(ReportReason.Fraud);
      const [event] = await events('moderation.content_taken_down');
      expect(event!.payload).toMatchObject({ decisionId, reasonCode: ReportReason.Fraud });
      await harness.deliverOutbox();
      await harness.deliverOutbox();
      const [told] = await notices(OrganizationNoticeKind.ContentTakenDown);
      expect(told?.details).toMatchObject({ reasonCode: ReportReason.Fraud });

      await expect(
        harness.dataSource.query(
          `INSERT INTO moderation_decisions (id, flag_id, organization_id, content_type, content_id,
                                             action, reason, reason_code, decided_by, decided_at)
           VALUES (gen_random_uuid(), NULL, $1, 'profile', $1, 'take_down', 'No category given', NULL, $2, now())`,
          [organizationId, moderator.userId],
        ),
      ).rejects.toThrow(/moderation_decisions_takedown_coded/);
      await expect(
        harness.dataSource.query(
          `INSERT INTO moderation_decisions (id, flag_id, organization_id, content_type, content_id,
                                             action, reason, reason_code, decided_by, decided_at)
           VALUES (gen_random_uuid(), NULL, $1, 'profile', $1, 'take_down', 'An unknown category', 'rude', $2, now())`,
          [organizationId, moderator.userId],
        ),
      ).rejects.toThrow(/moderation_decisions_reason_code_valid/);
    });

    it('shows the organization its take-downs and why, never who reported, and not its dismissals', async () => {
      const someone = await reporter('someone');
      await reportProfile(harness, someone, organizationId, ReportReason.Spam);
      await claimed(moderator);
      const flag = (await openFlagOf(harness, organizationId))!;
      await use(DecideModerationFlagUseCase).execute(await moderator.subject(), flag.id, {
        action: ModerationAction.Dismiss,
        reason: 'Not spam.',
      });
      await takenDownProfile(harness, await reporter('another'), moderator, organizationId);
      const member = await person(harness, 'agent@agency.test');
      await addMember(harness, founder, organizationId, member);

      const page = await use(ListOrganizationModerationDecisionsUseCase).execute(
        await member.subject(),
        organizationId,
        {},
      );
      const shown = page.items.map(presentDecision);

      expect(shown.map((decision) => decision.action)).toEqual([ModerationAction.TakeDown]);
      expect(shown[0]).toMatchObject({
        reason: 'Claims a licence it does not hold.',
        appeal: null,
      });
      const serialised = JSON.stringify(shown);
      expect(serialised).not.toContain(someone.userId);
      expect(serialised).not.toContain(moderator.userId);
      const outsider = await person(harness, 'outsider@agency.test');
      await expect(
        use(ListOrganizationModerationDecisionsUseCase).execute(
          await outsider.subject(),
          organizationId,
          {},
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });
  });

  describe('appeals (TRU-030, TRU-031)', () => {
    let decisionId: string;

    beforeEach(async () => {
      ({ decisionId } = await takenDownProfile(
        harness,
        await reporter('someone'),
        moderator,
        organizationId,
      ));
    });

    const appeal = async (who: Person, id = decisionId) =>
      use(AppealModerationDecisionUseCase).execute(
        await who.subject(),
        id,
        'We hold that licence.',
      );
    const decideAppeal = async (
      who: Person,
      appealId: string,
      outcome: typeof AppealStatus.Upheld | typeof AppealStatus.Overturned,
    ) =>
      use(DecideModerationAppealUseCase).execute(await who.subject(), appealId, {
        outcome,
        reason:
          outcome === AppealStatus.Overturned
            ? 'The licence is on the register.'
            : 'The licence was withdrawn.',
      });

    it('takes one appeal per take-down, from the organization’s administrators', async () => {
      const agent = await person(harness, 'agent@agency.test');
      await addMember(harness, founder, organizationId, agent);

      await expect(appeal(agent)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(appeal(await person(harness, 'outsider@x.test'))).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      const made = await appeal(founder);
      expect(made).toMatchObject({
        status: AppealStatus.Pending,
        originalDeciderId: moderator.userId,
      });
      await expect(appeal(founder)).rejects.toMatchObject({ code: ErrorCode.APPEAL_NOT_PERMITTED });
      expect(await audited(AuditAction.ModerationAppealed)).toBe(1);
    });

    it('takes one appeal even when two administrators appeal at once', async () => {
      const second = await person(harness, 'second.admin@agency.test');
      await addMember(harness, founder, organizationId, second, OrganizationRole.Administrator);

      const results = await Promise.allSettled([appeal(founder), appeal(second)]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: ErrorCode.APPEAL_NOT_PERMITTED },
      });
    });

    it('refuses an appeal of anything but a take-down', async () => {
      const other = await activeOrganization('other@agency.test', 'Other Homes');
      await reportProfile(harness, await reporter('third'), other, ReportReason.Spam);
      const flagId = await claimed(moderator, other);
      const dismissal = await use(DecideModerationFlagUseCase).execute(
        await moderator.subject(),
        flagId,
        { action: ModerationAction.Dismiss, reason: 'Not spam.' },
      );

      await expect(
        use(AppealModerationDecisionUseCase).execute(
          await administrators.get(other)!.subject(),
          dismissal.id,
          'Appealing a dismissal.',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.APPEAL_NOT_PERMITTED });
      // And another organization's administrator is told the decision does not exist.
      await expect(
        use(AppealModerationDecisionUseCase).execute(
          await founder.subject(),
          dismissal.id,
          'Appealing someone else’s decision.',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('is never decided by the moderator who made the decision, by the use-case or by the database', async () => {
      const made = await appeal(founder);

      await expect(decideAppeal(moderator, made.id, AppealStatus.Overturned)).rejects.toMatchObject(
        {
          code: ErrorCode.FORBIDDEN,
        },
      );
      const theirQueue = await use(ModerationAppealQueueUseCase).execute(
        await moderator.subject(),
        {},
      );
      const othersQueue = await use(ModerationAppealQueueUseCase).execute(
        await otherModerator.subject(),
        {},
      );
      expect(theirQueue.items).toEqual([]);
      expect(othersQueue.items.map(({ appeal: pending }) => pending?.id)).toEqual([made.id]);
      await expect(
        harness.dataSource.query(
          `UPDATE moderation_appeals SET status = 'overturned', decided_by = $2, decided_at = now(),
             decision_reason = 'Bypassing the use-case' WHERE id = $1`,
          [made.id, moderator.userId],
        ),
      ).rejects.toThrow(/moderation_appeals_another_decides/);
    });

    it('restores the content at once when the appeal is overturned, and tells the organization', async () => {
      const made = await appeal(founder);
      // Decided a minute later, as it would be: the history is ordered by when.
      harness.clock.advanceMinutes(1);

      const decided = await decideAppeal(otherModerator, made.id, AppealStatus.Overturned);

      expect(decided.appeal).toMatchObject({ status: AppealStatus.Overturned });
      expect(await isTakenDown()).toBe(false);
      expect(presentPublicProfile(await publicProfile()).id).toBe(organizationId);
      const history = (
        await use(ListOrganizationModerationDecisionsUseCase).execute(
          await founder.subject(),
          organizationId,
          {},
        )
      ).items.map(presentDecision);
      expect(history.map((decision) => decision.action)).toEqual([
        ModerationAction.Restore,
        ModerationAction.TakeDown,
      ]);
      expect(history[1]!.appeal).toMatchObject({
        status: AppealStatus.Overturned,
        decisionReason: 'The licence is on the register.',
        statement: 'We hold that licence.',
      });

      await harness.deliverOutbox();
      const told = await notices(OrganizationNoticeKind.ModerationAppealDecided);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        reason: 'The licence is on the register.',
        details: { outcome: AppealStatus.Overturned, restored: true },
      });
      expect(await audited(AuditAction.ModerationAppealDecided)).toBe(1);
    });

    it('leaves the content down when the appeal is upheld, and tells the organization', async () => {
      const made = await appeal(founder);

      await decideAppeal(otherModerator, made.id, AppealStatus.Upheld);

      expect(await isTakenDown()).toBe(true);
      await expect(publicProfile()).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      await harness.deliverOutbox();
      expect(await notices(OrganizationNoticeKind.ModerationAppealDecided)).toMatchObject([
        { details: { outcome: AppealStatus.Upheld, restored: false } },
      ]);
    });

    it('decides an appeal once, even when two moderators decide it at once', async () => {
      const third = await staffPerson(harness, 'third.moderator@platform.test', [
        PlatformRole.Moderator,
      ]);
      const made = await appeal(founder);

      const results = await Promise.allSettled([
        decideAppeal(otherModerator, made.id, AppealStatus.Overturned),
        decideAppeal(third, made.id, AppealStatus.Upheld),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: ErrorCode.APPEAL_NOT_PERMITTED },
      });
      expect(await events('moderation.appeal_decided')).toHaveLength(1);
    });
  });

  describe('the record (TRU-032)', () => {
    it('keeps reports and decisions append-only, and nothing deleted', async () => {
      const { flagId, decisionId } = await takenDownProfile(
        harness,
        await reporter('someone'),
        moderator,
        organizationId,
      );
      await use(AppealModerationDecisionUseCase).execute(
        await founder.subject(),
        decisionId,
        'We hold that licence.',
      );

      for (const statement of [
        `UPDATE content_reports SET details = 'edited'`,
        `DELETE FROM content_reports`,
        `UPDATE moderation_decisions SET reason = 'rewritten'`,
        `DELETE FROM moderation_decisions`,
        `DELETE FROM content_flags WHERE id = '${flagId}'`,
        `DELETE FROM content_takedowns`,
        `DELETE FROM moderation_appeals`,
      ]) {
        await expect(harness.dataSource.query(statement)).rejects.toThrow(/append-only/);
      }
    });
  });

  describe('trust signals and the public profile (TRU-022 to TRU-025)', () => {
    it('shows a current verification as a trust signal, and nothing else about it', async () => {
      const profile = presentPublicProfile(await publicProfile());

      expect(profile).toEqual({
        id: organizationId,
        displayName: 'Accra Homes',
        type: 'agency',
        countryCode: 'GH',
        trustSignals: [
          {
            subjectType: VerificationSubjectType.OrganizationLegal,
            level: VerificationLevel.DocumentsExamined,
            validUntil: new Date(harness.clock.nowMs() + 365 * DAY_MS).toISOString(),
          },
        ],
      });
      const serialised = JSON.stringify(profile);
      expect(serialised).not.toContain(legalCaseId);
      expect(serialised).not.toContain(officer.userId);
      expect(serialised).not.toContain('Documents examined and consistent');
    });

    it('drops the signal the moment its verification lapses, before any sweep', async () => {
      harness.clock.advanceDays(365);

      expect(presentPublicProfile(await publicProfile()).trustSignals).toEqual([]);
    });

    it('has no public profile unless active', async () => {
      const draftOwner = await person(harness, 'draft@agency.test');
      const draft = await createOrganization(harness, draftOwner, { displayName: 'Draft Homes' });
      await expect(publicProfile(draft)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        organizationId,
        'Complaints under review.',
      );
      await expect(publicProfile()).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      await expect(publicProfile(crypto.randomUUID())).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });
  });
});
