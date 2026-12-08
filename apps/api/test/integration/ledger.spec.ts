import type { Type } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  FinanceAlertKind,
  LedgerAccountType,
  LedgerPostingKind,
  PlatformRole,
  asCurrencyCode,
  minorUnitExponent,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  AcknowledgeFinanceAlertUseCase,
  ConvertCurrencyUseCase,
  GetLedgerPostingUseCase,
  GetTrialBalanceUseCase,
  ListFinanceAlertsUseCase,
  ListLedgerPostingsUseCase,
  ReverseLedgerPostingUseCase,
} from '../../src/modules/ledger/application/finance.use-cases';
import { Ledger } from '../../src/modules/ledger/application/ledger';
import { TrialBalanceJob } from '../../src/modules/ledger/application/trial-balance.job';
import {
  credit,
  debit,
  platformAccount,
  supplierAccount,
  type PostingDraft,
} from '../../src/modules/ledger/domain/posting';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createOrganization, person, staffPerson } from '../support/organization-flows';

const CLEARING = platformAccount(LedgerAccountType.ProviderClearing);
const PREPAYMENT = platformAccount(LedgerAccountType.GuestPrepaymentLiability);
const REVENUE = platformAccount(LedgerAccountType.PlatformRevenue);
const TAX = platformAccount(LedgerAccountType.TaxCollected);

/**
 * The ledger itself (ADR-0004, PAY-024 to PAY-031, INV-B6): what the
 * database refuses whoever writes, what the posting engine does with a
 * repeat, a reversal and a conversion, the trial balance for any date, and
 * the job that notices if a guard is ever removed.
 */
