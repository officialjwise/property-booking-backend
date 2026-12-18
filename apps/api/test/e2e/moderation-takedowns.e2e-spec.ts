import {
  AppealStatus,
  AuditAction,
  ErrorCode,
  FlagStatus,
  ListingStatus,
  ModeratedContentType,
  ModerationAction,
  OrganizationNoticeKind,
  PlatformRole,
  ReportReason,
  type AppealView,
  type ModerationDecisionView,
  type ModerationFlagView,
  type OrganizationNoticeView,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { truncateAll } from '../database-harness';
import { publish } from '../support/catalogue-flows';
import { api } from '../support/http-harness';
import { signIn } from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { staffPerson, type Person } from '../support/organization-flows';
import { STAY_START, stayWorld, type StayWorld } from '../support/stay-flows';

const REASON = 'The photographs are of a different property.';

/**
 * ADM-019, ADM-022, ADM-023: a listing taken down at once by staff, without
 * waiting for a report. It is hidden the moment the request answers, the
 * listing is withdrawn, the organization is told the category, the reason
 * and where to appeal, and an appeal overturned by someone else restores it.
 */
describe('direct take-downs (ADM-019, ADM-022, ADM-023, e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: StayWorld;
  let moderator: Person;
  let secondModerator: Person;
  let administrator: Person;
  let support: Person;

  const http = () => harness.http();
  const as = (person: Person) => `Bearer ${person.accessToken}`;
  const agency = async () => `Bearer ${(await signIn(harness, world.agent.email)).accessToken}`;
  const guest = async () => `Bearer ${(await signIn(harness, world.guest.email)).accessToken}`;

  const takeDown = (
    by: string,
    contentId = world.listingId,
    reasonCode: ReportReason = ReportReason.Misleading,
  ) =>
    http()
      .post(api('/moderation-takedowns'))
      .set('Authorization', by)
      .send({ contentType: ModeratedContentType.Listing, contentId, reasonCode, reason: REASON });
  const publicListing = () => http().get(api(`/published-listings/${world.listingId}`));
  const notices = async () =>
    (
      (
        await http()
          .get(api(`/organizations/${world.agency}/notices`))
          .set('Authorization', await agency())
          .expect(200)
      ).body as { items: OrganizationNoticeView[] }
    ).items.filter((notice) => notice.kind === OrganizationNoticeKind.ContentTakenDown);
  const listingStatus = async () =>
    (
      (
        await http()
          .get(api(`/listings/${world.listingId}`))
          .set('Authorization', await agency())
          .expect(200)
      ).body as { status: ListingStatus }
    ).status;

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(STAY_START);
    world = await stayWorld(harness);
    moderator = await staffPerson(harness, 'takedown.moderator@platform.test', [
      PlatformRole.Moderator,
    ]);
    secondModerator = await staffPerson(harness, 'second.moderator@platform.test', [
      PlatformRole.Moderator,
    ]);
    administrator = await staffPerson(harness, 'administrator@platform.test', [
      PlatformRole.Administrator,
    ]);
    support = await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent]);
    await harness.deliverOutbox();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('hides the listing at once, withdraws it, and tells the organization the category and where to appeal', async () => {
    await publicListing().expect(200);

    const decision = (await takeDown(as(moderator)).expect(201)).body as ModerationDecisionView;
    expect(decision).toMatchObject({
      organizationId: world.agency,
      contentType: ModeratedContentType.Listing,
      contentId: world.listingId,
      action: ModerationAction.TakeDown,
      reason: REASON,
      appeal: null,
    });
    // Hidden from the moment the request answered, before any event is delivered.
    await publicListing().expect(404);

    await harness.deliverOutbox();
    expect(await listingStatus()).toBe(ListingStatus.Withdrawn);
    expect(await notices()).toEqual([
      expect.objectContaining({
        reason: REASON,
        reference: { type: 'moderation_decision', id: decision.id },
        details: expect.objectContaining({
          contentType: ModeratedContentType.Listing,
          contentId: world.listingId,
          reasonCode: ReportReason.Misleading,
        }) as Record<string, unknown>,
      }),
    ]);
    expect(
      await harness.dataSource
        .getRepository(AuditEventEntity)
        .find({ where: { action: AuditAction.ModerationDecided } }),
    ).toEqual([
      expect.objectContaining({
        actorId: moderator.userId,
        actorRole: PlatformRole.Moderator,
        targetType: ModeratedContentType.Listing,
        targetId: world.listingId,
        reason: REASON,
        metadata: expect.objectContaining({
          decisionId: decision.id,
          direct: true,
          reasonCode: ReportReason.Misleading,
          flagId: null,
        }) as Record<string, unknown>,
      }),
    ]);
    // Recorded with its category in the database, for good.
    const [row] = await harness.dataSource.query<Array<{ reason_code: string }>>(
      `SELECT reason_code FROM moderation_decisions WHERE id = $1`,
      [decision.id],
    );
    expect(row?.reason_code).toBe(ReportReason.Misleading);
  });

  it('is reversed by an appeal another moderator overturns, and the listing can publish again', async () => {
    const decision = (await takeDown(as(moderator)).expect(201)).body as ModerationDecisionView;
    await harness.deliverOutbox();
    await publish(harness, world.agent, world.listingId).then(
      () => {
        throw new Error('A taken-down listing published');
      },
      () => undefined,
    );

    const appeal = (
      await http()
        .post(api(`/moderation-decisions/${decision.id}/appeals`))
        .set('Authorization', await agency())
        .send({ statement: 'These are our own photographs, taken last week.' })
        .expect(201)
    ).body as AppealView;

    const overturn = { outcome: AppealStatus.Overturned, reason: 'The photographs match.' };
    await http()
      .post(api(`/moderation-appeals/${appeal.id}/decisions`))
      .set('Authorization', as(moderator))
      .send(overturn)
      .expect(403);
    await http()
      .post(api(`/moderation-appeals/${appeal.id}/decisions`))
      .set('Authorization', as(secondModerator))
      .send(overturn)
      .expect(201);

    await publish(harness, world.agent, world.listingId);
    expect(await listingStatus()).toBe(ListingStatus.Published);
    await publicListing().expect(200);
  });

  it('is open to moderators and platform administrators alone, in person', async () => {
    for (const caller of [as(support), await agency(), await guest()]) {
      const refused = await takeDown(caller).expect(403);
      expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    await publicListing().expect(200);

    const decision = (await takeDown(as(administrator)).expect(201)).body as ModerationDecisionView;
    expect(decision.action).toBe(ModerationAction.TakeDown);
    await publicListing().expect(404);
  });

  it('refuses what is already down or not public, and a request without a category', async () => {
    await takeDown(as(moderator)).expect(201);
    // A listing taken down is no longer public at once, so it is not there to
    // take down again, before its withdrawal and after.
    await takeDown(as(administrator)).expect(404);
    await harness.deliverOutbox();
    await takeDown(as(administrator)).expect(404);

    // A profile is still there once taken down, and is refused as already down.
    const profile = (by: string) =>
      http().post(api('/moderation-takedowns')).set('Authorization', by).send({
        contentType: ModeratedContentType.Profile,
        contentId: world.agency,
        reasonCode: ReportReason.Offensive,
        reason: REASON,
      });
    await profile(as(moderator)).expect(201);
    const twice = await profile(as(administrator)).expect(409);
    expect(twice.body.error.code).toBe(ErrorCode.CONFLICT);

    await http()
      .post(api('/moderation-takedowns'))
      .set('Authorization', as(moderator))
      .send({
        contentType: ModeratedContentType.Listing,
        contentId: world.listingId,
        reason: REASON,
      })
      .expect(422);
  });

  it('decides an open report of the same listing', async () => {
    await http()
      .post(api('/content-reports'))
      .set('Authorization', await guest())
      .send({
        contentType: ModeratedContentType.Listing,
        contentId: world.listingId,
        reason: ReportReason.Spam,
      })
      .expect(201);
    const [flag] = (
      (await http().get(api('/moderation-queue')).set('Authorization', as(moderator)).expect(200))
        .body as { items: ModerationFlagView[] }
    ).items;
    expect(flag).toMatchObject({ contentId: world.listingId, status: FlagStatus.Open });

    await takeDown(as(administrator), world.listingId, ReportReason.Fraud).expect(201);
    const after = (
      await http()
        .get(api(`/moderation-flags/${flag!.id}`))
        .set('Authorization', as(moderator))
        .expect(200)
    ).body as ModerationFlagView;
    expect(after.status).toBe(FlagStatus.Actioned);
    const [row] = await harness.dataSource.query<Array<{ flag_id: string; reason_code: string }>>(
      `SELECT flag_id, reason_code FROM moderation_decisions WHERE content_id = $1`,
      [world.listingId],
    );
    expect(row).toEqual({ flag_id: flag!.id, reason_code: ReportReason.Fraud });
  });
});
