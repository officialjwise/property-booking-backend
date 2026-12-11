import {
  AuditAction,
  ErrorCode,
  OrganizationRole,
  PayoutMethod,
  PlatformRole,
  VerificationStatus,
  VerificationSubjectType,
  type SetPayoutBeneficiaryRequest,
} from '@officialjwise/property-booking-contracts';
import { presentBeneficiary } from '../../src/modules/payouts/api/presenters';
import {
  GetPayoutBeneficiaryUseCase,
  SetPayoutBeneficiaryUseCase,
} from '../../src/modules/payouts/application/beneficiaries';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import { approve, submittedCase, verifyOrganization } from '../support/verification-flows';

const DETAILS: SetPayoutBeneficiaryRequest = {
  method: PayoutMethod.BankAccount,
  accountHolder: 'Coastline Stays Ltd',
  institutionCode: 'GCB',
  accountNumber: '4410023456789012',
};

/**
 * Phase 7 slice 5a: where an organization's payouts go (PAY-049). Real
 * PostgreSQL; the provider is the deterministic sandbox, which keeps the
 * account number so the platform never has to.
 */
describe('payout beneficiaries (PAY-049)', () => {
  let h: ApplicationHarness;
  let admin: Person;
  let secondAdmin: Person;
  let financeMember: Person;
  let agent: Person;
  let outsider: Person;
  let officer: Person;
  let organizationId: string;

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    h = await bootApplication('2027-03-01T09:00:00.000Z', { guestPayments: true });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await truncateAll(h.dataSource);
    h.clock.set('2027-03-01T09:00:00.000Z');
    admin = await person(h, 'admin@coastline.test');
    organizationId = await createOrganization(h, admin);
    secondAdmin = await person(h, 'second@coastline.test');
    await addMember(h, admin, organizationId, secondAdmin, OrganizationRole.Administrator);
    financeMember = await person(h, 'books@coastline.test');
    await addMember(h, admin, organizationId, financeMember, OrganizationRole.Finance);
    agent = await person(h, 'agent@coastline.test');
    await addMember(h, admin, organizationId, agent, OrganizationRole.Agent);
    const otherFounder = await person(h, 'founder@elsewhere.test');
    await createOrganization(h, otherFounder);
    outsider = otherFounder;
    officer = await staffPerson(h, 'officer@platform.test', [PlatformRole.VerificationOfficer]);
    await verifyOrganization(h, admin, officer, organizationId);
    h.mail.clear();
  });

  const set = async (who: Person, details: SetPayoutBeneficiaryRequest = DETAILS) =>
    h.moduleRef
      .get(SetPayoutBeneficiaryUseCase)
      .execute(await who.subject(), organizationId, details);
  const get = async (who: Person) =>
    h.moduleRef.get(GetPayoutBeneficiaryUseCase).execute(await who.subject(), organizationId);
  const query = <T>(sql: string, args: unknown[] = []) => h.dataSource.query<T[]>(sql, args);

  /** A payout verification of the organization, submitted and approved now. */
  async function verifyPayouts(): Promise<string> {
    const caseId = await submittedCase(
      h,
      admin,
      organizationId,
      VerificationSubjectType.PayoutBeneficiary,
      organizationId,
    );
    await approve(h, officer, caseId);
    return caseId;
  }

  it('keeps only the last four digits and the provider’s reference, never the account number', async () => {
    const standing = await set(admin);
    expect(presentBeneficiary(standing)).toMatchObject({
      organizationId,
      version: 1,
      method: PayoutMethod.BankAccount,
      accountHolder: 'Coastline Stays Ltd',
      institutionCode: 'GCB',
      accountEnding: '9012',
      payoutsSuspended: true,
    });
    const [row] = await query<{ provider_reference: string }>(
      'SELECT provider_reference FROM payout_beneficiaries WHERE organization_id = $1',
      [organizationId],
    );
    expect(row!.provider_reference).toMatch(/^sbx_bf_[0-9a-f]{24}$/);
    // Nowhere in the database: not the row, the audit record or the outbox.
    await h.deliverOutbox();
    for (const table of ['payout_beneficiaries', 'audit_events', 'outbox_events']) {
      const [found] = await query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table} t WHERE row_to_json(t)::text LIKE $1`,
        [`%${DETAILS.accountNumber}%`],
      );
      expect({ table, count: found!.count }).toEqual({ table, count: 0 });
    }
    expect(JSON.stringify(presentBeneficiary(await get(admin)))).not.toContain(
      DETAILS.accountNumber,
    );
  });

  it('suspends payouts until a verification approved after the details, and again when they change', async () => {
    // An approval from before any details were set approved other details.
    await verifyPayouts();
    h.clock.advanceMs(60_000);
    await set(admin);
    expect((await get(admin)).verified).toBe(false);

    // Setting the details ended that approval. One approved for these details lifts the suspension.
    h.clock.advanceMs(60_000);
    const fresh = await submittedCaseAfterEnding();
    await approve(h, officer, fresh);
    expect((await get(admin)).verified).toBe(true);
    expect(presentBeneficiary(await get(financeMember)).payoutsSuspended).toBe(false);

    // A case submitted before a change and approved after it approved the old details.
    h.clock.advanceMs(30_000);
    await set(admin, { ...DETAILS, accountNumber: '7777770007' });
    const stale = await submittedCaseAfterEnding();
    h.clock.advanceMs(30_000);
    await set(admin);
    await approve(h, officer, stale);
    expect((await get(admin)).verified).toBe(false);
    const current = await submittedCaseAfterEnding();
    await approve(h, officer, current);
    expect((await get(admin)).verified).toBe(true);

    // New details: the old version is kept, superseded; the approval ends; every
    // administrator is told by email, and nobody else is.
    h.clock.advanceMs(60_000);
    const changed = await set(secondAdmin, { ...DETAILS, accountNumber: '0244123456' });
    expect(changed.beneficiary).toMatchObject({ version: 4, accountEnding: '3456' });
    expect(presentBeneficiary(changed).payoutsSuspended).toBe(true);
    expect(
      await query(
        `SELECT version, status, account_ending FROM payout_beneficiaries
          WHERE organization_id = $1 ORDER BY version`,
        [organizationId],
      ),
    ).toEqual([
      { version: 1, status: 'superseded', account_ending: '9012' },
      { version: 2, status: 'superseded', account_ending: '0007' },
      { version: 3, status: 'superseded', account_ending: '9012' },
      { version: 4, status: 'current', account_ending: '3456' },
    ]);
    const ended = await query<{ status: string }>(
      'SELECT status FROM verification_cases WHERE id = ANY($1::uuid[])',
      [[fresh, stale, current]],
    );
    expect(ended.map((row) => row.status)).toEqual([
      VerificationStatus.Expired,
      VerificationStatus.Expired,
      VerificationStatus.Expired,
    ]);
    expect((await get(admin)).verified).toBe(false);

    await h.deliverOutbox();
    const told = (who: Person) =>
      h.mail.messagesTo(who.email).filter((m) => m.template === 'payout_details_changed');
    expect(told(admin)).toHaveLength(4);
    expect(told(secondAdmin)).toHaveLength(4);
    expect(told(financeMember)).toHaveLength(0);
    expect(told(agent)).toHaveLength(0);
    expect(told(admin)[3]!.text).toContain('ending 3456');

    const [audit] = await query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE action = $1 ORDER BY occurred_at DESC LIMIT 1`,
      [AuditAction.PayoutBeneficiaryChanged],
    );
    expect(audit!.metadata).toMatchObject({
      version: 4,
      previousVersion: 3,
      accountEnding: '3456',
      approvalsEnded: 2,
    });
  });

  it('lets only an administrator, freshly re-authenticated, change them; finance members read', async () => {
    await expect(set(agent)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(set(financeMember)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(set(outsider)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    // Nothing reached the table.
    expect(await query('SELECT id FROM payout_beneficiaries')).toEqual([]);

    await set(admin);
    expect((await get(financeMember)).beneficiary.version).toBe(1);
    await expect(get(agent)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(get(outsider)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    // Six minutes after signing in, an administrator must prove it is them again.
    h.clock.advanceMs(6 * 60_000);
    await expect(set(admin)).rejects.toMatchObject({ code: ErrorCode.STEP_UP_REQUIRED });
    expect((await get(admin)).beneficiary.version).toBe(1);
  });

  it('keeps one version current under concurrent changes', async () => {
    const results = await Promise.allSettled(
      ['1111110001', '2222220002', '3333330003', '4444440004'].map((accountNumber) =>
        set(admin, { ...DETAILS, accountNumber }),
      ),
    );
    const rows = await query<{ version: number; status: string }>(
      `SELECT version, status FROM payout_beneficiaries WHERE organization_id = $1 ORDER BY version`,
      [organizationId],
    );
    // Never two current, whatever else happened; then, every change was made, in turn.
    expect(rows.filter((row) => row.status === 'current')).toHaveLength(1);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(rows.map((row) => row.version)).toEqual([1, 2, 3, 4]);
    expect(rows.filter((row) => row.status === 'current')).toEqual([
      { version: 4, status: 'current' },
    ]);
  });

  it('refuses, in the database, to rewrite or delete a version', async () => {
    await set(admin);
    await set(admin, { ...DETAILS, accountNumber: '5555550005' });
    const attempts = [
      `UPDATE payout_beneficiaries SET account_ending = '0000' WHERE version = 1`,
      `UPDATE payout_beneficiaries SET status = 'current', superseded_at = NULL WHERE version = 1`,
      `UPDATE payout_beneficiaries SET provider_reference = 'sbx_bf_elsewhere' WHERE version = 2`,
      `DELETE FROM payout_beneficiaries WHERE version = 1`,
    ];
    for (const sql of attempts) {
      await expect(query(sql)).rejects.toThrow(/payout beneficiary version/);
    }
    expect(
      await query(
        `SELECT version, status, account_ending FROM payout_beneficiaries ORDER BY version`,
      ),
    ).toEqual([
      { version: 1, status: 'superseded', account_ending: '9012' },
      { version: 2, status: 'current', account_ending: '0005' },
    ]);
  });

  /** A fresh payout verification case, for after the details were set. */
  async function submittedCaseAfterEnding(): Promise<string> {
    return submittedCase(
      h,
      admin,
      organizationId,
      VerificationSubjectType.PayoutBeneficiary,
      organizationId,
    );
  }
});
