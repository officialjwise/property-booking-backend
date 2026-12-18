import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  FeatureFlag,
  ListingIntent,
  PartnerAccessRefusal,
  PlatformRole,
  SearchPlacement,
  SettingChangeState,
  SettingKey,
  SettingKind,
  type SettingValue,
} from '@officialjwise/property-booking-contracts';
import { ListChannelAdaptersUseCase } from '../../src/modules/partners/application/channel-adapters';
import { GetAdPlacementCatalogueUseCase } from '../../src/modules/advertising/application/ad-placements.use-cases';
import { OrganizationEntitlements } from '../../src/modules/fees/application/subscriptions/entitlements';
import {
  GetLeadSettingsUseCase,
  GetLeadUseCase,
} from '../../src/modules/leads/application/lead.use-cases';
import { presentPartner } from '../../src/modules/partners/api/presenters';
import { PARTNER_ROUTES } from '../../src/modules/partners/application/partner-support';
import { GetPartnerReferralReportUseCase } from '../../src/modules/partners/application/referral.use-cases';
import { ReadPartnersUseCase } from '../../src/modules/partners/application/partner-registry.use-cases';
import { SearchListingsUseCase } from '../../src/modules/search/application/search-listings.use-case';
import { CreateSearchPromotionUseCase } from '../../src/modules/search/application/search-promotions.use-cases';
import { criteriaFrom } from '../../src/modules/search/domain/search-criteria';
import { SETTINGS } from '../../src/modules/settings/application/catalogue';
import { ListFeatureFlagsUseCase } from '../../src/modules/settings/application/feature-flags';
import { PlatformSettings } from '../../src/modules/settings/application/platform-settings';
import {
  ApproveSettingChangeUseCase,
  RefuseSettingChangeUseCase,
  RequestSettingChangeUseCase,
  type SettingChangeInput,
} from '../../src/modules/settings/application/setting-changes';
import type { SettingChangeEntity } from '../../src/modules/settings/infrastructure/setting-change.entity';
import { TrackingSamplePurgeJob } from '../../src/modules/tracking/application/tracking-jobs';
import {
  RevokeTrackingConsentUseCase,
  SubmitLocationSampleUseCase,
} from '../../src/modules/tracking/application/tracking.use-cases';
import { truncateAll } from '../database-harness';
import { catalogueWorld, moderatorOf, publish, readyListing } from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, leadOf, leadWorld } from '../support/lead-flows';
import { staffPerson, type Person } from '../support/organization-flows';
import { contractedPartner, readFeed, syncFeeds } from '../support/partner-flows';
import { arrive, listingLink, referralTerms } from '../support/referral-flows';
import { holdStay, localDay, requestStay, stayWorld } from '../support/stay-flows';
import { entitled } from '../support/subscription-flows';
import { confirmedViewing, liveSession, reading } from '../support/viewing-flows';
import { ANONYMOUS } from '../../src/modules/authorization/domain/subject';

const START = '2027-05-03T09:00:00.000Z';
const REASON = 'Agreed at the operations review.';

/**
 * ADM-028 to ADM-032: settings changed without a deployment, each change a
 * version with who and why, restorable, and a second administrator for
 * money, retention and legal compliance. Then each setting is shown to
 * take effect from the next read after it commits, and a switch to turn its
 * feature off and never on.
 */