describe('ledger (PAY-024 to PAY-031, INV-B6)', () => {
  let harness: ApplicationHarness;
  let finance: UserSubject;
  let financeId: string;
  let organizationId: string;

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []) =>
    harness.dataSource.query<T>(sql, parameters);
  const post = (draft: PostingDraft) =>
    harness.dataSource.transaction((manager) => use(Ledger).post(manager, draft));

  function payment(key: string, amount: number, overrides: Partial<PostingDraft> = {}) {
    return {
      kind: LedgerPostingKind.PaymentCaptured,
      currency: 'GHS',
      idempotencyKey: key,
      source: { type: 'payment_event', id: key },
      reason: 'A guest paid for a stay',
      effectiveAt: harness.clock.now(),
      lines: [debit(CLEARING, amount), credit(PREPAYMENT, amount)],
      ...overrides,
    } satisfies PostingDraft;
  }

  /** A balanced posting written straight into the tables, as any client of the database could. */
  async function rawPosting(lines: Array<[accountId: string, amount: number]>, currency = 'GHS') {
    const id = randomUUID();
    await harness.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                      reason, details, line_count, effective_at, recorded_at)
         VALUES ($1::uuid, 'payment_captured', $2, $3, 'test_fixture', $1::text, 'fixture', '{}', $4, now(), now())`,
        [id, currency, `raw:${id}`, lines.length],
      );
      for (const [accountId, amount] of lines) {
        await manager.query(
          `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), id, accountId, currency, amount],
        );
      }
    });
    return id;
  }

  async function accountId(type: LedgerAccountType, currency = 'GHS'): Promise<string> {
    const [row] = await query<Array<{ id: string }>>(
      `SELECT id FROM ledger_accounts WHERE type = $1 AND currency = $2 AND organization_id IS NULL`,
      [type, currency],
    );
    return row!.id;
  }

  async function count(table: string): Promise<number> {
    const [row] = await query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM ${table}`,
    );
    return Number(row!.count);
  }

  async function ledgerSum(): Promise<Array<{ currency: string; total: string }>> {
    return query(
      `SELECT currency, sum(amount_minor)::text AS total FROM ledger_lines GROUP BY currency ORDER BY currency`,
    );
  }

  beforeAll(async () => {
    harness = await bootApplication('2027-03-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    const staff = await staffPerson(harness, 'finance@platform.test', [
      PlatformRole.FinanceOperator,
    ]);
    finance = await staff.subject();
    financeId = staff.userId;
    const founder = await person(harness, 'founder@agency.test');
    organizationId = await createOrganization(harness, founder);
  });

  describe('what the database refuses, whoever writes (PAY-024, PAY-025, PAY-028, PAY-029)', () => {
    beforeEach(async () => {
      await post(payment('payment:evt_seed', 1_000_00));
    });

    it.each([
      `UPDATE ledger_postings SET reason = 'rewritten'`,
      `DELETE FROM ledger_postings`,
      `UPDATE ledger_lines SET amount_minor = amount_minor * 2`,
      `DELETE FROM ledger_lines`,
      `UPDATE ledger_accounts SET type = 'write_offs'`,
      `DELETE FROM ledger_accounts`,
      `UPDATE currencies SET minor_unit_exponent = 2 WHERE code = 'JPY'`,
      `DELETE FROM currencies WHERE code = 'GHS'`,
    ])('PAY-024: PostgreSQL refuses %s', async (statement) => {
      const runner = harness.dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await expect(runner.query(statement)).rejects.toThrow(/is append-only/);
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
      expect(await ledgerSum()).toEqual([{ currency: 'GHS', total: '0' }]);
      expect(await count('ledger_postings')).toBe(1);
    });

    it('refuses at commit a posting whose lines do not balance (PAY-025)', async () => {
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      const prepayment = await accountId(LedgerAccountType.GuestPrepaymentLiability);
      await expect(
        rawPosting([
          [clearing, 100_00],
          [prepayment, -99_99],
        ]),
      ).rejects.toThrow(/ledger_postings_balanced|does not balance/);
      expect(await count('ledger_postings')).toBe(1);
    });

    it('refuses a posting missing a line it declared', async () => {
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      const prepayment = await accountId(LedgerAccountType.GuestPrepaymentLiability);
      // Declares three lines, writes two.
      await expect(
        harness.dataSource.transaction(async (manager) => {
          const id = randomUUID();
          await manager.query(
            `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                          reason, details, line_count, effective_at, recorded_at)
             VALUES ($1::uuid, 'payment_captured', 'GHS', $2, 'test_fixture', $1::text, 'fixture', '{}', 3, now(), now())`,
            [id, `raw:${id}`],
          );
          await manager.query(
            `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
             VALUES ($1, $2, $3, 'GHS', 100), ($4, $2, $5, 'GHS', -100)`,
            [randomUUID(), id, clearing, randomUUID(), prepayment],
          );
        }),
      ).rejects.toThrow(/ledger_postings_lines_complete|not the 3 it declared/);
    });

    it('refuses two balancing lines appended to an already committed posting', async () => {
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      const prepayment = await accountId(LedgerAccountType.GuestPrepaymentLiability);
      const [made] = await query<Array<{ id: string }>>(`SELECT id FROM ledger_postings`);
      await expect(
        harness.dataSource.transaction(async (manager) => {
          await manager.query(
            `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
             VALUES ($1, $2, $3, 'GHS', 500), ($4, $2, $5, 'GHS', -500)`,
            [randomUUID(), made!.id, clearing, randomUUID(), prepayment],
          );
        }),
      ).rejects.toThrow(/ledger_postings_lines_complete|lines, not the 2 it declared/);
    });

    it('refuses a line in another currency than its posting or its account (PAY-029)', async () => {
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      await post(payment('payment:evt_usd', 10_00, { currency: 'USD' }));
      const clearingUsd = await accountId(LedgerAccountType.ProviderClearing, 'USD');
      const prepaymentUsd = await accountId(LedgerAccountType.GuestPrepaymentLiability, 'USD');
      // A GHS posting with a line on a USD account.
      await expect(
        rawPosting([
          [clearing, 10_00],
          [prepaymentUsd, -10_00],
        ]),
      ).rejects.toThrow(/ledger_lines_account_fk/);
      // A line that says USD on a GHS posting.
      await expect(
        harness.dataSource.transaction(async (manager) => {
          const id = randomUUID();
          await manager.query(
            `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                          reason, details, line_count, effective_at, recorded_at)
             VALUES ($1::uuid, 'payment_captured', 'GHS', $2, 'test_fixture', $1::text, 'fixture', '{}', 2, now(), now())`,
            [id, `raw:${id}`],
          );
          await manager.query(
            `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
             VALUES ($1, $2, $3, 'USD', 100), ($4, $2, $5, 'USD', -100)`,
            [randomUUID(), id, clearingUsd, randomUUID(), prepaymentUsd],
          );
        }),
      ).rejects.toThrow(/ledger_lines_posting_fk/);
    });

    it('refuses a second posting under one idempotency key (PAY-028)', async () => {
      await expect(
        query(
          `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                        reason, details, line_count, effective_at, recorded_at)
           VALUES ($1, 'payment_captured', 'GHS', 'payment:evt_seed', 'payment_event', 'evt_seed',
                   'again', '{}', 2, now(), now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/ledger_postings_idempotency_uniq/);
    });

    it('refuses a second capture of one originating event under a different key (PAY-028)', async () => {
      await expect(
        query(
          `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                        reason, details, line_count, effective_at, recorded_at)
           VALUES ($1, 'payment_captured', 'GHS', 'another:key', 'payment_event', 'payment:evt_seed',
                   'same event', '{}', 2, now(), now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/ledger_postings_source_effect_uniq/);
      await expect(
        post(
          payment('another:key', 1_000_00, {
            source: { type: 'payment_event', id: 'payment:evt_seed' },
          }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });
      await expect(
        post(
          payment('payment:evt_seed', 1_000_00, {
            source: { type: 'payment_event', id: 'different' },
          }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });
      expect(await count('ledger_postings')).toBe(1);
    });

    it('refuses a currency the ledger does not keep, and a supplier account naming no one', async () => {
      await expect(
        post(payment('payment:evt_xxx', 10_00, { currency: 'XTS' })),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      await expect(
        query(
          `INSERT INTO ledger_accounts (id, type, currency, organization_id, created_at)
           VALUES ($1, 'supplier_liability', 'GHS', NULL, now())`,
          [randomUUID()],
        ),
      ).rejects.toThrow(/ledger_accounts_owner_valid/);
    });

    it('refuses a reversal that does not move every amount back exactly (PAY-026)', async () => {
      const [original] = await query<Array<{ id: string }>>(`SELECT id FROM ledger_postings`);
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      const prepayment = await accountId(LedgerAccountType.GuestPrepaymentLiability);
      await expect(
        harness.dataSource.transaction(async (manager) => {
          const id = randomUUID();
          await manager.query(
            `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                          reverses_posting_id, reason, details, line_count,
                                          effective_at, recorded_at)
             VALUES ($1, 'reversal', 'GHS', $2, 'ledger_posting', $3::text, $3::uuid, 'half', '{}', 2, now(), now())`,
            [id, `raw:${id}`, original!.id],
          );
          await manager.query(
            `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
             VALUES ($1, $2, $3, 'GHS', -50000), ($4, $2, $5, 'GHS', 50000)`,
            [randomUUID(), id, clearing, randomUUID(), prepayment],
          );
        }),
      ).rejects.toThrow(/ledger_postings_reversal_exact|does not reverse/);
    });

    it('indexes every ledger foreign key', async () => {
      const unindexed = await query<Array<{ constraint_name: string }>>(
        `SELECT c.conname AS constraint_name
           FROM pg_constraint c
          WHERE c.contype = 'f'
            AND c.conrelid::regclass::text IN ('ledger_accounts', 'ledger_postings', 'ledger_lines',
                                               'ledger_conversions', 'finance_alerts')
            AND NOT EXISTS (
                  SELECT 1 FROM pg_index i
                   WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1])`,
      );
      expect(unindexed).toEqual([]);
    });
  });

  it('can post to every required account type (PAY-027)', async () => {
    const accounts = [
      platformAccount(LedgerAccountType.PlatformRevenue),
      platformAccount(LedgerAccountType.TaxCollected),
      supplierAccount(organizationId),
      platformAccount(LedgerAccountType.GuestPrepaymentLiability),
      platformAccount(LedgerAccountType.RefundsPayable),
      platformAccount(LedgerAccountType.Chargebacks),
      platformAccount(LedgerAccountType.WriteOffs),
    ];
    await post(
      payment('all-account-types', accounts.length, {
        lines: [debit(CLEARING, accounts.length), ...accounts.map((account) => credit(account, 1))],
      }),
    );
    const rows = await query<Array<{ type: string }>>('SELECT type FROM ledger_accounts');
    expect(rows.map((row) => row.type).sort()).toEqual(
      [CLEARING, ...accounts].map((account) => account.type).sort(),
    );
  });

  it('keeps every currency’s exponent as the contracts package does (PAY-030)', async () => {
    const rows = await query<Array<{ code: string; minor_unit_exponent: number }>>(
      `SELECT code, minor_unit_exponent FROM currencies ORDER BY code`,
    );
    expect(rows.length).toBeGreaterThan(140);
    const differing = rows.filter(
      (row) => row.minor_unit_exponent !== minorUnitExponent(asCurrencyCode(row.code)),
    );
    expect(differing).toEqual([]);
    const exponents = Object.fromEntries(rows.map((row) => [row.code, row.minor_unit_exponent]));
    expect(exponents).toMatchObject({ GHS: 2, USD: 2, JPY: 0, KWD: 3, XOF: 0 });
  });

  describe('the posting engine', () => {
    it('posts once per key, however often or however concurrently it is asked (PAY-028)', async () => {
      const first = await post(payment('payment:evt_1', 1_000_00));
      const again = await post(payment('payment:evt_1', 1_000_00));
      expect(again).toEqual({ postingId: first.postingId, duplicate: true });
      const racing = await Promise.all(
        Array.from({ length: 5 }, () => post(payment('payment:evt_2', 250_00))),
      );
      expect(new Set(racing.map((result) => result.postingId)).size).toBe(1);
      expect(racing.filter((result) => !result.duplicate)).toHaveLength(1);
      expect(await count('ledger_postings')).toBe(2);
      expect(await ledgerSum()).toEqual([{ currency: 'GHS', total: '0' }]);
    });

    it('refuses a key that comes back with different amounts, and the first stands', async () => {
      await post(payment('payment:evt_1', 1_000_00));
      await expect(post(payment('payment:evt_1', 999_00))).rejects.toMatchObject({
        code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
      });
      const [line] = await query<Array<{ amount_minor: string }>>(
        `SELECT amount_minor::text FROM ledger_lines WHERE amount_minor > 0`,
      );
      expect(line!.amount_minor).toBe('100000');
    });

    it('refuses an unbalanced draft before it reaches the database', async () => {
      await expect(
        post(
          payment('payment:evt_1', 1_000_00, {
            lines: [debit(CLEARING, 1_000_00), credit(PREPAYMENT, 999_99)],
          }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.LEDGER_IMBALANCE });
      expect(await count('ledger_postings')).toBe(0);
    });

    it('splits one posting across many accounts and keeps each in its currency', async () => {
      await post(payment('payment:evt_1', 1_000_01));
      const { postingId } = await post({
        kind: LedgerPostingKind.CommissionAccrued,
        currency: 'GHS',
        idempotencyKey: 'commission:evt_1',
        source: { type: 'payment_event', id: 'evt_1' },
        reason: 'A confirmed stay’s money divided',
        effectiveAt: harness.clock.now(),
        details: { platformRateBasisPoints: 1500 },
        lines: [
          debit(PREPAYMENT, 1_000_01),
          credit(TAX, 50_00),
          credit(REVENUE, 142_50),
          credit(supplierAccount(organizationId), 807_51),
        ],
      });
      const detail = await use(GetLedgerPostingUseCase).execute(finance, postingId);
      expect(detail.lines).toHaveLength(4);
      expect(detail.lines.find((line) => line.organizationId === organizationId)).toMatchObject({
        accountType: LedgerAccountType.SupplierLiability,
        amountMinor: -807_51,
      });
      expect(detail.posting.details).toEqual({ platformRateBasisPoints: 1500 });
    });
  });

  describe('corrections (PAY-026)', () => {
    it('reverses a posting exactly, names it, audits who and why, and only once', async () => {
      const { postingId } = await post(payment('payment:evt_1', 1_000_00));
      const reversal = await use(ReverseLedgerPostingUseCase).execute(
        finance,
        postingId,
        'Recorded against the wrong booking',
      );
      expect(reversal.posting).toMatchObject({
        kind: LedgerPostingKind.Reversal,
        reversesPostingId: postingId,
        reason: 'Recorded against the wrong booking',
        recordedBy: financeId,
      });
      expect(reversal.lines.map((line) => line.amountMinor).sort((a, b) => a - b)).toEqual([
        -1_000_00, 1_000_00,
      ]);
      const original = await use(GetLedgerPostingUseCase).execute(finance, postingId);
      expect(original.reversedByPostingId).toBe(reversal.posting.id);
      expect(original.posting.reason).toBe('A guest paid for a stay');
      await expect(
        use(ReverseLedgerPostingUseCase).execute(finance, postingId, 'Again'),
      ).rejects.toMatchObject({ code: ErrorCode.POSTING_ALREADY_REVERSED });
      const [audit] = await query<Array<{ reason: string; actor_id: string }>>(
        `SELECT reason, actor_id FROM audit_events WHERE action = $1`,
        [AuditAction.LedgerReversed],
      );
      expect(audit).toEqual({ reason: 'Recorded against the wrong booking', actor_id: financeId });
      expect(await ledgerSum()).toEqual([{ currency: 'GHS', total: '0' }]);
      // A mistaken reversal is itself reversed, never deleted.
      const undo = await use(ReverseLedgerPostingUseCase).execute(
        finance,
        reversal.posting.id,
        'The reversal was the mistake',
      );
      expect(undo.posting.reversesPostingId).toBe(reversal.posting.id);
    });

    it('lets no one but finance staff make an entry or read the books', async () => {
      const { postingId } = await post(payment('payment:evt_1', 1_000_00));
      const outsider = await (await person(harness, 'guest@example.test')).subject();
      await expect(
        use(ReverseLedgerPostingUseCase).execute(outsider, postingId, 'No'),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(use(GetTrialBalanceUseCase).execute(outsider, undefined)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      await expect(use(ListLedgerPostingsUseCase).execute(outsider, {}, {})).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(await count('ledger_postings')).toBe(1);
    });
  });

  describe('conversions (PAY-029)', () => {
    it('converts as two postings through the conversion account, at the rate stated', async () => {
      await post(payment('payment:evt_1', 1_000_00));
      const conversion = await use(ConvertCurrencyUseCase).execute(
        finance,
        {
          accountType: LedgerAccountType.ProviderClearing,
          fromAmountMinor: 1_000_00,
          fromCurrency: 'GHS',
          toCurrency: 'USD',
          rate: '0.083512',
          rateQuotedAt: new Date('2027-03-01T08:00:00.000Z'),
          rateSource: 'Sandbox settlement report',
          reason: 'The provider settled GHS in USD',
        },
        'conversion-platform',
      );
      expect(conversion).toMatchObject({
        fromCurrency: 'GHS',
        toCurrency: 'USD',
        fromAmountMinor: '100000',
        toAmountMinor: '8351',
        rate: '0.083512000000',
      });
      const balances = await query<Array<{ currency: string; type: string; balance: string }>>(
        `SELECT a.currency, a.type, sum(l.amount_minor)::text AS balance
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          GROUP BY a.currency, a.type ORDER BY a.currency, a.type`,
      );
      expect(balances).toEqual([
        { currency: 'GHS', type: 'currency_conversion', balance: '100000' },
        { currency: 'GHS', type: 'guest_prepayment_liability', balance: '-100000' },
        { currency: 'GHS', type: 'provider_clearing', balance: '0' },
        { currency: 'USD', type: 'currency_conversion', balance: '-8351' },
        { currency: 'USD', type: 'provider_clearing', balance: '8351' },
      ]);
      expect(await ledgerSum()).toEqual([
        { currency: 'GHS', total: '0' },
        { currency: 'USD', total: '0' },
      ]);
      const postings = await query<Array<{ currency: string; details: Record<string, unknown> }>>(
        `SELECT currency, details FROM ledger_postings WHERE kind = 'currency_conversion' ORDER BY currency`,
      );
      expect(postings.map((posting) => posting.details.rate)).toEqual(['0.083512', '0.083512']);
    });

    it('converts a liability the same way, and never more than the account holds', async () => {
      await post({
        kind: LedgerPostingKind.CommissionAccrued,
        currency: 'GHS',
        idempotencyKey: 'commission:evt_1',
        source: { type: 'payment_event', id: 'evt_1' },
        reason: 'A confirmed stay’s money divided',
        effectiveAt: harness.clock.now(),
        lines: [debit(PREPAYMENT, 500_00), credit(supplierAccount(organizationId), 500_00)],
      });
      const convert = (amount: number) =>
        use(ConvertCurrencyUseCase).execute(
          finance,
          {
            accountType: LedgerAccountType.SupplierLiability,
            organizationId,
            fromAmountMinor: amount,
            fromCurrency: 'GHS',
            toCurrency: 'USD',
            rate: '0.08',
            rateQuotedAt: harness.clock.now(),
            rateSource: 'Sandbox settlement report',
            reason: 'Paid out in USD',
          },
          'conversion-supplier',
        );
      await expect(convert(500_01)).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await convert(500_00);
      const [owed] = await query<Array<{ balance: string }>>(
        `SELECT sum(l.amount_minor)::text AS balance
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE a.type = 'supplier_liability' AND a.currency = 'USD' AND a.organization_id = $1`,
        [organizationId],
      );
      expect(owed!.balance).toBe('-4000');
    });

    it('refuses a conversion that names no other currency, an inexact rate or no organization', async () => {
      const convert = (overrides: Record<string, unknown>) =>
        use(ConvertCurrencyUseCase).execute(
          finance,
          {
            accountType: LedgerAccountType.ProviderClearing,
            fromAmountMinor: 100,
            fromCurrency: 'GHS',
            toCurrency: 'USD',
            rate: '0.08',
            rateQuotedAt: harness.clock.now(),
            rateSource: 'Sandbox',
            reason: 'Test',
            ...overrides,
          },
          'conversion-invalid',
        );
      for (const overrides of [
        { toCurrency: 'GHS' },
        { rate: '0' },
        { accountType: LedgerAccountType.SupplierLiability },
        { organizationId },
        { rateQuotedAt: new Date(harness.clock.nowMs() + 60_000) },
        { toCurrency: 'XTS' },
      ]) {
        await expect(convert(overrides)).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_FAILED,
        });
      }
      expect(await count('ledger_postings')).toBe(0);
    });
  });

  describe('the trial balance (PAY-031, INV-B6)', () => {
    it('is producible for any instant, and reconciles in every currency', async () => {
      const day = (n: number) => new Date(Date.UTC(2027, 2, n, 12));
      await post(payment('payment:evt_1', 1_000_00, { effectiveAt: day(1) }));
      await post(payment('payment:evt_2', 300_00, { effectiveAt: day(3) }));
      await post(payment('payment:evt_3', 20_00, { currency: 'USD', effectiveAt: day(3) }));
      await post({
        kind: LedgerPostingKind.CommissionAccrued,
        currency: 'GHS',
        idempotencyKey: 'commission:evt_1',
        source: { type: 'payment_event', id: 'evt_1' },
        reason: 'Divided',
        effectiveAt: day(2),
        lines: [
          debit(PREPAYMENT, 1_000_00),
          credit(REVENUE, 150_00),
          credit(supplierAccount(organizationId), 850_00),
        ],
      });
      const asOf = (n: number) => use(GetTrialBalanceUseCase).execute(finance, day(n));

      const first = await asOf(1);
      expect(first.postingCount).toBe(1);
      expect(first.currencies).toEqual([
        expect.objectContaining({
          currency: 'GHS',
          totalDebits: 1_000_00n,
          totalCredits: 1_000_00n,
        }),
      ]);

      const second = await asOf(2);
      expect(second.postingCount).toBe(2);
      expect(second.currencies[0]!.lines).toEqual([
        { accountType: 'guest_prepayment_liability', debits: 1_000_00n, credits: 1_000_00n },
        { accountType: 'platform_revenue', debits: 0n, credits: 150_00n },
        { accountType: 'provider_clearing', debits: 1_000_00n, credits: 0n },
        { accountType: 'supplier_liability', debits: 0n, credits: 850_00n },
      ]);

      const later = await asOf(9);
      expect(later.postingCount).toBe(4);
      expect(later.currencies.map((entry) => entry.currency)).toEqual(['GHS', 'USD']);
      for (const entry of later.currencies) {
        expect(entry.totalDebits).toBe(entry.totalCredits);
      }
      expect((await asOf(0)).currencies).toEqual([]);
    });

    it('runs clean while the guards stand, and raises one alert when one is removed', async () => {
      await post(payment('payment:evt_1', 1_000_00));
      const clean = await use(TrialBalanceJob).run();
      expect(clean).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 0 });

      // Inject one imbalance in this transaction. Foreign keys remain active.
      // The monitor must also work if the balance triggers have been dropped.
      const clearing = await accountId(LedgerAccountType.ProviderClearing);
      const prepayment = await accountId(LedgerAccountType.GuestPrepaymentLiability);
      const broken = randomUUID();
      await harness.dataSource.transaction(async (manager) => {
        await manager.query(`ALTER TABLE ledger_postings DISABLE TRIGGER USER`);
        await manager.query(`ALTER TABLE ledger_lines DISABLE TRIGGER USER`);
        await manager.query(
          `INSERT INTO ledger_postings (id, kind, currency, idempotency_key, source_type, source_id,
                                        reason, details, line_count, effective_at, recorded_at)
           VALUES ($1::uuid, 'payment_captured', 'GHS', $2, 'test_fixture', $1::text, 'fixture', '{}', 2, now(), now())`,
          [broken, `raw:${broken}`],
        );
        await manager.query(
          `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
           VALUES ($1, $2, $3, 'GHS', 10000), ($4, $2, $5, 'GHS', -9900)`,
          [randomUUID(), broken, clearing, randomUUID(), prepayment],
        );
        await manager.query(`ALTER TABLE ledger_postings ENABLE TRIGGER USER`);
        await manager.query(`ALTER TABLE ledger_lines ENABLE TRIGGER USER`);
      });

      const caught = await use(TrialBalanceJob).run();
      expect(caught).toMatchObject({ outcome: 'succeeded', examined: 2, affected: 2 });
      const open = await use(ListFinanceAlertsUseCase).execute(finance, false, {});
      expect(open.items.map((alert) => [alert.kind, alert.subjectType, alert.subjectId])).toEqual(
        expect.arrayContaining([
          [FinanceAlertKind.LedgerImbalance, 'ledger_posting', broken],
          [FinanceAlertKind.LedgerImbalance, 'currency', 'GHS'],
        ]),
      );
      const trial = await use(GetTrialBalanceUseCase).execute(finance, undefined);
      expect(trial.currencies[0]!.totalDebits - trial.currencies[0]!.totalCredits).toBe(1_00n);

      // Detected again, raised once.
      expect(await use(TrialBalanceJob).run()).toMatchObject({ affected: 0 });
      expect(await count('finance_alerts')).toBe(2);
      const [run] = await query<Array<{ count: string }>>(
        `SELECT count(*)::text AS count FROM job_runs WHERE job = 'ledger-trial-balance'`,
      );
      expect(run!.count).toBe('3');

      // Acknowledged once, by a person, audited; never deleted.
      const alert = open.items[0]!;
      const acknowledged = await use(AcknowledgeFinanceAlertUseCase).execute(finance, alert.id);
      expect(acknowledged.acknowledgedBy).toBe(financeId);
      await expect(
        use(AcknowledgeFinanceAlertUseCase).execute(finance, alert.id),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      await expect(query(`DELETE FROM finance_alerts`)).rejects.toThrow(/never deleted/);
      await expect(
        query(`UPDATE finance_alerts SET summary = 'nothing to see' WHERE id = $1`, [alert.id]),
      ).rejects.toThrow(/stays as it was acknowledged/);
      expect((await use(ListFinanceAlertsUseCase).execute(finance, false, {})).items).toHaveLength(
        1,
      );
    });
  });
});
