import {
  AuditAction,
  ErrorCode,
  NotificationKind,
  PlatformRole,
  ReportReason,
  SupportCaseCategory,
  SupportCaseEntryKind,
  SupportCaseEvent,
  SupportCaseState,
  SupportCaseSubjectType,
  type AccountWarningView,
  type CursorPage,
  type MyWarningView,
  type NotificationView,
  type SupportCaseEntryView,
  type SupportCaseView,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import {
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import { STAY_START, localDay, requestStay, stayWorld } from '../support/stay-flows';

const WARNING_REASON =
  'Your listing photographs showed a different flat from the one you advertise.';

/**
 * ADM-019, ADM-022 to ADM-024: warnings, their appeal, and support cases.
 *
 * A warning is recorded with a reason code, restricts nothing, and is told to
 * its owner with the category and the route to appeal, which is a support
 * case about it. It is withdrawn in the record, never deleted. A support case
 * carries a subject, a requester, a category, a state, an assignee and a
 * history nobody edits; the requester never sees staff notes or who on staff
 * has it.
 */
describe('warnings, appeals and support cases (ADM-019, ADM-022 to ADM-024, e2e)', () => {
  let harness: HttpApplicationHarness;
  let alice: Person;
  let bob: Person;
  let support: Person;
  let secondSupport: Person;
  let administrator: Person;
  let moderator: Person;

  const http = () => harness.http();
  const as = (who: Person) => `Bearer ${who.accessToken}`;

  const warn = (by: Person, userId: string, reasonCode: string = ReportReason.Misleading) =>
    http()
      .post(api(`/admin/users/${userId}/warnings`))
      .set('Authorization', as(by))
      .send({ reasonCode, reason: WARNING_REASON });
  const withdraw = (by: Person, warningId: string) =>
    http()
      .post(api(`/admin/warnings/${warningId}/withdrawals`))
      .set('Authorization', as(by))
      .send({ reason: 'Upheld on appeal: the photographs were of the right flat.' });
  const openCase = (by: Person, body: Record<string, unknown>) =>
    http()
      .post(api('/support-cases'))
      .set('Authorization', as(by))
      .send({ title: 'Help with my account', message: 'Something is wrong.', ...body });
  const write = (by: Person, caseId: string, body: string, internal?: boolean) =>
    http()
      .post(api(`/support-cases/${caseId}/entries`))
      .set('Authorization', as(by))
      .send(internal === undefined ? { body } : { body, internal });
  const update = (by: Person, caseId: string, body: Record<string, unknown>) =>
    http()
      .patch(api(`/admin/support-cases/${caseId}`))
      .set('Authorization', as(by))
      .send(body);
  const entries = async (by: Person, caseId: string) =>
    (
      (
        await http()
          .get(api(`/support-cases/${caseId}/entries`))
          .set('Authorization', as(by))
          .expect(200)
      ).body as CursorPage<SupportCaseEntryView>
    ).items;
  const audit = (action: string) =>
    harness.dataSource.getRepository(AuditEventEntity).find({ where: { action } });
  const securityNotices = async (who: Person) =>
    (
      (await http().get(api('/me/notifications')).set('Authorization', as(who)).expect(200))
        .body as CursorPage<NotificationView>
    ).items.filter((notification) => notification.kind === NotificationKind.Security);

  beforeAll(async () => {
    harness = await bootHttpApplication(STAY_START);
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set(STAY_START);
    alice = await person(harness, 'alice@example.test');
    bob = await person(harness, 'bob@example.test');
    support = await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent]);
    secondSupport = await staffPerson(harness, 'second.support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    administrator = await staffPerson(harness, 'administrator@platform.test', [
      PlatformRole.Administrator,
    ]);
    moderator = await staffPerson(harness, 'content.moderator@platform.test', [
      PlatformRole.Moderator,
    ]);
    await harness.deliverOutbox();
    harness.mail.clear();
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('warnings (ADM-019, ADM-022, ADM-023)', () => {
    it('records a warning with its reason code, restricts nothing, and tells the person the category and how to appeal', async () => {
      const warning = (await warn(support, alice.userId).expect(201)).body as AccountWarningView;
      expect(warning).toMatchObject({
        userId: alice.userId,
        reasonCode: ReportReason.Misleading,
        reason: WARNING_REASON,
        issuedBy: support.userId,
        withdrawnAt: null,
      });

      // Nothing is restricted: the account still works.
      await http().get(api('/me')).set('Authorization', as(alice)).expect(200);

      await harness.deliverOutbox();
      const notice = (await securityNotices(alice)).find(
        (notification) => notification.details['notice'] === 'account_warned',
      );
      expect(notice?.details).toEqual({
        notice: 'account_warned',
        warningId: warning.id,
        reasonCode: ReportReason.Misleading,
      });
      const [email] = harness.mail.messagesTo('alice@example.test');
      expect(email?.subject).toBe('A warning on your account');
      expect(email?.text).toContain('The reason: misleading information.');
      expect(email?.text).toContain('you can appeal: open a support case about this warning');

      const [row] = await audit(AuditAction.UserWarned);
      expect(row).toMatchObject({
        actorId: support.userId,
        targetType: 'user',
        targetId: alice.userId,
        reason: WARNING_REASON,
        metadata: { warningId: warning.id, reasonCode: ReportReason.Misleading },
      });

      const mine = (
        await http().get(api('/me/warnings')).set('Authorization', as(alice)).expect(200)
      ).body as CursorPage<MyWarningView>;
      expect(mine.items).toEqual([
        {
          id: warning.id,
          reasonCode: ReportReason.Misleading,
          reason: WARNING_REASON,
          issuedAt: warning.issuedAt,
          withdrawnAt: null,
          withdrawalReason: null,
        },
      ]);
      // Nobody else's warnings, and no member of staff named.
      expect(JSON.stringify(mine)).not.toContain(support.userId);
      const bobs = (await http().get(api('/me/warnings')).set('Authorization', as(bob)).expect(200))
        .body as CursorPage<MyWarningView>;
      expect(bobs.items).toEqual([]);
    });

    it('requires a reason code, and lets only the staff who may restrict the account give one', async () => {
      const missing = await http()
        .post(api(`/admin/users/${alice.userId}/warnings`))
        .set('Authorization', as(support))
        .send({ reason: WARNING_REASON })
        .expect(422);
      expect((missing.body as { error: { code: string } }).error.code).toBe(
        ErrorCode.VALIDATION_FAILED,
      );
      await warn(support, alice.userId, 'rudeness').expect(422);

      for (const refused of [bob, moderator]) {
        expect(
          ((await warn(refused, alice.userId).expect(403)).body as { error: { code: string } })
            .error.code,
        ).toBe(ErrorCode.FORBIDDEN);
      }
      // Never oneself, and a staff account only by an administrator.
      await warn(support, support.userId).expect(403);
      await warn(support, secondSupport.userId).expect(403);
      await warn(administrator, secondSupport.userId).expect(201);
      await warn(support, '00000000-0000-4000-8000-000000000000').expect(404);
      expect(await audit(AuditAction.UserWarned)).toHaveLength(1);
    });

    it('withdraws a warning in the record, tells the person, and never withdraws it twice', async () => {
      const warning = (await warn(support, alice.userId).expect(201)).body as AccountWarningView;
      await harness.deliverOutbox();
      harness.mail.clear();

      // The person warned cannot withdraw it.
      await withdraw(alice, warning.id).expect(403);
      const withdrawn = (await withdraw(secondSupport, warning.id).expect(201))
        .body as AccountWarningView;
      expect(withdrawn).toMatchObject({
        id: warning.id,
        withdrawnBy: secondSupport.userId,
        withdrawalReason: 'Upheld on appeal: the photographs were of the right flat.',
      });
      expect(withdrawn.withdrawnAt).not.toBeNull();
      await withdraw(support, warning.id).expect(409);

      await harness.deliverOutbox();
      expect(harness.mail.messagesTo('alice@example.test').map((email) => email.subject)).toEqual([
        'A warning on your account was withdrawn',
      ]);
      const [mine] = (
        (await http().get(api('/me/warnings')).set('Authorization', as(alice)).expect(200))
          .body as CursorPage<MyWarningView>
      ).items;
      expect(mine).toMatchObject({ id: warning.id, withdrawnAt: withdrawn.withdrawnAt });
      expect(await audit(AuditAction.UserWarningWithdrawn)).toHaveLength(1);

      // Both stay in the staff list; `withdrawn=false` shows what still stands.
      await warn(support, alice.userId).expect(201);
      const all = (
        await http()
          .get(api('/admin/warnings'))
          .query({ userId: alice.userId })
          .set('Authorization', as(administrator))
          .expect(200)
      ).body as CursorPage<AccountWarningView>;
      expect(all.items).toHaveLength(2);
      const standing = (
        await http()
          .get(api('/admin/warnings'))
          .query({ userId: alice.userId, withdrawn: 'false' })
          .set('Authorization', as(administrator))
          .expect(200)
      ).body as CursorPage<AccountWarningView>;
      expect(standing.items.map((item) => item.withdrawnAt)).toEqual([null]);
      await http().get(api('/admin/warnings')).set('Authorization', as(moderator)).expect(403);
    });
  });

  describe('appeals (ADM-022)', () => {
    it('lets the person appeal their own warning, once at a time, and only theirs', async () => {
      const warning = (await warn(support, alice.userId).expect(201)).body as AccountWarningView;
      const subject = { type: SupportCaseSubjectType.Warning, id: warning.id };

      const appeal = (
        await openCase(alice, { category: SupportCaseCategory.Appeal, subject }).expect(201)
      ).body as SupportCaseView;
      expect(appeal).toMatchObject({
        requesterId: alice.userId,
        category: SupportCaseCategory.Appeal,
        subject,
        state: SupportCaseState.Open,
        assigneeId: null,
      });
      await openCase(alice, { category: SupportCaseCategory.Appeal, subject }).expect(409);
      // Someone else's warning does not exist, as far as they are told.
      await openCase(bob, { category: SupportCaseCategory.Appeal, subject }).expect(404);
      // An appeal names a warning, and only an appeal does.
      await openCase(alice, { category: SupportCaseCategory.Appeal }).expect(422);
      await openCase(alice, { category: SupportCaseCategory.Account, subject }).expect(422);

      // Upheld: the warning is withdrawn and the appeal resolved; a later one may be opened.
      await withdraw(secondSupport, warning.id).expect(201);
      await update(secondSupport, appeal.id, { state: SupportCaseState.Resolved }).expect(200);
      // A minute on, so the queue's oldest-first order does not fall to the ids.
      harness.clock.advanceMinutes(1);
      await openCase(alice, { category: SupportCaseCategory.Appeal, subject }).expect(201);

      const appeals = (
        await http()
          .get(api('/admin/support-cases'))
          .query({ subjectType: SupportCaseSubjectType.Warning, subjectId: warning.id })
          .set('Authorization', as(support))
          .expect(200)
      ).body as CursorPage<SupportCaseView>;
      expect(appeals.items.map((item) => item.state)).toEqual([
        SupportCaseState.Resolved,
        SupportCaseState.Open,
      ]);
    });
  });

  describe('support cases (ADM-024)', () => {
    it('carries a subject, a requester, a category, a state, an assignee and the whole history', async () => {
      const opened = (await openCase(alice, { category: SupportCaseCategory.Account }).expect(201))
        .body as SupportCaseView;
      expect(opened).toMatchObject({
        requesterId: alice.userId,
        category: SupportCaseCategory.Account,
        subject: { type: SupportCaseSubjectType.Account, id: alice.userId },
        title: 'Help with my account',
        state: SupportCaseState.Open,
        assigneeId: null,
        resolvedAt: null,
      });

      const queue = (
        await http()
          .get(api('/admin/support-cases'))
          .query({ unassigned: 'true', state: SupportCaseState.Open })
          .set('Authorization', as(support))
          .expect(200)
      ).body as CursorPage<SupportCaseView>;
      expect(queue.items.map((item) => item.id)).toEqual([opened.id]);

      harness.clock.advanceSeconds(60);
      const assigned = (
        await update(support, opened.id, { assigneeId: secondSupport.userId }).expect(200)
      ).body as SupportCaseView;
      expect(assigned.assigneeId).toBe(secondSupport.userId);
      harness.clock.advanceSeconds(60);
      await write(secondSupport, opened.id, 'Which device are you using?').expect(201);
      harness.clock.advanceSeconds(60);
      await write(secondSupport, opened.id, 'Probably the old app version.', true).expect(201);
      harness.clock.advanceSeconds(60);
      await update(secondSupport, opened.id, { state: SupportCaseState.WaitingOnRequester }).expect(
        200,
      );
      harness.clock.advanceSeconds(60);
      // The requester's answer opens it again, and says so.
      const reply = (await write(alice, opened.id, 'An Android phone.').expect(201))
        .body as SupportCaseEntryView;
      expect(reply).toMatchObject({
        kind: SupportCaseEntryKind.Message,
        fromStaff: false,
        authorId: alice.userId,
        details: { state: SupportCaseState.Open },
      });
      harness.clock.advanceSeconds(60);
      const resolved = (
        await update(secondSupport, opened.id, {
          state: SupportCaseState.Resolved,
        }).expect(200)
      ).body as SupportCaseView;
      expect(resolved.resolvedAt).not.toBeNull();

      // Staff see everything, in order, with who did it.
      const staffSees = await entries(support, opened.id);
      expect(
        staffSees.map((entry) => [entry.kind, entry.event, entry.fromStaff, entry.authorId]),
      ).toEqual([
        [SupportCaseEntryKind.Message, null, false, alice.userId],
        [SupportCaseEntryKind.Event, SupportCaseEvent.Assigned, true, support.userId],
        [SupportCaseEntryKind.Message, null, true, secondSupport.userId],
        [SupportCaseEntryKind.Note, null, true, secondSupport.userId],
        [SupportCaseEntryKind.Event, SupportCaseEvent.StateChanged, true, secondSupport.userId],
        [SupportCaseEntryKind.Message, null, false, alice.userId],
        [SupportCaseEntryKind.Event, SupportCaseEvent.StateChanged, true, secondSupport.userId],
      ]);
      expect(staffSees[1]?.details).toEqual({ assigneeId: secondSupport.userId });

      // The requester never sees a note, an assignment, or who on staff did anything.
      const requesterSees = await entries(alice, opened.id);
      expect(
        requesterSees.map((entry) => [entry.kind, entry.event, entry.authorId, entry.details]),
      ).toEqual([
        [SupportCaseEntryKind.Message, null, alice.userId, {}],
        [SupportCaseEntryKind.Message, null, null, {}],
        [
          SupportCaseEntryKind.Event,
          SupportCaseEvent.StateChanged,
          null,
          { state: SupportCaseState.WaitingOnRequester },
        ],
        [SupportCaseEntryKind.Message, null, alice.userId, { state: SupportCaseState.Open }],
        [
          SupportCaseEntryKind.Event,
          SupportCaseEvent.StateChanged,
          null,
          { state: SupportCaseState.Resolved },
        ],
      ]);
      const asRequester = (
        await http()
          .get(api(`/support-cases/${opened.id}`))
          .set('Authorization', as(alice))
          .expect(200)
      ).body as SupportCaseView;
      expect(asRequester).toMatchObject({ state: SupportCaseState.Resolved, assigneeId: null });
      expect(JSON.stringify([requesterSees, asRequester])).not.toContain(secondSupport.userId);

      // Each staff change is in the audit trail.
      const changes = await audit(AuditAction.SupportCaseUpdated);
      expect(changes.map((row) => row.metadata)).toEqual(
        expect.arrayContaining([
          { assigneeId: secondSupport.userId },
          { from: SupportCaseState.Open, state: SupportCaseState.WaitingOnRequester },
          { from: SupportCaseState.Open, state: SupportCaseState.Resolved },
        ]),
      );
      expect(changes).toHaveLength(3);

      // A message on a resolved case opens it again.
      await write(alice, opened.id, 'It happened again.').expect(201);
      const mine = (
        await http().get(api('/me/support-cases')).set('Authorization', as(alice)).expect(200)
      ).body as CursorPage<SupportCaseView>;
      expect(mine.items).toEqual([
        expect.objectContaining({ id: opened.id, state: SupportCaseState.Open, resolvedAt: null }),
      ]);
    });

    it('is not there for anyone else, and only support staff annotate, move or assign it', async () => {
      const opened = (await openCase(alice, { category: SupportCaseCategory.Billing }).expect(201))
        .body as SupportCaseView;

      for (const stranger of [bob, moderator]) {
        await http()
          .get(api(`/support-cases/${opened.id}`))
          .set('Authorization', as(stranger))
          .expect(404);
        await write(stranger, opened.id, 'Hello').expect(404);
      }
      // The requester writes messages, never notes, and never moves the case.
      await write(alice, opened.id, 'A note to myself', true).expect(403);
      await update(alice, opened.id, { state: SupportCaseState.Resolved }).expect(403);
      await http().get(api('/admin/support-cases')).set('Authorization', as(alice)).expect(403);

      // Only active support staff, and never the requester, take a case.
      for (const assigneeId of [bob.userId, moderator.userId, alice.userId]) {
        const refused = await update(support, opened.id, { assigneeId }).expect(422);
        expect((refused.body as { error: { code: string } }).error.code).toBe(
          ErrorCode.VALIDATION_FAILED,
        );
      }
      await update(support, opened.id, { assigneeId: administrator.userId }).expect(200);
      const taken = (await update(support, opened.id, { assigneeId: null }).expect(200))
        .body as SupportCaseView;
      expect(taken.assigneeId).toBeNull();
      await update(support, opened.id, { state: 'closed' }).expect(422);
    });

    it('treats a member of staff with a case of their own as its requester', async () => {
      const own = (await openCase(support, { category: SupportCaseCategory.Other }).expect(201))
        .body as SupportCaseView;
      await update(support, own.id, { state: SupportCaseState.Resolved }).expect(403);
      await write(support, own.id, 'A note', true).expect(403);
      await write(support, own.id, 'A message').expect(201);
      await update(secondSupport, own.id, { assigneeId: secondSupport.userId }).expect(200);
      const seen = (
        await http()
          .get(api(`/support-cases/${own.id}`))
          .set('Authorization', as(support))
          .expect(200)
      ).body as SupportCaseView;
      expect(seen.assigneeId).toBeNull();
    });

    it('opens a case only about an organization the requester belongs to', async () => {
      const organizationId = await createOrganization(harness, alice);
      await openCase(alice, {
        category: SupportCaseCategory.Account,
        subject: { type: SupportCaseSubjectType.Organization, id: organizationId },
      }).expect(201);
      await openCase(bob, {
        category: SupportCaseCategory.Account,
        subject: { type: SupportCaseSubjectType.Organization, id: organizationId },
      }).expect(404);
      await openCase(bob, {
        category: SupportCaseCategory.Account,
        subject: { type: SupportCaseSubjectType.Account, id: alice.userId },
      }).expect(404);
    });
  });

  describe('a case about a reservation (ADM-024)', () => {
    it('lets the guest and the listing organization open one, and nobody else', async () => {
      const world = await stayWorld(harness);
      const reservation = await requestStay(
        harness,
        await world.guest.subject(),
        world.listingId,
        localDay(harness, 10),
        localDay(harness, 12),
      );
      const subject = { type: SupportCaseSubjectType.Booking, id: reservation.booking.id };

      await openCase(world.guest, { category: SupportCaseCategory.Booking, subject }).expect(201);
      await openCase(world.agent, { category: SupportCaseCategory.Booking, subject }).expect(201);
      await openCase(bob, { category: SupportCaseCategory.Booking, subject }).expect(404);
      await openCase(bob, {
        category: SupportCaseCategory.Booking,
        subject: {
          type: SupportCaseSubjectType.Booking,
          id: '00000000-0000-4000-8000-000000000000',
        },
      }).expect(404);
    });
  });
});