describe('platform settings (ADM-028 to ADM-032)', () => {
  let harness: ApplicationHarness;
  let administrators = 0;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []) =>
    harness.dataSource.query<T>(sql, parameters);

  /** A platform administrator signed in now, so a step-up is fresh. */
  const administrator = (): Promise<Person> => {
    administrators += 1;
    return staffPerson(harness, `settings-admin-${administrators}@platform.test`, [
      PlatformRole.Administrator,
    ]);
  };
  const ask = async (
    who: Person,
    key: SettingKey,
    input: Omit<SettingChangeInput, 'reason'>,
  ): Promise<SettingChangeEntity> =>
    use(RequestSettingChangeUseCase).execute(await who.subject(), key, {
      reason: REASON,
      ...input,
    });
  const approve = async (who: Person, changeId: string) =>
    use(ApproveSettingChangeUseCase).execute(await who.subject(), changeId, 'Checked and agreed.');
  const refuse = async (who: Person, changeId: string) =>
    use(RefuseSettingChangeUseCase).execute(await who.subject(), changeId, 'Not this quarter.');
  /** Applies a change, by two fresh administrators when it needs a second one. */
  const apply = async (
    key: SettingKey,
    input: Omit<SettingChangeInput, 'reason'>,
  ): Promise<SettingChangeEntity> => {
    const change = await ask(await administrator(), key, input);
    return change.state === SettingChangeState.Pending
      ? approve(await administrator(), change.id)
      : change;
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
  });

  describe('the database', () => {
    let requester: string;
    let decider: string;

    beforeEach(async () => {
      requester = (await administrator()).userId;
      decider = (await administrator()).userId;
    });

    /** A row as SQL writes it: a refused change unless told otherwise, so a value can be tried alone. */
    const insert = (fields: Record<string, unknown> = {}) => {
      const row: Record<string, unknown> = {
        id: randomUUID(),
        setting_key: SettingKey.ReservationResponseHours,
        value: '6',
        follows_environment: false,
        restores_change_id: null,
        reason: REASON,
        requested_by: requester,
        requested_at: harness.clock.now(),
        second_person_required: false,
        state: SettingChangeState.Refused,
        decided_by: decider,
        decided_at: harness.clock.now(),
        decision_reason: 'Not now.',
        version: null,
        ...fields,
      };
      return query(
        `INSERT INTO setting_changes
           (id, setting_key, value, follows_environment, restores_change_id, reason, requested_by,
            requested_at, second_person_required, state, decided_by, decided_at, decision_reason, version)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        Object.values(row),
      ).then(() => row['id'] as string);
    };
    const applied = (key: SettingKey, version: number, value = '6') =>
      insert({
        setting_key: key,
        value,
        state: SettingChangeState.Applied,
        decided_by: requester,
        decision_reason: null,
        version,
      });

    it('refuses a setting the platform does not read', async () => {
      await expect(insert({ setting_key: 'search.anything_else' })).rejects.toThrow(
        /setting_changes_key_known/,
      );
    });

    it('takes each setting’s range, as the catalogue states it, and nothing past it', async () => {
      for (const definition of SETTINGS) {
        const key = definition.key;
        const tryValue = (value: SettingValue | string) =>
          insert({ setting_key: key, value: JSON.stringify(value) });
        if (definition.kind === SettingKind.FeatureSwitch) {
          await expect(tryValue(false)).resolves.toBeDefined();
          for (const refused of [true, 0, 1, null, 'false']) {
            await expect(tryValue(refused)).rejects.toThrow(/setting_changes_value_valid/);
          }
          continue;
        }
        await expect(tryValue(definition.minimum)).resolves.toBeDefined();
        await expect(tryValue(definition.maximum)).resolves.toBeDefined();
        for (const refused of [
          definition.minimum - 1,
          definition.maximum + 1,
          definition.minimum + 0.5,
          false,
          String(definition.minimum),
        ]) {
          await expect(tryValue(refused)).rejects.toThrow(/setting_changes_value_valid/);
        }
        if (definition.nullable) {
          await expect(tryValue(null)).resolves.toBeDefined();
        } else {
          await expect(tryValue(null)).rejects.toThrow(/setting_changes_value_valid/);
        }
      }
    });

    it('holds a value and following the environment apart', async () => {
      await expect(insert({ follows_environment: true })).rejects.toThrow(
        /setting_changes_value_shape/,
      );
      await expect(insert({ value: null })).rejects.toThrow(/setting_changes_value_shape/);
      await expect(insert({ value: null, follows_environment: true })).resolves.toBeDefined();
    });

    it('never applies a two-person change on the word of the one who asked (ADM-032)', async () => {
      await expect(
        insert({
          setting_key: SettingKey.SearchPromotedMaxPercent,
          value: '10',
          second_person_required: true,
          state: SettingChangeState.Applied,
          decided_by: requester,
          decision_reason: null,
          version: 1,
        }),
      ).rejects.toThrow(/setting_changes_two_people/);
      await expect(
        insert({
          setting_key: SettingKey.SearchPromotedMaxPercent,
          value: '10',
          second_person_required: true,
          state: SettingChangeState.Applied,
          decision_reason: null,
          version: 1,
        }),
      ).resolves.toBeDefined();
    });

    it('keeps every change: nothing applied or refused is edited, nothing is removed (ADM-029)', async () => {
      const first = await applied(SettingKey.ReservationResponseHours, 1);
      const refused = await insert();
      await expect(
        query(`UPDATE setting_changes SET value = '8'::jsonb WHERE id = $1`, [first]),
      ).rejects.toThrow(/append-only/);
      await expect(
        query(`UPDATE setting_changes SET reason = 'Something else.' WHERE id = $1`, [refused]),
      ).rejects.toThrow(/append-only/);
      await expect(
        query(
          `UPDATE setting_changes SET state = 'applied', version = 2, decision_reason = NULL WHERE id = $1`,
          [refused],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(query(`DELETE FROM setting_changes WHERE id = $1`, [first])).rejects.toThrow(
        /append-only/,
      );
      // A pending change takes its decision, and nothing else in it changes.
      const pending = await insert({
        setting_key: SettingKey.SearchPromotedMaxPercent,
        value: '10',
        second_person_required: true,
        state: SettingChangeState.Pending,
        decided_by: null,
        decided_at: null,
        decision_reason: null,
      });
      await expect(
        query(
          `UPDATE setting_changes SET state = 'applied', decided_by = $2, decided_at = now(),
                  version = 1, value = '50'::jsonb WHERE id = $1`,
          [pending, decider],
        ),
      ).rejects.toThrow(/append-only/);
      await query(
        `UPDATE setting_changes SET state = 'applied', decided_by = $2, decided_at = $3, version = 1 WHERE id = $1`,
        [pending, decider, harness.clock.now()],
      );
    });

    it('numbers the applied changes of a setting 1, 2, 3, in order, never twice (ADM-029)', async () => {
      await expect(applied(SettingKey.ReservationResponseHours, 2)).rejects.toThrow(
        /setting_changes_version_in_order/,
      );
      await applied(SettingKey.ReservationResponseHours, 1);
      await expect(applied(SettingKey.ReservationResponseHours, 1)).rejects.toThrow(
        /setting_changes_version_in_order/,
      );
      await expect(applied(SettingKey.ReservationResponseHours, 3)).rejects.toThrow(
        /setting_changes_version_in_order/,
      );
      await applied(SettingKey.ReservationResponseHours, 2);
      // Another setting counts from 1.
      await applied(SettingKey.BookingHoldLimitPerGuest, 1, '2');
    });

    it('waits for one decision per setting at a time', async () => {
      const pending = {
        setting_key: SettingKey.SearchPromotedMaxPercent,
        value: '10',
        second_person_required: true,
        state: SettingChangeState.Pending,
        decided_by: null,
        decided_at: null,
        decision_reason: null,
      };
      await insert(pending);
      await expect(insert(pending)).rejects.toThrow(/setting_changes_one_pending/);
      await expect(
        insert({ ...pending, setting_key: SettingKey.SubscriptionBaselineStaffSeats }),
      ).resolves.toBeDefined();
    });

    it('restores only a change of the same setting', async () => {
      const hours = await applied(SettingKey.ReservationResponseHours, 1);
      await expect(
        insert({
          setting_key: SettingKey.BookingHoldLimitPerGuest,
          value: '6',
          restores_change_id: hours,
        }),
      ).rejects.toThrow(/setting_changes_restores_same_setting/);
      await expect(insert({ restores_change_id: hours })).resolves.toBeDefined();
    });
  });

  describe('a change (ADM-029, ADM-032)', () => {
    it('applies an operations setting at once, as its next version, audited with who and why', async () => {
      const admin = await administrator();
      const first = await ask(admin, SettingKey.ReservationResponseHours, { value: 6 });
      expect(first).toMatchObject({
        state: SettingChangeState.Applied,
        version: 1,
        value: 6,
        followsEnvironment: false,
        secondPersonRequired: false,
        requestedBy: admin.userId,
        decidedBy: admin.userId,
        reason: REASON,
      });
      const second = await ask(admin, SettingKey.ReservationResponseHours, { value: 12 });
      expect(second.version).toBe(2);
      expect(await use(PlatformSettings).wholeNumber(SettingKey.ReservationResponseHours)).toBe(12);
      const audit = await query<
        Array<{ action: string; actor_id: string; reason: string; metadata: object }>
      >(
        `SELECT action, actor_id, reason, metadata FROM audit_events
          WHERE action = $1 ORDER BY occurred_at, id`,
        [AuditAction.SettingChanged],
      );
      expect(audit).toEqual([
        expect.objectContaining({
          actor_id: admin.userId,
          reason: REASON,
          metadata: expect.objectContaining({
            key: SettingKey.ReservationResponseHours,
            version: 1,
            value: 6,
          }) as object,
        }),
        expect.objectContaining({
          metadata: expect.objectContaining({ version: 2, value: 12 }) as object,
        }),
      ]);
    });

    it('restores an earlier change, and the environment, each as a new version', async () => {
      const admin = await administrator();
      const six = await ask(admin, SettingKey.ReservationResponseHours, { value: 6 });
      await ask(admin, SettingKey.ReservationResponseHours, { value: 12 });
      const restored = await ask(admin, SettingKey.ReservationResponseHours, {
        restoresChangeId: six.id,
      });
      expect(restored).toMatchObject({ version: 3, value: 6, restoresChangeId: six.id });
      expect(await use(PlatformSettings).wholeNumber(SettingKey.ReservationResponseHours)).toBe(6);
      const environment = await ask(admin, SettingKey.ReservationResponseHours, {
        followEnvironment: true,
      });
      expect(environment).toMatchObject({ version: 4, value: null, followsEnvironment: true });
      expect(await use(PlatformSettings).wholeNumber(SettingKey.ReservationResponseHours)).toBe(
        harness.config.domain.reservationResponseSeconds / 3_600,
      );
      // Restoring the change that followed the environment follows it again.
      expect(
        await ask(admin, SettingKey.ReservationResponseHours, { restoresChangeId: environment.id }),
      ).toMatchObject({ version: 5, followsEnvironment: true });
    });

    it('refuses to restore a change never applied, or another setting’s', async () => {
      const asker = await administrator();
      const pending = await ask(asker, SettingKey.SearchPromotedMaxPercent, { value: 10 });
      const refused = await refuse(await administrator(), pending.id);
      await expect(
        ask(asker, SettingKey.SearchPromotedMaxPercent, { restoresChangeId: refused.id }),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      const hours = await ask(asker, SettingKey.ReservationResponseHours, { value: 6 });
      await expect(
        ask(asker, SettingKey.BookingHoldLimitPerGuest, { restoresChangeId: hours.id }),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      await expect(
        ask(asker, SettingKey.ReservationResponseHours, { restoresChangeId: randomUUID() }),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('refuses a value outside the range, and a switch anything but false, writing nothing', async () => {
      const admin = await administrator();
      for (const [key, value] of [
        [SettingKey.ReservationResponseHours, 0],
        [SettingKey.ReservationResponseHours, 169],
        [SettingKey.ReservationResponseHours, 1.5],
        [SettingKey.ReservationResponseHours, null],
        [SettingKey.TrackingRawRetentionHours, 25],
        [SettingKey.SearchPromotedMaxPercent, 51],
        [SettingKey.PartnerFeedSwitch, true],
        [SettingKey.ReferralTrackingSwitch, null],
      ] as const) {
        await expect(ask(admin, key, { value })).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_FAILED,
        });
      }
      await expect(
        ask(admin, SettingKey.ReservationResponseHours, { value: 6, followEnvironment: true }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await expect(ask(admin, SettingKey.ReservationResponseHours, {})).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      expect(await query(`SELECT 1 FROM setting_changes`)).toEqual([]);
    });

    it('waits for a second administrator on money, retention and legal compliance, and never takes the asker’s word (ADM-032)', async () => {
      const asker = await administrator();
      for (const [key, value] of [
        [SettingKey.SearchPromotedMaxPercent, 10],
        [SettingKey.SubscriptionBaselineStaffSeats, 3],
        [SettingKey.TrackingRawRetentionHours, 6],
        [SettingKey.PartnerFeedSwitch, false],
      ] as const) {
        const before = await use(PlatformSettings).applied(key);
        const pending = await ask(asker, key, { value });
        expect(pending).toMatchObject({
          state: SettingChangeState.Pending,
          secondPersonRequired: true,
          version: null,
          decidedBy: null,
        });
        // Nothing changes while it waits.
        expect(await use(PlatformSettings).applied(key)).toEqual(before);
        await expect(approve(asker, pending.id)).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
        await expect(ask(asker, key, { value })).rejects.toMatchObject({
          code: ErrorCode.SETTING_CHANGE_PENDING,
          httpStatus: 409,
        });
        const second = await administrator();
        const done = await approve(second, pending.id);
        expect(done).toMatchObject({
          state: SettingChangeState.Applied,
          version: 1,
          requestedBy: asker.userId,
          decidedBy: second.userId,
          decisionReason: 'Checked and agreed.',
        });
        expect((await use(PlatformSettings).applied(key))?.value).toBe(value);
        await expect(approve(await administrator(), pending.id)).rejects.toMatchObject({
          code: ErrorCode.CONFLICT,
        });
      }
      const audit = await query<Array<{ action: string; actor_id: string }>>(
        `SELECT action, actor_id FROM audit_events WHERE action IN ($1, $2) ORDER BY occurred_at, id`,
        [AuditAction.SettingChangeRequested, AuditAction.SettingChanged],
      );
      expect(audit.map((row) => row.action)).toEqual([
        AuditAction.SettingChangeRequested,
        AuditAction.SettingChanged,
        AuditAction.SettingChangeRequested,
        AuditAction.SettingChanged,
        AuditAction.SettingChangeRequested,
        AuditAction.SettingChanged,
        AuditAction.SettingChangeRequested,
        AuditAction.SettingChanged,
      ]);
      expect(audit.filter((row) => row.action === AuditAction.SettingChangeRequested)).toEqual(
        Array(4).fill({ action: AuditAction.SettingChangeRequested, actor_id: asker.userId }),
      );
    });

    it('lets the one who asked withdraw a change, which never took effect and stays in the record', async () => {
      const asker = await administrator();
      const pending = await ask(asker, SettingKey.SearchPromotedMaxPercent, { value: 0 });
      const withdrawn = await refuse(asker, pending.id);
      expect(withdrawn).toMatchObject({
        state: SettingChangeState.Refused,
        decidedBy: asker.userId,
        decisionReason: 'Not this quarter.',
        version: null,
      });
      expect(await use(PlatformSettings).applied(SettingKey.SearchPromotedMaxPercent)).toBeNull();
      await expect(refuse(asker, pending.id)).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      // The setting is free for the next change.
      expect((await ask(asker, SettingKey.SearchPromotedMaxPercent, { value: 5 })).state).toBe(
        SettingChangeState.Pending,
      );
      expect(
        await query(`SELECT state FROM setting_changes ORDER BY requested_at, id`),
      ).toHaveLength(2);
    });
  });

  describe('two administrators at once', () => {
    it('gives two changes to one setting two versions, in the order they were applied', async () => {
      const [a, b] = [await administrator(), await administrator()];
      for (let round = 0; round < 5; round += 1) {
        const changes = await Promise.all([
          ask(a, SettingKey.BookingHoldLimitPerGuest, { value: 2 }),
          ask(b, SettingKey.BookingHoldLimitPerGuest, { value: 5 }),
        ]);
        expect(changes.map((change) => change.version!).sort((x, y) => x - y)).toEqual([
          round * 2 + 1,
          round * 2 + 2,
        ]);
        const last = changes.find((change) => change.version === round * 2 + 2)!;
        expect(await use(PlatformSettings).wholeNumber(SettingKey.BookingHoldLimitPerGuest)).toBe(
          last.value,
        );
      }
    });

    it('lets one of two asking for a two-person change at once wait, and tells the other one is waiting', async () => {
      const [a, b] = [await administrator(), await administrator()];
      for (let round = 0; round < 5; round += 1) {
        const outcomes = await Promise.allSettled([
          ask(a, SettingKey.SearchPromotedMaxPercent, { value: 10 }),
          ask(b, SettingKey.SearchPromotedMaxPercent, { value: 15 }),
        ]);
        const waiting = outcomes.filter((outcome) => outcome.status === 'fulfilled');
        const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
        expect(waiting).toHaveLength(1);
        expect(refused.map((outcome) => (outcome.reason as { code: string }).code)).toEqual([
          ErrorCode.SETTING_CHANGE_PENDING,
        ]);
        await refuse(a, (waiting[0] as PromiseFulfilledResult<SettingChangeEntity>).value.id);
      }
    });

    it('lets one decision stand when an approval races a refusal', async () => {
      const [asker, approver, refuser] = [
        await administrator(),
        await administrator(),
        await administrator(),
      ];
      const decided: string[] = [];
      for (let round = 0; round < 6; round += 1) {
        const pending = await ask(asker, SettingKey.SearchPromotedMaxPercent, { value: round });
        const outcomes = await Promise.allSettled([
          approve(approver, pending.id),
          refuse(refuser, pending.id),
        ]);
        const won = outcomes.filter((outcome) => outcome.status === 'fulfilled');
        expect(won).toHaveLength(1);
        expect(
          outcomes
            .filter((outcome) => outcome.status === 'rejected')
            .map((outcome) => (outcome.reason as { code: string }).code),
        ).toEqual([ErrorCode.CONFLICT]);
        const [row] = await query<Array<{ state: string }>>(
          `SELECT state FROM setting_changes WHERE id = $1`,
          [pending.id],
        );
        expect(row!.state).toBe(
          (won[0] as PromiseFulfilledResult<SettingChangeEntity>).value.state,
        );
        decided.push(row!.state);
      }
      const versions = await query<Array<{ version: number }>>(
        `SELECT version FROM setting_changes WHERE state = 'applied' ORDER BY version`,
      );
      expect(versions.map((row) => row.version)).toEqual(
        decided.filter((state) => state === 'applied').map((_, index) => index + 1),
      );
    });
  });

  describe('each setting takes effect from the next read after it commits (ADM-028)', () => {
    it('gives a reservation request the response time in force when it is made (BOOK-045)', async () => {
      const world = await stayWorld(harness);
      const guest = await world.guest.subject();
      await apply(SettingKey.ReservationResponseHours, { value: 6 });
      const six = await requestStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 10),
        localDay(harness, 12),
      );
      expect(six.booking.respondBy!.getTime() - six.booking.createdAt.getTime()).toBe(
        6 * 3_600_000,
      );
      await apply(SettingKey.ReservationResponseHours, { followEnvironment: true });
      const later = await requestStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 22),
      );
      expect(later.booking.respondBy!.getTime() - later.booking.createdAt.getTime()).toBe(
        harness.config.domain.reservationResponseSeconds * 1_000,
      );
      // A request made before the change keeps its deadline.
      expect(six.booking.respondBy!.getTime() - six.booking.createdAt.getTime()).toBe(
        6 * 3_600_000,
      );
    });

    it('gives a hold the life, and a guest the number of holds, in force now (BOOK-014)', async () => {
      const world = await stayWorld(harness);
      const guest = await world.guest.subject();
      await apply(SettingKey.BookingHoldTtlSeconds, { value: 120 });
      await apply(SettingKey.BookingHoldLimitPerGuest, { value: 1 });
      const hold = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 10),
        localDay(harness, 12),
      );
      expect(hold.expiresAt.getTime() - hold.createdAt.getTime()).toBe(120_000);
      await expect(
        holdStay(harness, guest, world.listingId, localDay(harness, 20), localDay(harness, 22)),
      ).rejects.toMatchObject({ code: ErrorCode.HOLD_LIMIT_REACHED });
      await apply(SettingKey.BookingHoldLimitPerGuest, { value: 2 });
      const second = await holdStay(
        harness,
        guest,
        world.listingId,
        localDay(harness, 20),
        localDay(harness, 22),
      );
      expect(second.expiresAt.getTime() - second.createdAt.getTime()).toBe(120_000);
    });

    it('gives a new lead the platform’s first response time where its organization set none (LEAD-012)', async () => {
      const world = await leadWorld(harness);
      await apply(SettingKey.LeadFirstResponseMinutes, { value: 30 });
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      const { lead } = await use(GetLeadUseCase).execute(await world.agent.subject(), leadId);
      expect(lead.firstResponseDueAt.getTime() - lead.firstEnquiredAt.getTime()).toBe(30 * 60_000);
      expect(
        await use(GetLeadSettingsUseCase).execute(await world.agent.subject(), world.agency),
      ).toMatchObject({ firstResponseMinutes: 30 });
    });

    it('caps promoted results at the share in force, and only once a second administrator agrees (SEA-022)', async () => {
      const world = await catalogueWorld(harness);
      const moderator = await moderatorOf(harness);
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, world.owner, listing);
      await harness.deliverOutbox();
      const admin = await administrator();
      await use(CreateSearchPromotionUseCase).execute(await admin.subject(), {
        listingId: listing,
        startsAt: harness.clock.now(),
        endsAt: new Date(harness.clock.now().getTime() + 7 * 86_400_000),
        reason: 'Order 2027-0001.',
      });
      const placements = async () =>
        (
          await use(SearchListingsUseCase).execute(
            criteriaFrom({ intent: ListingIntent.LongTermRent }),
            { limit: 5 },
          )
        ).items.map((item) => item.placement);
      expect(await placements()).toEqual([SearchPlacement.Promoted, SearchPlacement.Organic]);

      const pending = await ask(admin, SettingKey.SearchPromotedMaxPercent, { value: 0 });
      expect(await placements()).toEqual([SearchPlacement.Promoted, SearchPlacement.Organic]);
      await approve(await administrator(), pending.id);
      expect(await placements()).toEqual([SearchPlacement.Organic]);
      // Advertising shares the cap, and says so where it is sold.
      const catalogue = await use(GetAdPlacementCatalogueUseCase).execute();
      expect(
        catalogue.placements
          .filter((placement) => placement.sharesSearchCap)
          .map((placement) => placement.maximumSharePercent),
      ).toEqual(expect.arrayContaining([0]));
      expect(
        catalogue.placements.every(
          (placement) => !placement.sharesSearchCap || placement.maximumSharePercent === 0,
        ),
      ).toBe(true);
    });

    it('gives an organization with no subscription the baseline staff seats in force (ADS-020)', async () => {
      const world = await catalogueWorld(harness);
      const seats = async () =>
        (await use(OrganizationEntitlements).of(null, world.ownerOrganization)).entitlements
          .staffSeats;
      expect(await seats()).toBe(harness.config.fees.baselineStaffSeats);
      await apply(SettingKey.SubscriptionBaselineStaffSeats, { value: 3 });
      expect(await seats()).toBe(3);
      await apply(SettingKey.SubscriptionBaselineStaffSeats, { value: null });
      expect(await seats()).toBeNull();
    });

    it('deletes raw positions after the retention in force at the purge, 24 hours at most (TRK-037, INV-C9)', async () => {
      await apply(SettingKey.TrackingRawRetentionHours, { value: 1 });
      const world = await leadWorld(harness);
      const viewing = await confirmedViewing(harness, world);
      const sessionId = await liveSession(harness, viewing, [world.seeker.userId]);
      await use(SubmitLocationSampleUseCase).execute(viewing.agent, sessionId, reading(harness, 1));
      await use(RevokeTrackingConsentUseCase).execute(viewing.agent, sessionId);
      const count = async () =>
        (
          await query<Array<{ n: number }>>(
            `SELECT count(*)::int AS n FROM tracking_samples WHERE session_id = $1`,
            [sessionId],
          )
        )[0]!.n;
      harness.clock.advanceMs(3_600_000 - 60_000);
      await use(TrackingSamplePurgeJob).run();
      expect(await count()).toBe(1);
      harness.clock.advanceMs(120_000);
      await use(TrackingSamplePurgeJob).run();
      expect(await count()).toBe(0);
    });
  });

  describe('a feature switch (ADM-030)', () => {
    it('turns the partner feed off for every partner, and back to the environment', async () => {
      const world = await catalogueWorld(harness);
      const listingId = await readyListing(harness, world, await moderatorOf(harness), 'owner');
      await publish(harness, world.owner, listingId);
      await harness.deliverOutbox();
      await entitled(harness, world.owner, world.ownerOrganization);
      const partner = await contractedPartner(harness);
      const offered = async () =>
        (
          await query<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM partner_feed_changes`)
        )[0]!.n;

      await apply(SettingKey.PartnerFeedSwitch, { value: false });
      await expect(readFeed(harness, partner.key)).rejects.toMatchObject({
        code: ErrorCode.FEATURE_DISABLED,
        httpStatus: 403,
      });
      // Its sync job offers nothing while it is off.
      await syncFeeds(harness);
      expect(await offered()).toBe(0);
      const admin = await (await administrator()).subject();
      expect(presentPartner(await use(ReadPartnersUseCase).one(admin, partner.id))).toMatchObject({
        accessRefusal: PartnerAccessRefusal.FeedOff,
      });

      await apply(SettingKey.PartnerFeedSwitch, { followEnvironment: true });
      await syncFeeds(harness);
      expect(await offered()).toBeGreaterThan(0);
      expect((await readFeed(harness, partner.key)).items).toHaveLength(1);
    });

    it('turns referral tracking off: no link, no arrival, no credit', async () => {
      const world = await leadWorld(harness);
      await harness.deliverOutbox();
      const seeker = await world.seeker.subject();
      const partner = await contractedPartner(harness);
      await referralTerms(harness, partner.id);
      const link = await listingLink(harness, partner.id, world.rentListingId);
      await arrive(harness, link, seeker);
      const credits = () => query<unknown[]>(`SELECT partner_id FROM referral_attributions`);
      const report = () =>
        use(GetPartnerReferralReportUseCase).execute(
          { key: partner.key, method: 'GET', route: PARTNER_ROUTES.referralReport },
          { from: '2027-05-01', until: '2027-06-01' },
        );

      await apply(SettingKey.ReferralTrackingSwitch, { value: false });
      await expect(arrive(harness, link, ANONYMOUS)).rejects.toMatchObject({
        code: ErrorCode.FEATURE_DISABLED,
      });
      await expect(listingLink(harness, partner.id, world.rentListingId)).rejects.toMatchObject({
        code: ErrorCode.FEATURE_DISABLED,
      });
      // Nor does the partner read its report.
      await expect(report()).rejects.toMatchObject({ code: ErrorCode.FEATURE_DISABLED });
      // A conversion while it is off is credited to nobody, then or later.
      await enquire(harness, seeker, world.rentListingId);
      await harness.deliverOutbox();
      expect(await credits()).toEqual([]);

      await apply(SettingKey.ReferralTrackingSwitch, { followEnvironment: true });
      await enquire(harness, seeker, world.saleListingId);
      await harness.deliverOutbox();
      expect(await credits()).toEqual([{ partner_id: partner.id }]);
      await expect(report()).resolves.toMatchObject({ partnerId: partner.id });
    });

    it('records who switched a flag and when, beside what the environment says', async () => {
      const off = await apply(SettingKey.PartnerFeedSwitch, { value: false });
      const page = await use(ListFeatureFlagsUseCase).execute(
        await (await administrator()).subject(),
        {},
      );
      expect(
        page.items.find((item) => item.definition.flag === FeatureFlag.PartnerFeed),
      ).toMatchObject({
        environmentEnabled: true,
        enabled: false,
        switchChange: { id: off.id, decidedBy: off.decidedBy, decidedAt: off.decidedAt },
      });
      expect(
        page.items.find((item) => item.definition.flag === FeatureFlag.LiveTracking),
      ).toMatchObject({ switchChange: null });
    });

    it('never turns channel sync on, which the environment has off', async () => {
      const admin = await administrator();
      await expect(ask(admin, SettingKey.ChannelSyncSwitch, { value: true })).rejects.toMatchObject(
        { code: ErrorCode.VALIDATION_FAILED },
      );
      await apply(SettingKey.ChannelSyncSwitch, { followEnvironment: true });
      expect(await use(PlatformSettings).featureOn('channelSync')).toBe(false);
      const adapters = await use(ListChannelAdaptersUseCase).execute(
        await (await administrator()).subject(),
        {},
      );
      expect(adapters.items.every((item) => item.featureEnabled === false)).toBe(true);
    });
  });
});

