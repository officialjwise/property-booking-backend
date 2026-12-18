import type { Type } from '@nestjs/common';
import {
  ErrorCode,
  PlatformRole,
  ReportReason,
  SupportCaseCategory,
  SupportCaseState,
  SupportCaseSubjectType,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  WarnAccountUseCase,
  WithdrawWarningUseCase,
} from '../../src/modules/identity/application/administration/warnings';
import {
  OpenSupportCaseUseCase,
  UpdateSupportCaseUseCase,
  WriteSupportCaseEntryUseCase,
} from '../../src/modules/support/application/support-cases';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createActiveUser, createStaffMember, signIn, subjectOf } from '../support/identity-flows';

const REASON = 'Your listing photographs showed a different flat.';

/**
 * ADM-019, ADM-022 to ADM-024, held by the database: a warning is never one's
 * own and is withdrawn whole; a case's history is never edited; an appeal
 * names a warning, and a warning has one open appeal, whoever races to open a
 * second.
 */
describe('warnings and support cases in the database (ADM-019, ADM-022 to ADM-024)', () => {
  let harness: ApplicationHarness;
  let agent: UserSubject;
  let personId: string;
  let personSubject: UserSubject;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const query = (sql: string, parameters: unknown[] = []) =>
    harness.dataSource.query(sql, parameters);

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    const member = await createStaffMember(harness, 'agent@example.test', [
      PlatformRole.SupportAgent,
    ]);
    agent = await subjectOf(harness, member.tokens.accessToken);
    personId = await createActiveUser(harness, 'person@example.test');
    personSubject = await subjectOf(
      harness,
      (await signIn(harness, 'person@example.test')).accessToken,
    );
  });

  afterAll(async () => {
    await harness.close();
  });

  const warn = () =>
    use(WarnAccountUseCase).execute(
      agent,
      personId,
      { reasonCode: ReportReason.Misleading, reason: REASON },
      ORIGIN,
    );
  const appeal = (warningId: string) =>
    use(OpenSupportCaseUseCase).execute(personSubject, {
      category: SupportCaseCategory.Appeal,
      subject: { type: SupportCaseSubjectType.Warning, id: warningId as never },
      title: 'I did nothing wrong',
      message: 'The photographs were of my flat.',
    });

  it('refuses a warning of oneself, a half-withdrawn warning, or an unknown reason code', async () => {
    const warning = await warn();
    await expect(
      query(
        `INSERT INTO account_warnings (id, user_id, reason_code, reason, issued_by, issued_at)
         VALUES (gen_random_uuid(), $1, 'spam', 'Myself', $1, now())`,
        [agent.userId],
      ),
    ).rejects.toThrow(/account_warnings_not_own/);
    await expect(
      query(
        `INSERT INTO account_warnings (id, user_id, reason_code, reason, issued_by, issued_at)
         VALUES (gen_random_uuid(), $1, 'rudeness', 'Unknown', $2, now())`,
        [personId, agent.userId],
      ),
    ).rejects.toThrow(/account_warnings_reason_code_valid/);
    await expect(
      query(`UPDATE account_warnings SET withdrawn_at = now() WHERE id = $1`, [warning.id]),
    ).rejects.toThrow(/account_warnings_withdrawn/);
    await expect(
      query(
        `UPDATE account_warnings
            SET withdrawn_at = now(), withdrawn_by = user_id, withdrawal_reason = 'By myself'
          WHERE id = $1`,
        [warning.id],
      ),
    ).rejects.toThrow(/account_warnings_not_own/);
  });

  it('withdraws a warning once when two people withdraw it at once', async () => {
    const warning = await warn();
    const other = await createStaffMember(harness, 'other@example.test', [
      PlatformRole.Administrator,
    ]);
    const otherSubject = await subjectOf(harness, other.tokens.accessToken);
    const results = await Promise.allSettled(
      [agent, otherSubject].map((by) =>
        use(WithdrawWarningUseCase).execute(by, warning.id, 'Upheld on appeal.', ORIGIN),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const [refused] = results.filter((result) => result.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({ code: ErrorCode.CONFLICT });
    const audited = await query(
      `SELECT count(*)::int AS count FROM audit_events WHERE action = 'user.warning_withdrawn'`,
    );
    expect(audited).toEqual([{ count: 1 }]);
  });

  it('opens one appeal of a warning when two are opened at once', async () => {
    const warning = await warn();
    const results = await Promise.allSettled([appeal(warning.id), appeal(warning.id)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const [refused] = results.filter((result) => result.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({ code: ErrorCode.CONFLICT });
    const open = await query(
      `SELECT count(*)::int AS count FROM support_cases WHERE subject_id = $1`,
      [warning.id],
    );
    expect(open).toEqual([{ count: 1 }]);
  });

  it('refuses a second open appeal, an appeal of anything but a warning, and a requester assigned their own case', async () => {
    const warning = await warn();
    const opened = await appeal(warning.id);
    const insertCase = (category: string, subjectType: string, subjectId: string) =>
      query(
        `INSERT INTO support_cases
           (id, requester_id, category, subject_type, subject_id, title, created_at, last_activity_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'A case', now(), now())`,
        [personId, category, subjectType, subjectId],
      );
    await expect(insertCase('appeal', 'warning', warning.id)).rejects.toThrow(
      /support_cases_one_open_appeal/,
    );
    await expect(insertCase('appeal', 'account', personId)).rejects.toThrow(
      /support_cases_appeal_names_warning/,
    );
    await expect(insertCase('other', 'warning', warning.id)).rejects.toThrow(
      /support_cases_appeal_names_warning/,
    );
    await expect(
      query(`UPDATE support_cases SET assignee_id = requester_id WHERE id = $1`, [
        opened.supportCase.id,
      ]),
    ).rejects.toThrow(/support_cases_not_own/);
    await expect(
      query(`UPDATE support_cases SET state = 'resolved' WHERE id = $1`, [opened.supportCase.id]),
    ).rejects.toThrow(/support_cases_resolved/);

    // Resolved, it no longer blocks another.
    await use(UpdateSupportCaseUseCase).execute(agent, opened.supportCase.id, {
      state: SupportCaseState.Resolved,
    });
    await expect(appeal(warning.id)).resolves.toBeDefined();
  });

  it('keeps every entry of a case as it was written, and lets only staff write a note', async () => {
    const opened = await use(OpenSupportCaseUseCase).execute(personSubject, {
      category: SupportCaseCategory.Account,
      title: 'Help',
      message: 'Something is wrong.',
    });
    await use(WriteSupportCaseEntryUseCase).execute(agent, opened.supportCase.id, 'A note', true);
    const caseId = opened.supportCase.id;

    await expect(
      query(`UPDATE support_case_entries SET body = 'Rewritten' WHERE case_id = $1`, [caseId]),
    ).rejects.toThrow(/support_case_entries is append-only, UPDATE is not permitted/);
    await expect(
      query(`DELETE FROM support_case_entries WHERE case_id = $1`, [caseId]),
    ).rejects.toThrow(/support_case_entries is append-only, DELETE is not permitted/);
    const insertEntry = (
      kind: string,
      fromStaff: boolean,
      body: string | null,
      event: string | null,
    ) =>
      query(
        `INSERT INTO support_case_entries (id, case_id, author_id, from_staff, kind, body, event, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, now())`,
        [caseId, personId, fromStaff, kind, body, event],
      );
    await expect(insertEntry('note', false, 'Mine', null)).rejects.toThrow(
      /support_case_entries_notes_are_staff/,
    );
    await expect(insertEntry('message', false, null, null)).rejects.toThrow(
      /support_case_entries_entry_shape/,
    );
    await expect(insertEntry('event', true, 'Words', 'state_changed')).rejects.toThrow(
      /support_case_entries_entry_shape/,
    );
    const kept = await query(
      `SELECT kind, body FROM support_case_entries WHERE case_id = $1 ORDER BY created_at, kind`,
      [caseId],
    );
    expect(kept).toEqual([
      { kind: 'message', body: 'Something is wrong.' },
      { kind: 'note', body: 'A note' },
    ]);
  });
});
