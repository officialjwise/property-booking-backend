import {
  AuditAction,
  ErrorCode,
  LedgerAccountType,
  LedgerPostingKind,
  PlatformRole,
  type CursorPage,
  type LedgerPostingView,
  type TrialBalanceView,
} from '@officialjwise/property-booking-contracts';
import { Ledger } from '../../src/modules/ledger/application/ledger';
import { credit, debit, platformAccount } from '../../src/modules/ledger/domain/posting';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { person, staffPerson } from '../support/organization-flows';

/**
 * The finance back office over HTTP (PAY-024 to PAY-031, PAY-045): staff
 * only, every entry under an `Idempotency-Key` and a fresh
 * re-authentication, every figure an integer of minor units with its
 * currency, and nothing a refused request could change.
 */
describe('finance back office (PAY-024 to PAY-031, e2e)', () => {
  let harness: HttpApplicationHarness;
  let finance: string;
  let outsider: string;
  let postingId: string;

  const http = () => harness.http();

  beforeAll(async () => {
    harness = await bootHttpApplication('2027-03-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    const staff = await staffPerson(harness, 'finance@platform.test', [
      PlatformRole.FinanceOperator,
    ]);
    finance = `Bearer ${staff.accessToken}`;
    outsider = `Bearer ${(await person(harness, 'guest@example.test')).accessToken}`;
    const posted = await harness.dataSource.transaction((manager) =>
      harness.moduleRef.get(Ledger).post(manager, {
        kind: LedgerPostingKind.PaymentCaptured,
        currency: 'GHS',
        idempotencyKey: 'payment:sbx_evt_e2e',
        source: { type: 'payment_event', id: 'sbx_evt_e2e' },
        externalReference: 'sbx_e2e',
        reason: 'A guest paid for a stay',
        effectiveAt: harness.clock.now(),
        lines: [
          debit(platformAccount(LedgerAccountType.ProviderClearing), 1_350_00),
          credit(platformAccount(LedgerAccountType.GuestPrepaymentLiability), 1_350_00),
        ],
      }),
    );
    postingId = posted.postingId;
  });

  it('shows finance the trial balance and the postings, as integers of minor units', async () => {
    const trial = (
      await http().get(api('/admin/trial-balance')).set('Authorization', finance).expect(200)
    ).body as TrialBalanceView;
    expect(trial).toMatchObject({ postingCount: 1, balanced: true });
    expect(trial.currencies[0]).toMatchObject({
      currency: 'GHS',
      balanced: true,
      totalDebits: { amountMinor: 1_350_00, currency: 'GHS' },
      totalCredits: { amountMinor: 1_350_00, currency: 'GHS' },
    });
    expect(trial.currencies[0]!.lines).toContainEqual({
      accountType: 'guest_prepayment_liability',
      debits: { amountMinor: 0, currency: 'GHS' },
      credits: { amountMinor: 1_350_00, currency: 'GHS' },
      balance: { amountMinor: -1_350_00, currency: 'GHS' },
    });

    const before = (
      await http()
        .get(api('/admin/trial-balance'))
        .query({ asOf: '2027-02-28T00:00:00.000Z' })
        .set('Authorization', finance)
        .expect(200)
    ).body as TrialBalanceView;
    expect(before).toMatchObject({ postingCount: 0, balanced: true, currencies: [] });

    const page = (
      await http()
        .get(api('/admin/ledger-postings'))
        .query({ externalReference: 'sbx_e2e' })
        .set('Authorization', finance)
        .expect(200)
    ).body as CursorPage<LedgerPostingView>;
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: postingId,
      kind: 'payment_captured',
      reversedByPostingId: null,
      lines: expect.arrayContaining([
        {
          account: { type: 'provider_clearing', currency: 'GHS', organizationId: null },
          side: 'debit',
          amount: { amountMinor: 1_350_00, currency: 'GHS' },
        },
      ]),
    });
  });

  it('refuses everyone but finance staff, and changes nothing for them', async () => {
    const routes = [
      () => http().get(api('/admin/trial-balance')),
      () => http().get(api('/admin/ledger-postings')),
      () => http().get(api(`/admin/ledger-postings/${postingId}`)),
      () => http().get(api('/admin/finance-alerts')),
      () =>
        http()
          .post(api(`/admin/ledger-postings/${postingId}/reversals`))
          .set('Idempotency-Key', 'outsider-reversal-1')
          .send({ reason: 'No' }),
    ];
    for (const route of routes) {
      const refused = await route().set('Authorization', outsider);
      expect([refused.status, refused.body.error?.code]).toEqual([403, ErrorCode.FORBIDDEN]);
      const anonymous = await route();
      expect(anonymous.status).toBe(401);
    }
    const rows = await harness.dataSource.query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM ledger_postings`,
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('reverses once, under an Idempotency-Key, and replays rather than reversing twice', async () => {
    const path = api(`/admin/ledger-postings/${postingId}/reversals`);
    const missing = await http()
      .post(path)
      .set('Authorization', finance)
      .send({ reason: 'Recorded twice' })
      .expect(400);
    expect(missing.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);

    const first = await http()
      .post(path)
      .set('Authorization', finance)
      .set('Idempotency-Key', 'reverse-e2e-0001')
      .send({ reason: 'Recorded twice' })
      .expect(201);
    expect(first.body).toMatchObject({
      kind: 'reversal',
      reversesPostingId: postingId,
      reason: 'Recorded twice',
    });

    const replay = await http()
      .post(path)
      .set('Authorization', finance)
      .set('Idempotency-Key', 'reverse-e2e-0001')
      .send({ reason: 'Recorded twice' })
      .expect(201);
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.body).toEqual(first.body);

    const again = await http()
      .post(path)
      .set('Authorization', finance)
      .set('Idempotency-Key', 'reverse-e2e-0002')
      .send({ reason: 'Recorded twice' })
      .expect(409);
    expect(again.body.error.code).toBe(ErrorCode.POSTING_ALREADY_REVERSED);

    const rows = await harness.dataSource.query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM ledger_postings WHERE kind = 'reversal'`,
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('asks for a fresh re-authentication before an entry, never before a read (PAY-045)', async () => {
    harness.clock.advanceMinutes(6);
    const refused = await http()
      .post(api(`/admin/ledger-postings/${postingId}/reversals`))
      .set('Authorization', finance)
      .set('Idempotency-Key', 'reverse-e2e-stale')
      .send({ reason: 'Late' })
      .expect(403);
    expect(refused.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    await http().get(api('/admin/trial-balance')).set('Authorization', finance).expect(200);
  });

  it('takes a rate only as an exact decimal, and an amount only as an integer', async () => {
    const convert = (body: Record<string, unknown>, key: string) =>
      http()
        .post(api('/admin/currency-conversions'))
        .set('Authorization', finance)
        .set('Idempotency-Key', key)
        .send({
          accountType: 'provider_clearing',
          from: { amountMinor: 1_350_00, currency: 'GHS' },
          toCurrency: 'USD',
          rate: '0.083512',
          rateQuotedAt: '2027-03-01T08:00:00.000Z',
          rateSource: 'Sandbox settlement report',
          reason: 'Settled in USD',
          ...body,
        });
    for (const [body, key] of [
      [{ rate: 0.083512 }, 'convert-float-rate'],
      [{ from: { amountMinor: 1350.5, currency: 'GHS' } }, 'convert-float-amount'],
      [{ rate: '8.3512e-2' }, 'convert-exponent-rate'],
      [{ unexpected: true }, 'convert-unknown-field'],
    ] as const) {
      const refused = await convert(body, key).expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const made = await convert({}, 'convert-e2e-0001').expect(201);
    expect(made.body).toMatchObject({
      from: { amountMinor: 1_350_00, currency: 'GHS' },
      to: { amountMinor: 112_74, currency: 'USD' },
      rate: '0.083512',
    });
    // Model expiry of the HTTP response cache. The accounting effect outlives it.
    const clearResponse = () =>
      harness.dataSource.query('DELETE FROM idempotency_records WHERE idempotency_key = $1', [
        'convert-e2e-0001',
      ]);
    await clearResponse();
    const replay = await convert({}, 'convert-e2e-0001').expect(201);
    expect(replay.body).toEqual(made.body);
    await clearResponse();
    const conflict = await convert({ reason: 'Another conversion' }, 'convert-e2e-0001').expect(
      409,
    );
    expect(conflict.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_CONFLICT);
    const [counts] = await harness.dataSource.query<Array<{ conversions: number; audits: number }>>(
      `SELECT (SELECT count(*)::int FROM ledger_conversions) AS conversions,
              (SELECT count(*)::int FROM audit_events WHERE action = $1) AS audits`,
      [AuditAction.LedgerConverted],
    );
    expect(counts).toEqual({ conversions: 1, audits: 1 });
  });
});