/**
 * The product owner's condition, with the environment off as production has
 * it: nothing a switch holds turns on what the environment refused.
 */
describe('a feature switch with the environment off (ADM-030, ADM-031)', () => {
  let harness: ApplicationHarness;

  // Channel sync on, the rest off: production refuses all three at boot.
  beforeAll(async () => {
    harness = await bootApplication(START, {
      partnerFeed: false,
      referralTracking: false,
      channelSync: true,
    });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
  });

  it('stays off after an administrator follows the environment, and a stored `true` is refused at the database', async () => {
    const [a, b] = [
      await staffPerson(harness, 'a@platform.test', [PlatformRole.Administrator]),
      await staffPerson(harness, 'b@platform.test', [PlatformRole.Administrator]),
    ];
    const pending = await harness.moduleRef
      .get(RequestSettingChangeUseCase)
      .execute(await a.subject(), SettingKey.PartnerFeedSwitch, {
        followEnvironment: true,
        reason: REASON,
      });
    await harness.moduleRef
      .get(ApproveSettingChangeUseCase)
      .execute(await b.subject(), pending.id, 'Agreed.');
    const settings = harness.moduleRef.get(PlatformSettings);
    expect(await settings.featureOn('partnerFeed')).toBe(false);
    expect(await settings.featureOn('referralTracking')).toBe(false);
    await expect(
      harness.dataSource.query(
        `INSERT INTO setting_changes
           (id, setting_key, value, follows_environment, reason, requested_by, requested_at,
            second_person_required, state, decided_by, decided_at, version)
         VALUES ($1, 'features.partner_feed', 'true'::jsonb, false, $2, $3, now(), true,
                 'applied', $4, now(), 2)`,
        [randomUUID(), REASON, a.userId, b.userId],
      ),
    ).rejects.toThrow(/setting_changes_value_valid/);
    const partner = await contractedPartner(harness);
    await expect(readFeed(harness, partner.key)).rejects.toMatchObject({
      code: ErrorCode.FEATURE_DISABLED,
    });
    const flags = await harness.moduleRef
      .get(ListFeatureFlagsUseCase)
      .execute(await a.subject(), {});
    expect(
      flags.items
        .filter((item) => item.definition.switchable !== null)
        .map((item) => [item.definition.flag, item.environmentEnabled, item.enabled]),
    ).toEqual([
      [FeatureFlag.PartnerFeed, false, false],
      [FeatureFlag.ChannelSync, true, true],
      [FeatureFlag.ReferralTracking, false, false],
    ]);
  });

  it('turns channel sync off where the environment has it on, and back', async () => {
    const [a, b] = [
      await staffPerson(harness, 'a@platform.test', [PlatformRole.Administrator]),
      await staffPerson(harness, 'b@platform.test', [PlatformRole.Administrator]),
    ];
    const switchTo = async (input: Omit<SettingChangeInput, 'reason'>) => {
      const pending = await harness.moduleRef
        .get(RequestSettingChangeUseCase)
        .execute(await a.subject(), SettingKey.ChannelSyncSwitch, { reason: REASON, ...input });
      await harness.moduleRef
        .get(ApproveSettingChangeUseCase)
        .execute(await b.subject(), pending.id, 'Agreed.');
    };
    const featureEnabled = async () =>
      (
        await harness.moduleRef.get(ListChannelAdaptersUseCase).execute(await a.subject(), {})
      ).items.map((item) => item.featureEnabled);
    expect(await featureEnabled()).toEqual([true]);
    await switchTo({ value: false });
    expect(await featureEnabled()).toEqual([false]);
    await switchTo({ followEnvironment: true });
    expect(await featureEnabled()).toEqual([true]);
  });
});
