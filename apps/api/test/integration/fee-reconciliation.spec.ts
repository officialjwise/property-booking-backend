import {
  ErrorCode,
  PlatformRole,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import { ReportListingFeeDisputeInSandboxUseCase } from '../../src/modules/fees/application/fee-disputes.use-cases';
import {
  FeeReconciliationJob,
  ListFeeReconciliationItemsUseCase,
  ResolveFeeReconciliationItemUseCase,
  RunFeeReconciliationUseCase,
  type FeeReconciliationItemRow,
} from '../../src/modules/fees/application/fee-reconciliation.use-cases';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { TrialBalanceJob } from '../../src/modules/ledger/public';
import { SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import {
  applyDispute,
  applyFeeEvent,
  disputeEvent,
  feeAdministrator,
  feeEvent,
  issueInvoice,
  payInSandbox,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson, type Person } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';
const DAY = '2027-03-14';

/**
 * Phase 7 slice 6: reconciliation of fee payments with the provider's
 * settlement report (PAY-050 to PAY-052), the finance queue for money that
 * paid nothing (PAY-020), and INV-B6, the ledger summing to zero after
 * mixed fee payments, a chargeback's reversal and a dispute.
 */
describe('reconciliation of fee payments (PAY-020, PAY-050 to PAY-052, INV-B6)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let finance: Person;

  const sandbox = () => harness.moduleRef.get(SandboxPaymentGateway);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;
  /** Finance staff, signed in afresh at the harness clock. */
  const financeNow = async () =>
    staffPerson(harness, `finance-${harness.clock.nowMs()}-${Math.random()}@platform.test`, [
      PlatformRole.FinanceOperator,
    ]);
  const reconcile = async (date = DAY, who?: Person) =>
    harness.moduleRef
      .get(RunFeeReconciliationUseCase)
      .execute(await (who ?? finance).subject(), date);
  const queue = async (open = true): Promise<CursorPage<FeeReconciliationItemRow>> =>
    harness.moduleRef
      .get(ListFeeReconciliationItemsUseCase)
      .execute(await finance.subject(), { open, limit: 50 });
  const resolve = async (itemId: string, note = 'Checked with the provider.') =>
    harness.moduleRef
      .get(ResolveFeeReconciliationItemUseCase)
      .execute(await finance.subject(), itemId, note);
  const firstFee = async () => scheduleFee(harness, await feeAdministrator(harness), 150_00);
  const paidInSandbox = async (): Promise<ListingFeeInvoiceEntity> => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    const { invoice } = await issueInvoice(
      harness,
      await signedInAgain(harness, world.owner),
      listing,
    );
    return payInSandbox(harness, await signedInAgain(harness, world.owner), invoice.id);
  };
  const lostInSandbox = async (invoiceId: string) =>
    harness.moduleRef
      .get(ReportListingFeeDisputeInSandboxUseCase)
      .execute(await finance.subject(), invoiceId, 'lost');
  const runRows = () =>
    query<Array<{ id: string; result_digest: string }>>(
      `SELECT id, result_digest FROM fee_reconciliation_runs ORDER BY ran_at, id`,
    );

  beforeAll(async () => {
    harness = await bootApplication(FEE_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    sandbox().resetSettlement();
    harness.clock.set(FEE_START);
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
    finance = await financeNow();
    await firstFee();
  });

  /* ======================================================== PAY-050, PAY-051 */

  it('a reconciliation run twice with an identical result: the second writes nothing (PAY-051)', async () => {
    const paid = [await paidInSandbox(), await paidInSandbox()];
    await lostInSandbox(paid[0]!.id);

    const first = await reconcile();
    expect(first).toMatchObject({
      settlementDate: DAY,
      matched: 3,
      mismatched: 0,
      missing: 0,
      unexpected: 0,
      replayed: false,
    });
    const before = {
      runs: await runRows(),
      items: await count(`SELECT count(*)::int AS n FROM fee_reconciliation_items`),
      audits: await count(
        `SELECT count(*)::int AS n FROM audit_events WHERE action = 'fee_reconciliation.run'`,
      ),
    };
    expect(before).toMatchObject({ items: 3, audits: 1 });

    harness.clock.advanceSeconds(60);
    const second = await reconcile();
    expect(second).toEqual({ ...first, replayed: true });
    expect({
      runs: await runRows(),
      items: await count(`SELECT count(*)::int AS n FROM fee_reconciliation_items`),
      audits: await count(
        `SELECT count(*)::int AS n FROM audit_events WHERE action = 'fee_reconciliation.run'`,
      ),
    }).toEqual(before);
    // Nothing in a matched run is open.
    expect((await queue()).items).toEqual([]);
  });

  it('runs at once with the same result record it once', async () => {
    await paidInSandbox();
    const runs = await Promise.allSettled(Array.from({ length: 4 }, () => reconcile()));
    expect(runs.every((run) => run.status === 'fulfilled')).toBe(true);
    expect(await runRows()).toHaveLength(1);
    expect(await count(`SELECT count(*)::int AS n FROM fee_reconciliation_items`)).toBe(1);
  });

  it('records each line matched, mismatched, missing or unexpected, and moves no money (PAY-050)', async () => {
    const [kept, omitted, misreported] = [
      await paidInSandbox(),
      await paidInSandbox(),
      await paidInSandbox(),
    ];
    const eventOf = (invoice: ListingFeeInvoiceEntity) =>
      `sbx_evt_${invoice.providerReference}_succeeded`;
    sandbox().omitFromSettlement(eventOf(omitted));
    sandbox().misreportInSettlement(eventOf(misreported), 149_99);
    sandbox().addToSettlement({
      settlementDate: DAY,
      transactionId: 'sbx_evt_stranger',
      kind: 'payment',
      providerReference: 'sbx_fee_stranger',
      amountMinor: 75_00,
      currency: 'GHS',
    });
    const postingsBefore = await count(`SELECT count(*)::int AS n FROM ledger_postings`);

    expect(await reconcile()).toMatchObject({
      matched: 1,
      mismatched: 1,
      missing: 1,
      unexpected: 1,
      replayed: false,
    });
    expect(await count(`SELECT count(*)::int AS n FROM ledger_postings`)).toBe(postingsBefore);

    const open = (await queue()).items;
    expect(
      open.map((item) => ({
        outcome: item.outcome,
        invoice: item.invoice_id,
        platform: item.platform_amount_minor,
        provider: item.provider_amount_minor,
        age: item.age_days,
      })),
    ).toEqual(
      expect.arrayContaining([
        { outcome: 'missing', invoice: omitted.id, platform: '15000', provider: null, age: 0 },
        {
          outcome: 'mismatched',
          invoice: misreported.id,
          platform: '15000',
          provider: '14999',
          age: 0,
        },
        { outcome: 'unexpected', invoice: null, platform: null, provider: '7500', age: 0 },
      ]),
    );
    expect(open).toHaveLength(3);
    expect(kept.status).toBe('paid');

    // The provider corrects its report: a new run, recorded beside the first,
    // finds everything matched. The earlier items stay until finance answers them.
    sandbox().resetSettlement();
    expect(await reconcile()).toMatchObject({ matched: 3, replayed: false });
    expect(await runRows()).toHaveLength(2);
    expect((await queue()).items).toHaveLength(3);
  });

  /* ================================================================ PAY-052 */

  it('keeps an item in the queue, ageing, until finance resolves it once; a matched item needs no answer', async () => {
    const omitted = await paidInSandbox();
    const matched = await paidInSandbox();
    sandbox().omitFromSettlement(`sbx_evt_${omitted.providerReference}_succeeded`);
    await reconcile();
    const [item] = (await queue()).items;
    expect(item).toMatchObject({ outcome: 'missing', resolved_at: null });

    harness.clock.advanceDays(4);
    finance = await financeNow();
    expect((await queue()).items).toMatchObject([{ id: item!.id, age_days: 4 }]);

    // PAY-052: one alert per item past the threshold, however often the job looks.
    const job = harness.moduleRef.get(FeeReconciliationJob);
    expect(await job.raiseAged()).toBe(1);
    expect(await job.raiseAged()).toBe(0);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM finance_alerts WHERE kind = 'reconciliation_item_aged' AND subject_id = $1`,
        [item!.id],
      ),
    ).toBe(1);

    const resolved = await resolve(item!.id, 'The provider settled it on the next day.');
    expect(resolved).toMatchObject({
      id: item!.id,
      resolution_note: 'The provider settled it on the next day.',
    });
    expect((await queue()).items).toEqual([]);
    await expect(resolve(item!.id)).rejects.toMatchObject({
      code: ErrorCode.RECONCILIATION_ITEM_NOT_OPEN,
    });
    const [matchedItem] = await query<Array<{ id: string }>>(
      `SELECT id FROM fee_reconciliation_items WHERE outcome = 'matched' AND invoice_id = $1`,
      [matched.id],
    );
    await expect(resolve(matchedItem!.id)).rejects.toMatchObject({
      code: ErrorCode.RECONCILIATION_ITEM_NOT_OPEN,
    });
    expect((await queue(false)).items).toHaveLength(2);
  });

  // Both are found at the same instant, so the queue's order between them is by id: sorted here.
  it('queues money that paid nothing as it arrives: a wrong amount, and a second payment of a paid invoice (PAY-020)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    const { invoice } = await issueInvoice(
      harness,
      await signedInAgain(harness, world.owner),
      listing,
    );
    await applyFeeEvent(harness, feeEvent(harness, invoice, { amountMinor: 100_00 }));
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    const twice = feeEvent(harness, invoice);
    await applyFeeEvent(harness, twice);
    await applyFeeEvent(harness, twice);

    expect(
      (await queue()).items
        .map((item) => [item.origin, item.outcome, item.kind, item.provider_amount_minor])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ).toEqual([
      ['provider_event', 'amount_mismatch', 'payment', '10000'],
      ['provider_event', 'invoice_already_paid', 'payment', '15000'],
    ]);
  });

  it('reconciles yesterday once a day as the system', async () => {
    await paidInSandbox();
    harness.clock.advanceDays(1);
    const run = await harness.moduleRef.get(FeeReconciliationJob).run();
    expect(run).toMatchObject({ outcome: 'succeeded', examined: 1 });
    expect(
      await query<Array<{ settlement_date: string; ran_by: string | null }>>(
        `SELECT to_char(settlement_date, 'YYYY-MM-DD') AS settlement_date, ran_by FROM fee_reconciliation_runs`,
      ),
    ).toEqual([{ settlement_date: DAY, ran_by: null }]);
  });

  it('is finance staff’s, and refuses a settlement date that has not happened', async () => {
    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    await expect(reconcile(DAY, support)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(reconcile(DAY, world.owner)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      harness.moduleRef.get(ListFeeReconciliationItemsUseCase).execute(await support.subject(), {}),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(reconcile('2027-03-15')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('keeps runs, items and resolutions as written, and resolves only an open item, in the database', async () => {
    await paidInSandbox();
    const omitted = await paidInSandbox();
    sandbox().omitFromSettlement(`sbx_evt_${omitted.providerReference}_succeeded`);
    await reconcile();
    const [item] = (await queue()).items;
    await resolve(item!.id);
    // Past the use case: a matched item takes no resolution, and a resolved one no second.
    const [matched] = await query<Array<{ id: string }>>(
      `SELECT id FROM fee_reconciliation_items WHERE outcome = 'matched' LIMIT 1`,
    );
    const resolveRaw = (itemId: string) =>
      query(
        `INSERT INTO fee_reconciliation_resolutions (id, item_id, resolved_by, resolved_at, note)
         VALUES (gen_random_uuid(), $1, $2, now(), 'Raw.')`,
        [itemId, finance.userId],
      );
    await expect(resolveRaw(matched!.id)).rejects.toMatchObject({
      code: '23514',
      constraint: 'fee_reconciliation_resolutions_open_item',
    });
    await expect(resolveRaw(item!.id)).rejects.toMatchObject({
      code: '23505',
      constraint: 'fee_reconciliation_resolutions_once',
    });
    for (const table of [
      'fee_reconciliation_runs',
      'fee_reconciliation_items',
      'fee_reconciliation_resolutions',
    ]) {
      await expect(query(`UPDATE ${table} SET id = id`)).rejects.toMatchObject({ code: '0A000' });
      await expect(query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: '0A000' });
    }
  });

  /* ===================================================================== INV-B6 */

  it('INV-B6: after mixed fee payments, a chargeback’s reversal and a dispute won, the ledger sums to exactly zero', async () => {
    const invoices: ListingFeeInvoiceEntity[] = [];
    for (let index = 0; index < 4; index += 1) invoices.push(await paidInSandbox());
    // A payment that paid nothing, and a second payment of a paid invoice.
    const unpaidListing = await readyListing(harness, world, moderator, 'owner');
    const { invoice: unpaid } = await issueInvoice(
      harness,
      await signedInAgain(harness, world.owner),
      unpaidListing,
    );
    await applyFeeEvent(harness, feeEvent(harness, unpaid, { amountMinor: 1 }));
    await applyFeeEvent(harness, feeEvent(harness, invoices[1]!));
    // A chargeback, reversed; and a dispute opened, then won.
    harness.clock.advanceDays(2);
    await applyDispute(harness, disputeEvent(harness, invoices[0]!, 'lost'));
    await applyDispute(harness, disputeEvent(harness, invoices[2]!, 'opened'));
    await applyDispute(harness, disputeEvent(harness, invoices[2]!, 'won'));

    const byCurrency = await query<Array<{ currency: string; total: string; lines: number }>>(
      `SELECT currency, sum(amount_minor)::text AS total, count(*)::int AS lines
         FROM ledger_lines GROUP BY currency`,
    );
    expect(byCurrency).toEqual([{ currency: 'GHS', total: '0', lines: 10 }]);
    // Every posting balances on its own, and revenue is three fees: the chargeback took one back.
    expect(
      await count(
        `SELECT count(*)::int AS n FROM (SELECT posting_id FROM ledger_lines GROUP BY posting_id
                                          HAVING sum(amount_minor) <> 0) unbalanced`,
      ),
    ).toBe(0);
    expect(
      await query<Array<{ revenue: string }>>(
        `SELECT (-sum(l.amount_minor))::text AS revenue FROM ledger_lines l
           JOIN ledger_accounts a ON a.id = l.account_id WHERE a.type = 'platform_revenue'`,
      ),
    ).toEqual([{ revenue: String(3 * 150_00) }]);
    // The scheduled trial balance agrees: four payments and one reversal, nothing raised.
    expect(await harness.moduleRef.get(TrialBalanceJob).run()).toMatchObject({
      outcome: 'succeeded',
      examined: 5,
      affected: 0,
    });
  });
});
