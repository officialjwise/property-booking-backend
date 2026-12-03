import {
  AppealStatus,
  ErrorCode,
  ModeratedContentType,
  ModerationAction,
  ModerationSeverity,
  OrganizationNoticeKind,
  PlatformRole,
  ReportReason,
  type AppealView,
  type ContentReportReceipt,
  type CursorPage,
  type ModerationDecisionView,
  type ModerationFlagDetailView,
  type ModerationFlagView,
  type OrganizationNoticeView,
  type PublicOrganizationProfile,
} from '@officialjwise/property-booking-contracts';
import { api, bootHttp, userIdOf, type HttpHarness } from '../support/http-harness';
import {
  activeOrganizationOverHttp,
  signedUpOverHttp,
  staffOverHttp,
} from '../support/http-trust-flows';

/**
 * Moderation over HTTP: a profile is reported, taken down by the moderator
 * holding its flag, unavailable at once, explained to its organization,
 * appealed once, and restored by a different moderator. TRU-026 to TRU-031.
 */
describe('moderation (e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('reports a profile, takes it down, tells the organization why, and restores it on appeal', async () => {
    const administrator = await signedUpOverHttp(harness, 'admin@agency.test');
    const officer = await staffOverHttp(
      harness,
      'officer@platform.test',
      PlatformRole.VerificationOfficer,
    );
    const moderator = await staffOverHttp(
      harness,
      'moderator@platform.test',
      PlatformRole.Moderator,
    );
    const secondModerator = await staffOverHttp(
      harness,
      'second.moderator@platform.test',
      PlatformRole.Moderator,
    );
    const reporter = await signedUpOverHttp(harness, 'reporter@public.test');
    const reporterId = await userIdOf(harness, { accessToken: reporter.slice('Bearer '.length) });
    const { organization } = await activeOrganizationOverHttp(harness, administrator, officer);
    const profilePath = api(`/organizations/${organization.id}/public-profile`);

    // Public, with its trust signal.
    const profile = (await harness.http().get(profilePath).expect(200))
      .body as PublicOrganizationProfile;
    expect(profile.trustSignals).toHaveLength(1);

    // Reported: by a signed-in person only, who learns nothing more.
    const report = {
      contentType: ModeratedContentType.Profile,
      contentId: organization.id,
      reason: ReportReason.Fraud,
      details: 'Claims an award it never won.',
    };
    await harness.http().post(api('/content-reports')).send(report).expect(401);
    const receipt = (
      await harness
        .http()
        .post(api('/content-reports'))
        .set('Authorization', reporter)
        .send(report)
        .expect(201)
    ).body as ContentReportReceipt;
    expect(Object.keys(receipt).sort()).toEqual(['receivedAt', 'status']);

    // The queue is the moderators'.
    await harness.http().get(api('/moderation-queue')).set('Authorization', reporter).expect(403);
    const queue = (
      await harness.http().get(api('/moderation-queue')).set('Authorization', moderator).expect(200)
    ).body as CursorPage<ModerationFlagView>;
    expect(queue.items).toHaveLength(1);
    const flag = queue.items[0]!;
    expect(flag).toMatchObject({
      contentId: organization.id,
      severity: ModerationSeverity.Critical,
      reportCount: 1,
      claim: null,
    });
    const detail = (
      await harness
        .http()
        .get(api(`/moderation-flags/${flag.id}`))
        .set('Authorization', moderator)
        .expect(200)
    ).body as ModerationFlagDetailView;
    expect(detail.reports).toEqual([
      expect.objectContaining({ reason: ReportReason.Fraud, details: report.details }),
    ]);
    expect(JSON.stringify(detail)).not.toContain(reporterId);

    // Claimed, then taken down by the moderator holding it.
    await harness
      .http()
      .post(api(`/moderation-flags/${flag.id}/claims`))
      .set('Authorization', moderator)
      .expect(201);
    const takeDown = { action: ModerationAction.TakeDown, reason: 'The award is not genuine.' };
    const refused = await harness
      .http()
      .post(api(`/moderation-flags/${flag.id}/decisions`))
      .set('Authorization', secondModerator)
      .send(takeDown)
      .expect(409);
    expect(refused.body.error.code).toBe(ErrorCode.QUEUE_ITEM_CLAIMED);
    const decision = (
      await harness
        .http()
        .post(api(`/moderation-flags/${flag.id}/decisions`))
        .set('Authorization', moderator)
        .send(takeDown)
        .expect(201)
    ).body as ModerationDecisionView;
    expect(decision).toMatchObject({ action: ModerationAction.TakeDown, appeal: null });

    // Unavailable at once, before anything is delivered, and no longer reportable.
    await harness.http().get(profilePath).expect(404);
    await harness
      .http()
      .post(api('/content-reports'))
      .set('Authorization', reporter)
      .send(report)
      .expect(404);

    // The organization is told why, and sees the decision; never who reported it.
    await harness.deliverOutbox();
    const notices = (
      await harness
        .http()
        .get(api(`/organizations/${organization.id}/notices`))
        .set('Authorization', administrator)
        .expect(200)
    ).body as CursorPage<OrganizationNoticeView>;
    expect(notices.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: OrganizationNoticeKind.ContentTakenDown,
          reason: 'The award is not genuine.',
        }),
      ]),
    );
    const decisions = await harness
      .http()
      .get(api(`/organizations/${organization.id}/moderation-decisions`))
      .set('Authorization', administrator)
      .expect(200);
    expect((decisions.body as CursorPage<ModerationDecisionView>).items).toEqual([
      expect.objectContaining({ id: decision.id, reason: 'The award is not genuine.' }),
    ]);
    expect(decisions.text).not.toContain(reporterId);

    // One appeal, decided by someone other than the moderator who decided.
    const appeal = (
      await harness
        .http()
        .post(api(`/moderation-decisions/${decision.id}/appeals`))
        .set('Authorization', administrator)
        .send({ statement: 'The award certificate is attached to our listing.' })
        .expect(201)
    ).body as AppealView;
    expect(appeal.status).toBe(AppealStatus.Pending);
    const again = await harness
      .http()
      .post(api(`/moderation-decisions/${decision.id}/appeals`))
      .set('Authorization', administrator)
      .send({ statement: 'Again.' })
      .expect(409);
    expect(again.body.error.code).toBe(ErrorCode.APPEAL_NOT_PERMITTED);
    const theirs = (
      await harness
        .http()
        .get(api('/moderation-appeals'))
        .set('Authorization', moderator)
        .expect(200)
    ).body as CursorPage<ModerationDecisionView>;
    expect(theirs.items).toEqual([]);
    await harness
      .http()
      .post(api(`/moderation-appeals/${appeal.id}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: AppealStatus.Overturned, reason: 'Reconsidered.' })
      .expect(403);
    const waiting = (
      await harness
        .http()
        .get(api('/moderation-appeals'))
        .set('Authorization', secondModerator)
        .expect(200)
    ).body as CursorPage<ModerationDecisionView>;
    expect(waiting.items.map((item) => item.appeal?.id)).toEqual([appeal.id]);
    const overturned = (
      await harness
        .http()
        .post(api(`/moderation-appeals/${appeal.id}/decisions`))
        .set('Authorization', secondModerator)
        .send({ outcome: AppealStatus.Overturned, reason: 'The award is on the register.' })
        .expect(201)
    ).body as ModerationDecisionView;
    expect(overturned.appeal).toMatchObject({ status: AppealStatus.Overturned });

    // Restored at once, and the organization told.
    await harness.http().get(profilePath).expect(200);
    await harness.deliverOutbox();
    const after = (
      await harness
        .http()
        .get(api(`/organizations/${organization.id}/notices`))
        .set('Authorization', administrator)
        .expect(200)
    ).body as CursorPage<OrganizationNoticeView>;
    expect(after.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: OrganizationNoticeKind.ModerationAppealDecided,
          reason: 'The award is on the register.',
        }),
      ]),
    );
  });
});
