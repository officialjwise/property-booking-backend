import type { Type } from '@nestjs/common';
import {
  ErrorCode,
  PlatformRole,
  SupportCaseCategory,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  GrantImpersonationConsentUseCase,
  StartImpersonationUseCase,
  SupportImpersonationGrounds,
  WithdrawImpersonationConsentUseCase,
} from '../../src/modules/support/application/impersonation';
import { OpenSupportCaseUseCase } from '../../src/modules/support/application/support-cases';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createActiveUser, createStaffMember, signIn, subjectOf } from '../support/identity-flows';

const REASON = 'The requester says the trips page shows a stay they cancelled.';

/**
 * ADM-025, held by the database: a consent is the requester's, on their own
 * case, one in force at a time; an impersonation is of that requester, under
 * a consent on that case, never of oneself, with a reason, for at most 30
 * minutes. The use-cases lock the case, so consent, its withdrawal and a
 * start never interleave.
 */
describe('viewing the site as a user, in the database (ADM-025)', () => {
  let harness: ApplicationHarness;
  let agent: UserSubject;
  let requesterId: string;
  let requester: UserSubject;
  let strangerId: string;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const query = (sql: string, parameters: unknown[] = []) =>
    harness.dataSource.query(sql, parameters);
  const openCase = async (by: UserSubject = requester) =>
    (
      await use(OpenSupportCaseUseCase).execute(by, {
        category: SupportCaseCategory.Booking,
        title: 'My trips page is wrong',
        message: 'It shows a stay I cancelled.',
      })
    ).supportCase.id;
  const grant = (caseId: string) =>
    use(GrantImpersonationConsentUseCase).execute(requester, caseId);
  const withdraw = (caseId: string) =>
    use(WithdrawImpersonationConsentUseCase).execute(requester, caseId);
  const start = (caseId: string) =>
    use(StartImpersonationUseCase).execute(agent, caseId, { reason: REASON }, ORIGIN);
  const insertImpersonation = (
    values: Partial<{
      caseId: string;
      consentId: string;
      userId: string;
      startedBy: string;
      reason: string;
      minutes: number;
      endedAt: string | null;
      endedBy: string | null;
    }>,
  ) =>
    query(
      `INSERT INTO support_impersonations
         (id, case_id, consent_id, user_id, started_by, staff_session_id, reason,
          started_at, expires_at, ended_at, ended_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6,
               now(), now() + make_interval(mins => $7), $8::timestamptz, $9)`,
      [
        values.caseId,
        values.consentId,
        values.userId ?? requesterId,
        values.startedBy ?? agent.userId,
        agent.sessionId,
        values.reason ?? REASON,
        values.minutes ?? 15,
        values.endedAt ?? null,
        values.endedBy ?? null,
      ],
    );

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
    requesterId = await createActiveUser(harness, 'requester@example.test');
    requester = await subjectOf(
      harness,
      (await signIn(harness, 'requester@example.test')).accessToken,
    );
    strangerId = await createActiveUser(harness, 'stranger@example.test');
  });

  afterAll(async () => {
    await harness.close();
  });

  it('keeps a consent to the case’s requester, one in force at a time, never withdrawn before it was given', async () => {
    const caseId = await openCase();
    await expect(
      query(
        `INSERT INTO support_impersonation_consents (id, case_id, user_id, granted_at)
         VALUES (gen_random_uuid(), $1, $2, now())`,
        [caseId, strangerId],
      ),
    ).rejects.toThrow(/support_impersonation_consents_requester/);

    const consent = await grant(caseId);
    await expect(
      query(
        `INSERT INTO support_impersonation_consents (id, case_id, user_id, granted_at)
         VALUES (gen_random_uuid(), $1, $2, now())`,
        [caseId, requesterId],
      ),
    ).rejects.toThrow(/support_impersonation_consents_one_live/);
    await expect(
      query(
        `UPDATE support_impersonation_consents
            SET withdrawn_at = granted_at - interval '1 second' WHERE id = $1`,
        [consent.id],
      ),
    ).rejects.toThrow(/support_impersonation_consents_withdrawn/);

    // Withdrawn, a new one may be given: the old stays as history.
    await withdraw(caseId);
    const again = await grant(caseId);
    expect(again.id).not.toBe(consent.id);
    const rows = (await query(
      `SELECT count(*)::int AS n FROM support_impersonation_consents WHERE case_id = $1`,
      [caseId],
    )) as { n: number }[];
    expect(rows[0]?.n).toBe(2);
  });

  it('keeps an impersonation to the consenting requester, under that case’s consent, never of oneself, with a reason, for at most 30 minutes', async () => {
    const caseId = await openCase();
    const consent = await grant(caseId);
    const otherCase = await openCase();
    const otherConsent = await grant(otherCase);
    const valid = { caseId, consentId: consent.id };

    await insertImpersonation(valid);
    await expect(insertImpersonation({ ...valid, userId: strangerId })).rejects.toThrow(
      /support_impersonations_requester/,
    );
    await expect(insertImpersonation({ ...valid, consentId: otherConsent.id })).rejects.toThrow(
      /support_impersonations_consent/,
    );
    await expect(insertImpersonation({ ...valid, startedBy: requesterId })).rejects.toThrow(
      /support_impersonations_not_own/,
    );
    await expect(insertImpersonation({ ...valid, minutes: 31 })).rejects.toThrow(
      /support_impersonations_time_limited/,
    );
    await expect(insertImpersonation({ ...valid, minutes: 0 })).rejects.toThrow(
      /support_impersonations_time_limited/,
    );
    await expect(insertImpersonation({ ...valid, reason: '  a ' })).rejects.toThrow(
      /support_impersonations_reason_length/,
    );
    await expect(
      insertImpersonation({ ...valid, endedAt: new Date().toISOString(), endedBy: null }),
    ).rejects.toThrow(/support_impersonations_ended/);
  });

  it('gives one consent when the requester gives it twice at once', async () => {
    const caseId = await openCase();
    const [first, second] = await Promise.all([grant(caseId), grant(caseId)]);
    expect(first.id).toBe(second.id);
  });

  it('never leaves a start standing on a consent withdrawn alongside it, in either order', async () => {
    for (let round = 0; round < 6; round += 1) {
      const caseId = await openCase();
      await grant(caseId);
      const [started, withdrawn] = await Promise.allSettled([start(caseId), withdraw(caseId)]);
      expect(withdrawn.status).toBe('fulfilled');
      if (started.status === 'fulfilled') {
        // The withdrawal came second: the impersonation no longer resolves.
        await expect(
          use(SupportImpersonationGrounds).resolve(
            started.value.impersonation.id,
            harness.clock.now(),
          ),
        ).resolves.toBeNull();
      } else {
        // The withdrawal came first: there was nothing to start under.
        expect(started.reason).toMatchObject({ code: ErrorCode.CONFLICT });
      }
    }
  });
});
