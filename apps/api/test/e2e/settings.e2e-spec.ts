import {
  AuditAction,
  ErrorCode,
  FeatureFlag,
  PlatformRole,
  SettingCategory,
  SettingChangeState,
  SettingKey,
  SettingKind,
  type FeatureFlagView,
  type SettingChangeView,
  type SettingView,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import {
  codeNow,
  createActiveUser,
  createStaffMember,
  signIn,
  signInWithTotp,
  type StaffMember,
} from '../support/identity-flows';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';

const REASON = 'Hosts asked for longer to answer over the holidays.';

/**
 * ADM-028 to ADM-032 over HTTP: the settings an administrator changes
 * without a deployment, each change a version with who and why, restored by
 * naming an earlier one, a second administrator for money, retention and
 * legal compliance, and the feature flags with what turns each on.
 */
describe('settings and feature switches (ADM-028 to ADM-032, e2e)', () => {
  let harness: HttpApplicationHarness;
  let support: StaffMember;
  let adminA: StaffMember;
  let adminB: StaffMember;

  const http = () => harness.http();
  const bearer = (member: { tokens: { accessToken: string } }) =>
    `Bearer ${member.tokens.accessToken}`;
  const change = (as: string, key: string, body: Record<string, unknown>) =>
    http()
      .post(api(`/admin/settings/${key}/changes`))
      .set('Authorization', as)
      .send({ reason: REASON, ...body });
  const decide = (as: string, changeId: string, decision: 'approvals' | 'refusals') =>
    http()
      .post(api(`/admin/setting-changes/${changeId}/${decision}`))
      .set('Authorization', as)
      .send({ reason: 'Checked with finance.' });
  const setting = async (key: string, as = bearer(adminA)) =>
    (
      await http()
        .get(api(`/admin/settings/${key}`))
        .set('Authorization', as)
        .expect(200)
    ).body as SettingView;
  const audit = (action: string) =>
    harness.dataSource.getRepository(AuditEventEntity).find({ where: { action } });

  beforeAll(async () => {
    harness = await bootHttpApplication('2026-06-01T09:00:00.000Z');
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    support = await createStaffMember(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    adminA = await createStaffMember(harness, 'admin.a@platform.test', [
      PlatformRole.Administrator,
    ]);
    adminB = await createStaffMember(harness, 'admin.b@platform.test', [
      PlatformRole.Administrator,
    ]);
    // Signed in afresh, so each step-up is fresh after the set-up moved the clock.
    adminA = {
      ...adminA,
      tokens: await signInWithTotp(harness, 'admin.a@platform.test', adminA.authenticator.secret),
    };
    adminB = {
      ...adminB,
      tokens: await signInWithTotp(harness, 'admin.b@platform.test', adminB.authenticator.secret),
    };
  });

  afterAll(async () => {
    await harness.close();
  });

  it('lists every setting with the environment’s value, the value in force and who may change it (ADM-028)', async () => {
    const page = (
      await http().get(api('/admin/settings')).set('Authorization', bearer(adminA)).expect(200)
    ).body as { items: SettingView[]; pageInfo: { hasNextPage: boolean } };
    expect(page.items.map((item) => item.key)).toEqual([
      SettingKey.ReservationResponseHours,
      SettingKey.BookingHoldTtlSeconds,
      SettingKey.BookingHoldLimitPerGuest,
      SettingKey.LeadFirstResponseMinutes,
      SettingKey.SearchPromotedMaxPercent,
      SettingKey.SubscriptionBaselineStaffSeats,
      SettingKey.TrackingRawRetentionHours,
      SettingKey.ReferralTrackingSwitch,
      SettingKey.PartnerFeedSwitch,
      SettingKey.ChannelSyncSwitch,
    ]);
    expect(page.pageInfo.hasNextPage).toBe(false);
    expect(page.items[0]).toEqual({
      key: SettingKey.ReservationResponseHours,
      kind: SettingKind.Number,
      category: SettingCategory.Operations,
      description: expect.stringContaining('BOOK-045') as string,
      unit: 'hours',
      minimum: 1,
      maximum: 168,
      nullable: false,
      environmentValue: 24,
      value: 24,
      followsEnvironment: true,
      effective: 24,
      version: 0,
      changedBy: null,
      changedAt: null,
      secondPersonRequired: false,
      pendingChange: null,
    });
    expect(page.items.find((item) => item.key === SettingKey.ChannelSyncSwitch)).toMatchObject({
      kind: SettingKind.FeatureSwitch,
      category: SettingCategory.LegalCompliance,
      unit: null,
      environmentValue: false,
      value: true,
      effective: false,
      secondPersonRequired: true,
    });

    // A page at a time, in the same order.
    const first = (
      await http()
        .get(api('/admin/settings'))
        .query({ limit: 4 })
        .set('Authorization', bearer(adminA))
        .expect(200)
    ).body as { items: SettingView[]; pageInfo: { nextCursor: string; hasNextPage: boolean } };
    expect(first.items).toHaveLength(4);
    expect(first.pageInfo.hasNextPage).toBe(true);
    const second = (
      await http()
        .get(api('/admin/settings'))
        .query({ limit: 4, cursor: first.pageInfo.nextCursor })
        .set('Authorization', bearer(adminA))
        .expect(200)
    ).body as { items: SettingView[] };
    expect([...first.items, ...second.items].map((item) => item.key)).toEqual(
      page.items.slice(0, 8).map((item) => item.key),
    );
  });

  it('changes an operations setting at once, keeps its history, and restores it (ADM-028, ADM-029)', async () => {
    // The history is newest first by when each change was asked for. A change
    // reads the clock under its setting's lock, so on a real clock they never
    // share an instant; this one is fixed, so it moves a second between them.
    const six = (
      await change(bearer(adminA), SettingKey.ReservationResponseHours, { value: 6 }).expect(201)
    ).body as SettingChangeView;
    expect(six).toMatchObject({
      key: SettingKey.ReservationResponseHours,
      value: 6,
      state: SettingChangeState.Applied,
      version: 1,
      requestedBy: adminA.userId,
      decidedBy: adminA.userId,
      reason: REASON,
    });
    harness.clock.advanceSeconds(1);
    await change(bearer(adminA), SettingKey.ReservationResponseHours, { value: 12 }).expect(201);
    expect(await setting(SettingKey.ReservationResponseHours)).toMatchObject({
      value: 12,
      followsEnvironment: false,
      version: 2,
      changedBy: adminA.userId,
    });
    harness.clock.advanceSeconds(1);
    const restored = (
      await change(bearer(adminB), SettingKey.ReservationResponseHours, {
        restoresChangeId: six.id,
      }).expect(201)
    ).body as SettingChangeView;
    expect(restored).toMatchObject({ value: 6, version: 3, restoresChangeId: six.id });
    harness.clock.advanceSeconds(1);
    await change(bearer(adminB), SettingKey.ReservationResponseHours, {
      followEnvironment: true,
    }).expect(201);
    expect(await setting(SettingKey.ReservationResponseHours)).toMatchObject({
      value: 24,
      followsEnvironment: true,
      version: 4,
      changedBy: adminB.userId,
    });

    const history = (
      await http()
        .get(api(`/admin/settings/${SettingKey.ReservationResponseHours}/changes`))
        .set('Authorization', bearer(adminA))
        .expect(200)
    ).body as { items: SettingChangeView[] };
    expect(history.items.map((item) => [item.version, item.value, item.requestedBy])).toEqual([
      [4, null, adminB.userId],
      [3, 6, adminB.userId],
      [2, 12, adminA.userId],
      [1, 6, adminA.userId],
    ]);
    expect(await audit(AuditAction.SettingChanged)).toHaveLength(4);
    expect(await audit(AuditAction.SettingChanged)).toContainEqual(
      expect.objectContaining({
        actorId: adminB.userId,
        reason: REASON,
        metadata: expect.objectContaining({
          key: SettingKey.ReservationResponseHours,
          version: 3,
          restoresChangeId: six.id,
        }) as Record<string, unknown>,
      }),
    );
  });

  it('waits for a second administrator on money, retention and legal compliance (ADM-032)', async () => {
    const asked = (
      await change(bearer(adminA), SettingKey.SearchPromotedMaxPercent, { value: 10 }).expect(201)
    ).body as SettingChangeView;
    expect(asked).toMatchObject({
      state: SettingChangeState.Pending,
      secondPersonRequired: true,
      version: null,
    });
    expect(await setting(SettingKey.SearchPromotedMaxPercent)).toMatchObject({
      value: 20,
      version: 0,
      pendingChange: { id: asked.id, value: 10 },
    });
    const queue = (
      await http()
        .get(api('/admin/setting-changes'))
        .query({ state: SettingChangeState.Pending })
        .set('Authorization', bearer(adminB))
        .expect(200)
    ).body as { items: SettingChangeView[] };
    expect(queue.items.map((item) => item.id)).toEqual([asked.id]);

    const busy = await change(bearer(adminB), SettingKey.SearchPromotedMaxPercent, {
      value: 5,
    }).expect(409);
    expect(busy.body.error.code).toBe(ErrorCode.SETTING_CHANGE_PENDING);
    const own = await decide(bearer(adminA), asked.id, 'approvals').expect(403);
    expect(own.body.error.code).toBe(ErrorCode.FORBIDDEN);

    const applied = (await decide(bearer(adminB), asked.id, 'approvals').expect(201))
      .body as SettingChangeView;
    expect(applied).toMatchObject({
      state: SettingChangeState.Applied,
      version: 1,
      decidedBy: adminB.userId,
      decisionReason: 'Checked with finance.',
    });
    expect(await setting(SettingKey.SearchPromotedMaxPercent)).toMatchObject({
      value: 10,
      version: 1,
      changedBy: adminB.userId,
      pendingChange: null,
    });
    const again = await decide(bearer(adminB), asked.id, 'refusals').expect(409);
    expect(again.body.error.code).toBe(ErrorCode.CONFLICT);
    expect(await audit(AuditAction.SettingChangeRequested)).toEqual([
      expect.objectContaining({ actorId: adminA.userId, reason: REASON }),
    ]);
    expect(await audit(AuditAction.SettingChanged)).toEqual([
      expect.objectContaining({ actorId: adminB.userId, reason: 'Checked with finance.' }),
    ]);

    // The one who asked withdraws the next.
    const next = (
      await change(bearer(adminA), SettingKey.TrackingRawRetentionHours, { value: 6 }).expect(201)
    ).body as SettingChangeView;
    expect(
      (await decide(bearer(adminA), next.id, 'refusals').expect(201)).body as SettingChangeView,
    ).toMatchObject({ state: SettingChangeState.Refused, decidedBy: adminA.userId });
    expect(await audit(AuditAction.SettingChangeRefused)).toHaveLength(1);
  });

  it('switches a feature off, never on, and lists every flag with its gate (ADM-030, ADM-031)', async () => {
    const on = await change(bearer(adminA), SettingKey.ChannelSyncSwitch, { value: true }).expect(
      422,
    );
    expect(on.body.error.details).toEqual([
      expect.objectContaining({ field: 'value', rule: 'switchTurnsOffOnly' }),
    ]);
    const off = (
      await change(bearer(adminA), SettingKey.PartnerFeedSwitch, { value: false }).expect(201)
    ).body as SettingChangeView;
    await decide(bearer(adminB), off.id, 'approvals').expect(201);

    const flags = (
      await http().get(api('/admin/feature-flags')).set('Authorization', bearer(adminA)).expect(200)
    ).body as { items: FeatureFlagView[] };
    expect(flags.items.map((item) => item.flag).sort()).toEqual(Object.values(FeatureFlag).sort());
    expect(flags.items.find((item) => item.flag === FeatureFlag.PartnerFeed)).toEqual({
      flag: FeatureFlag.PartnerFeed,
      variable: 'FEATURE_PARTNER_FEED',
      description: expect.any(String) as string,
      gate: 'GATE-PARTNER',
      refusedInProduction: true,
      environmentEnabled: true,
      switchKey: SettingKey.PartnerFeedSwitch,
      enabled: false,
      switchedBy: adminB.userId,
      switchedAt: expect.any(String) as string,
    });
    expect(flags.items.find((item) => item.flag === FeatureFlag.LiveTracking)).toMatchObject({
      gate: 'GATE-DPIA',
      refusedInProduction: true,
      switchKey: null,
      switchedBy: null,
    });
    expect(await setting(SettingKey.PartnerFeedSwitch)).toMatchObject({
      environmentValue: true,
      value: false,
      effective: false,
    });
    // Channel sync is off in this environment and never switched: the switch
    // stands at "not switched off", and the feature is still off.
    expect(flags.items.find((item) => item.flag === FeatureFlag.ChannelSync)).toMatchObject({
      environmentEnabled: false,
      switchKey: SettingKey.ChannelSyncSwitch,
      enabled: false,
      switchedBy: null,
    });
    expect(await setting(SettingKey.ChannelSyncSwitch)).toMatchObject({
      environmentValue: false,
      value: true,
      followsEnvironment: true,
      effective: false,
      version: 0,
    });
  });

  it('refuses what is not a setting, a value it does not take, and a body that says two things', async () => {
    await http()
      .get(api('/admin/settings/search.anything_else'))
      .set('Authorization', bearer(adminA))
      .expect(404);
    await change(bearer(adminA), 'search.anything_else', { value: 1 }).expect(404);
    for (const body of [
      { value: 0 },
      { value: 169 },
      { value: 2.5 },
      { value: 'six' },
      { value: 6, followEnvironment: true },
      { followEnvironment: false },
      {},
      { value: 6, extra: true },
      { value: 6, reason: 'no' },
    ]) {
      const refused = await change(bearer(adminA), SettingKey.ReservationResponseHours, body);
      expect({ body, status: refused.status }).toEqual({ body, status: 422 });
    }
    const unknown = await change(bearer(adminA), SettingKey.ReservationResponseHours, {
      restoresChangeId: '7d0b5d3e-8f1f-4a4c-9a55-0c1c1c1c1c1c',
    }).expect(404);
    expect(unknown.body.error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('is administrators’ alone, and a change needs a fresh re-authentication', async () => {
    const person = await createActiveUser(harness, 'someone@example.test');
    const plain = `Bearer ${(await signIn(harness, 'someone@example.test')).accessToken}`;
    expect(person).toBeDefined();
    for (const as of [bearer(support), plain]) {
      await http().get(api('/admin/settings')).set('Authorization', as).expect(403);
      await http().get(api('/admin/feature-flags')).set('Authorization', as).expect(403);
      await change(as, SettingKey.ReservationResponseHours, { value: 6 }).expect(403);
    }
    await http().get(api('/admin/settings')).expect(401);

    harness.clock.advanceSeconds(301);
    const stale = await change(bearer(adminA), SettingKey.ReservationResponseHours, {
      value: 6,
    }).expect(403);
    expect(stale.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    await http()
      .post(api('/me/step-ups'))
      .set('Authorization', bearer(adminA))
      .send({ code: codeNow(harness, adminA.authenticator.secret) })
      .expect(201);
    const asked = (
      await change(bearer(adminA), SettingKey.SearchPromotedMaxPercent, { value: 10 }).expect(201)
    ).body as SettingChangeView;
    const staleApproval = await decide(bearer(adminB), asked.id, 'approvals').expect(403);
    expect(staleApproval.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    // Refusing changes nothing, so it needs no step-up.
    await decide(bearer(adminB), asked.id, 'refusals').expect(201);
  });
});
