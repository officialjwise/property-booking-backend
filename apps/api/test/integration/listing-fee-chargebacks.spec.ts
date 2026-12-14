import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  ListingStatus,
  ListingWithdrawalCause,
  OrganizationNoticeKind,
  PublishCondition,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import type { MigrationInterface } from 'typeorm';
import { ListingFeeDisputes1796490000000 } from '../../src/infrastructure/database/migrations/1796490000000-ListingFeeDisputes';
import { ListingFeeInvoiceCover1796500000000 } from '../../src/infrastructure/database/migrations/1796500000000-ListingFeeInvoiceCover';
import { ListingFeeLapseJob } from '../../src/modules/fees/application/fee-publication';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { ListingDirectory } from '../../src/modules/listings/public';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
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
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly unmetConditions?: readonly string[];
}

/** 09:00 in Accra, which keeps UTC: the property's calendar day is the instant's. */
const FEE_START = '2027-03-14T09:00:00.000Z';

/**
 * Phase 7 slice 6, the product owner's answer of 2026-12-13 (ADR-0010,
 * FEE-019): a charged-back fee payment withdraws the listing. The reversal
 * is posted, the period is ended by a record of its own and never edited,
 * the listing fails the publish gate and lapses as `fee_lapsed`, and it can
 * be invoiced and paid again.
 *
 * Held to INV-B12's standard: real transactions applying a payment and its
 * chargeback at the same moment, both orders forced and seen waiting in
 * `pg_stat_activity`, a forced interleaving at commit, and raw writes the
 * database refuses on its own. The mutation run in the evidence file
 * removes each guard in turn and records which of these fail.
 */
describe('a charged-back fee payment (FEE-019, PAY-053, INV-D8, INV-B6)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;

  const standing = async (listingId: string, at = harness.clock.now()): Promise<string> =>
    (
      await query<Array<{ standing: string }>>(
        `SELECT pmtp_listing_fee_standing($1, $2) AS standing`,
        [listingId, at],
      )
    )[0]!.standing;
  const listingRow = async (listingId: string) =>
    (
      await query<Array<{ status: string; withdrawal_cause: string | null }>>(
        `SELECT status, withdrawal_cause FROM listings WHERE id = $1`,
        [listingId],
      )
    )[0]!;
  const isPublic = (listingId: string) =>
    harness.moduleRef.get(ListingDirectory).isPublic(harness.dataSource.manager, listingId);
  const publishNow = async (listingId: string) =>
    publish(harness, await signedInAgain(harness, world.owner), listingId);
  const invoiceNow = async (listingId: string) =>
    issueInvoice(harness, await signedInAgain(harness, world.owner), listingId);
  const payNext = async (listingId: string): Promise<ListingFeeInvoiceEntity> => {
    const { invoice } = await invoiceNow(listingId);
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    return invoice;
  };
  const lapse = () => harness.moduleRef.get(ListingFeeLapseJob).run();
  const firstFee = async () => scheduleFee(harness, await feeAdministrator(harness), 150_00);
  const at = (date: string, time = '10:00:00') =>
    harness.clock.set(new Date(`${date}T${time}.000Z`).toISOString());
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return error as Refusal;
    }
    throw new Error('expected a refusal, and the work succeeded');
  };

  /**
   * A migration's `down()` run inside a transaction that is always rolled
   * back, so it can be asked to revert without ever leaving the shared
   * schema reverted. Resolves to the refusal's message, or 'reverted'.
   */
  const revertRefusal = async (migration: MigrationInterface): Promise<string> => {
    const runner = harness.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await migration.down(runner);
      return 'reverted';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  };

  /** The invoice's money as the ledger has it: each posting kind, and the net per account. */
  const ledgerOf = async (invoiceId: string) => {
    const postings = await query<Array<{ kind: string; reverses: string | null }>>(
      `SELECT p.kind, p.reverses_posting_id AS reverses FROM ledger_postings p
        WHERE (p.source_type = 'listing_fee_invoice' AND p.source_id = $1)
           OR p.reverses_posting_id IN (SELECT id FROM ledger_postings
                                         WHERE source_type = 'listing_fee_invoice' AND source_id = $1)
        ORDER BY p.kind`,
      [invoiceId],
    );
    const net = await query<Array<{ type: string; net: string }>>(
      `SELECT a.type, sum(l.amount_minor)::text AS net
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
         JOIN ledger_postings p ON p.id = l.posting_id
        WHERE (p.source_type = 'listing_fee_invoice' AND p.source_id = $1)
           OR p.reverses_posting_id IN (SELECT id FROM ledger_postings
                                         WHERE source_type = 'listing_fee_invoice' AND source_id = $1)
        GROUP BY a.type ORDER BY a.type`,
      [invoiceId],
    );
    return { kinds: postings.map((row) => row.kind), net };
  };
  const chargebackOf = async (invoiceId: string) =>
    (
      await query<Array<{ ends_on: string; listing_id: string }>>(
        `SELECT to_char(ends_on, 'YYYY-MM-DD') AS ends_on, listing_id
           FROM listing_fee_chargebacks WHERE invoice_id = $1`,
        [invoiceId],
      )
    )[0] ?? null;
  const periodOf = async (invoiceId: string) =>
    (
      await query<Array<{ period: string }>>(
        `SELECT period::text AS period FROM listing_fee_periods WHERE invoice_id = $1`,
        [invoiceId],
      )
    )[0]?.period ?? null;
  const invoiceStatus = async (invoiceId: string) =>
    (
      await query<Array<{ status: string }>>(
        `SELECT status FROM listing_fee_invoices WHERE id = $1`,
        [invoiceId],
      )
    )[0]!.status;
  /** Paid, charged back once, its payment reversed once, and its money back to zero. */
  const expectChargedBack = async (invoiceId: string) => {
    expect(await invoiceStatus(invoiceId)).toBe('paid');
    expect(
      await count(`SELECT count(*)::int AS n FROM listing_fee_chargebacks WHERE invoice_id = $1`, [
        invoiceId,
      ]),
    ).toBe(1);
    const { kinds, net } = await ledgerOf(invoiceId);
    expect(kinds).toEqual(['listing_fee_paid', 'reversal']);
    expect(net.map((row) => [row.type, row.net])).toEqual([
      ['platform_revenue', '0'],
      ['provider_clearing', '0'],
    ]);
  };

  /* ------------------------------------------------------------ raw connections */

  const connection = async (): Promise<Client> => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    return client;
  };
  /** Waits until at least `n` other backends are blocked on a lock. */
  const waitUntilWaiting = async (n: number): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await count(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (waiting >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`fewer than ${n} backends ever waited`);
  };
  const waitUntilSomeoneWaits = async (): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const n = await count(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('no backend ever waited on the held lock');
  };

  beforeAll(async () => {
    harness = await bootApplication(FEE_START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(FEE_START);
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
  });

  /* ================================================================ the answer */

  describe('withdraws the listing (FEE-019)', () => {
    let listing: string;
    let invoice: ListingFeeInvoiceEntity;

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      invoice = await payNext(listing);
      await publishNow(listing);
      expect(await isPublic(listing)).toBe(true);
    });

    it('reverses the payment, ends the period today without touching it, hides the listing at once, and lapses it as fee_lapsed', async () => {
      at('2027-03-20');
      const receipt = await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
      expect(receipt).toMatchObject({ outcome: 'charged_back', duplicate: false });

      await expectChargedBack(invoice.id);
      expect(await chargebackOf(invoice.id)).toEqual({
        ends_on: '2027-03-20',
        listing_id: listing,
      });
      // The period as granted, unchanged: the chargeback is a record beside it.
      expect(await periodOf(invoice.id)).toBe('[2027-03-14,2027-04-14)');

      // 19 March was covered and stays so; from 20 March nothing is.
      expect(await standing(listing, new Date('2027-03-19T23:59:59.000Z'))).toBe('paid');
      expect(await standing(listing)).toBe('unpaid');
      expect(await isPublic(listing)).toBe(false);
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });

      expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
      });
      expect(await refusalOf(() => publishNow(listing))).toMatchObject({
        code: ErrorCode.PUBLISH_GATE_FAILED,
        unmetConditions: [PublishCondition.FeePaid],
      });

      await harness.deliverOutbox();
      expect(
        await query<Array<{ kind: string; details: Record<string, unknown> }>>(
          `SELECT kind, details FROM organization_notices
            WHERE organization_id = $1 AND kind IN ($2, 'listing_withdrawn') ORDER BY kind`,
          [world.ownerOrganization, OrganizationNoticeKind.ListingFeeChargedBack],
        ),
      ).toEqual([
        {
          kind: OrganizationNoticeKind.ListingFeeChargedBack,
          details: expect.objectContaining({
            invoiceId: invoice.id,
            endsOn: '2027-03-20',
          }) as unknown,
        },
        {
          kind: 'listing_withdrawn',
          details: expect.objectContaining({ cause: ListingWithdrawalCause.FeeLapsed }) as unknown,
        },
      ]);
    });

    it('stays invoiceable from today, and returns once paid again', async () => {
      at('2027-03-20');
      await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
      await lapse();

      const again = await payNext(listing);
      expect(again).toMatchObject({ periodStart: '2027-03-20', periodEnd: '2027-04-20' });
      expect(await standing(listing)).toBe('paid');
      await publishNow(listing);
      expect(await isPublic(listing)).toBe(true);
      // Two periods, as granted, overlap on paper; what each still covers does not.
      expect(
        await query<Array<{ period: string }>>(
          `SELECT period::text AS period FROM listing_fee_periods WHERE listing_id = $1 ORDER BY lower(period)`,
          [listing],
        ),
      ).toEqual([{ period: '[2027-03-14,2027-04-14)' }, { period: '[2027-03-20,2027-04-20)' }]);
    });

    it('moves nothing while a dispute is open, or when the platform wins it', async () => {
      at('2027-03-20');
      expect(await applyDispute(harness, disputeEvent(harness, invoice, 'opened'))).toMatchObject({
        outcome: 'disputed',
      });
      expect(await standing(listing)).toBe('paid');
      expect((await ledgerOf(invoice.id)).kinds).toEqual(['listing_fee_paid']);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM finance_alerts WHERE kind = 'listing_fee_dispute_opened'`,
        ),
      ).toBe(1);

      expect(await applyDispute(harness, disputeEvent(harness, invoice, 'won'))).toMatchObject({
        outcome: 'disputed',
      });
      expect(
        await query<Array<{ status: string }>>(`SELECT status FROM listing_fee_disputes`),
      ).toEqual([{ status: 'won' }]);
      expect(await standing(listing)).toBe('paid');
      expect(await isPublic(listing)).toBe(true);
      expect((await ledgerOf(invoice.id)).kinds).toEqual(['listing_fee_paid']);
      expect(await chargebackOf(invoice.id)).toBeNull();
    });

    it('applies a chargeback once, however often it is delivered', async () => {
      at('2027-03-20');
      const lost = disputeEvent(harness, invoice, 'lost');
      const deliveries = await Promise.allSettled(
        Array.from({ length: 4 }, () => applyDispute(harness, lost)),
      );
      expect(deliveries.every((delivery) => delivery.status === 'fulfilled')).toBe(true);
      await expectChargedBack(invoice.id);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM listing_fee_payment_events WHERE provider_event_id = $1`,
          [lost.id],
        ),
      ).toBe(1);
      expect(await applyDispute(harness, lost)).toMatchObject({ duplicate: true });
    });

    it('takes back a renewal paid in advance without touching the period still running', async () => {
      at('2027-04-01');
      const renewal = await payNext(listing);
      expect(renewal.periodStart).toBe('2027-04-14');

      at('2027-04-02');
      await applyDispute(harness, disputeEvent(harness, renewal, 'lost'));
      await expectChargedBack(renewal.id);
      // Ended before it began: it covers nothing.
      expect(await chargebackOf(renewal.id)).toMatchObject({ ends_on: '2027-04-14' });
      expect(await standing(listing)).toBe('paid');
      expect(await isPublic(listing)).toBe(true);
      at('2027-04-14');
      expect(await standing(listing)).toBe('unpaid');
      expect(await isPublic(listing)).toBe(false);
    });
  });

  /*
   * The product owner's answer of 2026-12-14 (FEE-021): a listing is invoiced
   * for the earliest dates it does not cover, not for the dates after its
   * last period. The invoice for a gap costs the whole monthly fee; there is
   * no pro-rating.
   */
  describe('invoices the earliest dates nothing covers (FEE-021)', () => {
    let listing: string;
    let march: ListingFeeInvoiceEntity;

    /** What each of the listing's periods still covers, earliest first. */
    const liveRanges = () =>
      query<Array<{ live: string }>>(
        `SELECT pmtp_listing_fee_period_live(p.period, c.ends_on)::text AS live
           FROM listing_fee_periods p
           LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = p.invoice_id
          WHERE p.listing_id = $1 ORDER BY lower(p.period), p.granted_at`,
        [listing],
      ).then((rows) => rows.map((row) => row.live));
    const overlappingPairs = () =>
      count(
        `WITH live AS (
           SELECT p.id, pmtp_listing_fee_period_live(p.period, c.ends_on) AS r
             FROM listing_fee_periods p
             LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = p.invoice_id
            WHERE p.listing_id = $1)
         SELECT count(*)::int AS n FROM live a JOIN live b ON a.id < b.id AND a.r && b.r`,
        [listing],
      );

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      march = await payNext(listing);
      await publishNow(listing);
    });

    it('bills the dates a mid-month chargeback leaves before a renewal already paid, at the full fee, and returns through the gate at once', async () => {
      at('2027-04-01');
      const april = await payNext(listing);
      expect(april).toMatchObject({ periodStart: '2027-04-14', periodEnd: '2027-05-14' });

      at('2027-04-05');
      await applyDispute(harness, disputeEvent(harness, march, 'lost'));
      await expectChargedBack(march.id);
      expect(await standing(listing)).toBe('unpaid');
      expect(await isPublic(listing)).toBe(false);
      expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
      });

      // Until 2026-12-14 this was refused: the listing was paid to 14 May,
      // more than a month ahead, and sat down until April's period began.
      const { invoice: gap } = await invoiceNow(listing);
      expect(gap).toMatchObject({
        periodStart: '2027-04-05',
        periodEnd: '2027-04-14',
        // The whole monthly fee for nine days: no pro-rating, by decision.
        feeAmountMinor: String(150_00),
        totalAmountMinor: String(150_00),
        listingFeeId: april.listingFeeId,
      });
      await applyFeeEvent(harness, feeEvent(harness, gap));
      expect(await standing(listing)).toBe('paid');
      await publishNow(listing);
      expect(await isPublic(listing)).toBe(true);
      // Covered without a break to 14 May, more than a month ahead: nothing more to bill yet.
      expect(await refusalOf(() => invoiceNow(listing))).toMatchObject({
        code: ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
      });

      // No overlap with what the listing already holds: March as far as it
      // still covers, the gap, and April as paid.
      expect(await liveRanges()).toEqual([
        '[2027-03-14,2027-04-05)',
        '[2027-04-05,2027-04-14)',
        '[2027-04-14,2027-05-14)',
      ]);
      expect(await overlappingPairs()).toBe(0);
      expect(await periodOf(gap.id)).toBe('[2027-04-05,2027-04-14)');

      // April follows on without a break, and its renewal follows April.
      at('2027-04-14');
      expect(await standing(listing)).toBe('paid');
      expect(await isPublic(listing)).toBe(true);
      expect((await invoiceNow(listing)).invoice).toMatchObject({
        periodStart: '2027-05-14',
        periodEnd: '2027-06-14',
      });
    });

    it('replaces an unpaid renewal with a month from the day a chargeback uncovers, and a late payment of the renewal goes to finance', async () => {
      at('2027-04-01');
      const { invoice: renewal } = await invoiceNow(listing);
      expect(renewal).toMatchObject({ periodStart: '2027-04-14', status: 'issued' });

      at('2027-04-05');
      await applyDispute(harness, disputeEvent(harness, march, 'lost'));
      // An unpaid renewal covers nothing, so the earliest uncovered dates run a
      // whole month from today; the renewal it replaces is voided.
      const { invoice: gap } = await invoiceNow(listing);
      expect(gap).toMatchObject({ periodStart: '2027-04-05', periodEnd: '2027-05-05' });
      expect(await invoiceStatus(renewal.id)).toBe('void');

      // The renewal's payment, arriving anyway, buys nothing and is queued.
      expect(await applyFeeEvent(harness, feeEvent(harness, renewal))).toMatchObject({
        outcome: 'reconciliation',
      });
      expect(
        await count(
          `SELECT count(*)::int AS n FROM fee_reconciliation_items WHERE invoice_id = $1`,
          [renewal.id],
        ),
      ).toBe(1);
      await applyFeeEvent(harness, feeEvent(harness, gap));
      expect(await standing(listing)).toBe('paid');
      expect((await invoiceNow(listing)).invoice).toMatchObject({
        periodStart: '2027-05-05',
        periodEnd: '2027-06-05',
      });
      expect(await overlappingPairs()).toBe(0);
    });

    it('bills a period charged back on its own first day from that day, though a paid invoice starts there', async () => {
      await applyDispute(harness, disputeEvent(harness, march, 'lost'));
      expect(await chargebackOf(march.id)).toMatchObject({ ends_on: '2027-03-14' });
      expect(await standing(listing)).toBe('unpaid');

      const { invoice: again } = await invoiceNow(listing);
      expect(again).toMatchObject({ periodStart: '2027-03-14', periodEnd: '2027-04-14' });
      await applyFeeEvent(harness, feeEvent(harness, again));
      expect(await standing(listing)).toBe('paid');
      expect(await liveRanges()).toEqual(['empty', '[2027-03-14,2027-04-14)']);
      // Two invoices, not void, now start on one day: the unique index this
      // migration replaced cannot hold them, so it will not be reverted over them.
      expect(await revertRefusal(new ListingFeeInvoiceCover1796500000000())).toMatch(
        /^Cannot revert ListingFeeInvoiceCover1796500000000: a listing holds two invoices/,
      );
    });

    it('bills a renewal charged back before it began from the day it would have begun', async () => {
      at('2027-04-01');
      const april = await payNext(listing);
      at('2027-04-02');
      await applyDispute(harness, disputeEvent(harness, april, 'lost'));
      at('2027-04-14');
      expect(await standing(listing)).toBe('unpaid');

      const { invoice: again } = await invoiceNow(listing);
      expect(again).toMatchObject({ periodStart: '2027-04-14', periodEnd: '2027-05-14' });
      await applyFeeEvent(harness, feeEvent(harness, again));
      expect(await standing(listing)).toBe('paid');
      expect(await overlappingPairs()).toBe(0);
    });

    it('still refuses an invoice for dates a paid period covers, in the database', async () => {
      at('2027-03-20');
      const raw = await refusalOf(() =>
        query(
          `INSERT INTO listing_fee_invoices
             (id, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
              tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end,
              time_zone, status, provider, provider_reference, issue_key, issued_by, issued_at)
           SELECT gen_random_uuid(), organization_id, listing_id, intent, listing_fee_id, currency,
                  fee_amount_minor, tax_treatment, tax_amount_minor, total_amount_minor,
                  '2027-03-20', '2027-04-20', time_zone, 'issued', provider,
                  'raw-' || gen_random_uuid(), 'raw-issue-key', issued_by, $2
             FROM listing_fee_invoices WHERE id = $1`,
          [march.id, harness.clock.now()],
        ),
      );
      expect(raw).toMatchObject({
        code: '23P01',
        constraint: 'listing_fee_invoices_one_per_period',
      });
    });
  });

  it('forfeits a response window: a listing published before the first fee is withdrawn like any other', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publishNow(listing);
    harness.clock.advanceSeconds(1);
    await firstFee();
    expect(await standing(listing)).toBe('response_window');

    const invoice = await payNext(listing);
    at('2027-03-14', '12:00:00');
    await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
    // Charged back on its first day: it covers nothing, and the window is gone with it.
    expect(await standing(listing)).toBe('unpaid');
    expect(await isPublic(listing)).toBe(false);
    expect(await lapse()).toMatchObject({ affected: 1 });
  });

  describe('money that paid nothing goes to the finance queue, and changes nothing', () => {
    it('a dispute of a payment for another amount, of a voided invoice, or of a reference never issued', async () => {
      await firstFee();
      const listing = await readyListing(harness, world, moderator, 'owner');
      const { invoice } = await invoiceNow(listing);

      expect(
        await applyDispute(harness, disputeEvent(harness, invoice, 'lost', { amountMinor: 99_00 })),
      ).toMatchObject({ outcome: 'reconciliation' });
      const stranger = disputeEvent(harness, invoice, 'lost', {
        providerReference: `sbx_fee_${randomUUID()}`,
      });
      expect(await applyDispute(harness, stranger)).toMatchObject({ outcome: 'unmatched' });

      // Voided: its period began unpaid and it was replaced.
      at('2027-03-15');
      await invoiceNow(listing);
      expect(await invoiceStatus(invoice.id)).toBe('void');
      expect(await applyDispute(harness, disputeEvent(harness, invoice, 'lost'))).toMatchObject({
        outcome: 'reconciliation',
      });

      expect(
        await query<Array<{ outcome: string; kind: string }>>(
          `SELECT outcome, kind FROM fee_reconciliation_items WHERE origin = 'provider_event' ORDER BY outcome`,
        ),
      ).toEqual([
        { outcome: 'amount_mismatch', kind: 'chargeback' },
        { outcome: 'dispute_on_unpaid_invoice', kind: 'chargeback' },
        { outcome: 'unmatched_dispute', kind: 'chargeback' },
      ]);
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_disputes`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_chargebacks`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM ledger_postings`)).toBe(0);
    });
  });

  /* ========================================================== a chargeback first */

  it('a chargeback delivered before its payment: the payment still pays, and is reversed with it', async () => {
    await firstFee();
    const listing = await readyListing(harness, world, moderator, 'owner');
    const { invoice } = await invoiceNow(listing);

    expect(await applyDispute(harness, disputeEvent(harness, invoice, 'lost'))).toMatchObject({
      outcome: 'charged_back',
    });
    expect(await invoiceStatus(invoice.id)).toBe('issued');
    expect((await ledgerOf(invoice.id)).kinds).toEqual([]);

    expect(await applyFeeEvent(harness, feeEvent(harness, invoice))).toMatchObject({
      outcome: 'paid',
    });
    await expectChargedBack(invoice.id);
    expect(await standing(listing)).toBe('unpaid');
    expect(await refusalOf(() => publishNow(listing))).toMatchObject({
      unmetConditions: [PublishCondition.FeePaid],
    });
  });

  /* ============================================== a payment racing its chargeback */

  describe('a payment and its chargeback applied at the same moment (FEE-019, INV-B6)', () => {
    let listing: string;
    let invoice: ListingFeeInvoiceEntity;

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      invoice = (await invoiceNow(listing)).invoice;
    });

    it('forced, the payment commits first: the chargeback read the invoice unpaid, is refused at its commit, and runs again to reverse it', async () => {
      const holder = await connection();
      let charging: Promise<unknown>;
      try {
        await holder.query('BEGIN');
        // SHARE lets the chargeback read the invoice, and stops it at its own row.
        await holder.query('LOCK TABLE listing_fee_chargebacks IN SHARE MODE');
        charging = applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
        await waitUntilSomeoneWaits();

        expect(await applyFeeEvent(harness, feeEvent(harness, invoice))).toMatchObject({
          outcome: 'paid',
        });
        expect((await ledgerOf(invoice.id)).kinds).toEqual(['listing_fee_paid']);
        expect(await standing(listing)).toBe('paid');

        await holder.query('COMMIT');
        expect(await charging).toMatchObject({ outcome: 'charged_back' });
      } finally {
        await holder.end();
      }
      await expectChargedBack(invoice.id);
      expect(await standing(listing)).toBe('unpaid');
      // The chargeback, run again, found the invoice paid and posted the reversal itself.
      expect(
        await query<Array<{ reversal: string | null }>>(
          `SELECT metadata->>'reversalPostingId' AS reversal FROM audit_events
            WHERE action = 'listing_fee.charged_back' AND target_id = $1`,
          [invoice.id],
        ),
      ).toEqual([{ reversal: expect.any(String) as unknown }]);
    });

    it('forced, the chargeback commits first: the payment read nothing, then finds it, pays and reverses in one', async () => {
      const holder = await connection();
      let paying: Promise<unknown>;
      try {
        await holder.query('BEGIN');
        // SHARE lets the payment read the invoice, and stops it at its write.
        await holder.query('LOCK TABLE listing_fee_invoices IN SHARE MODE');
        paying = applyFeeEvent(harness, feeEvent(harness, invoice));
        await waitUntilSomeoneWaits();

        expect(await applyDispute(harness, disputeEvent(harness, invoice, 'lost'))).toMatchObject({
          outcome: 'charged_back',
        });
        expect(await chargebackOf(invoice.id)).not.toBeNull();
        expect((await ledgerOf(invoice.id)).kinds).toEqual([]);

        await holder.query('COMMIT');
        expect(await paying).toMatchObject({ outcome: 'paid' });
      } finally {
        await holder.end();
      }
      await expectChargedBack(invoice.id);
      expect(await standing(listing)).toBe('unpaid');
      expect(
        await query<Array<{ reversal: string | null }>>(
          `SELECT metadata->>'reversalPostingId' AS reversal FROM audit_events
            WHERE action = 'listing_fee.charged_back' AND target_id = $1`,
          [invoice.id],
        ),
      ).toEqual([{ reversal: null }]);
    });

    it('ten rounds free-running: every invoice ends paid, charged back, reversed exactly once, and its money at zero', async () => {
      const invoices = [invoice];
      for (let round = 1; round < 10; round += 1) {
        const other = await readyListing(harness, world, moderator, 'owner');
        invoices.push((await invoiceNow(other)).invoice);
      }
      const tally = { reversedByChargeback: 0, reversedByPayment: 0 };
      for (const [round, each] of invoices.entries()) {
        // Even rounds hold the payment back a little, odd rounds the
        // chargeback, so both orders of commit come up.
        const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const ordered = [
          async () => {
            if (round % 2 === 0) await pause(40);
            return applyFeeEvent(harness, feeEvent(harness, each));
          },
          async () => {
            if (round % 2 === 1) await pause(40);
            return applyDispute(harness, disputeEvent(harness, each, 'lost'));
          },
        ];
        const results = await Promise.allSettled(ordered.map((run) => run()));
        expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
        await expectChargedBack(each.id);
        const [audit] = await query<Array<{ reversal: string | null }>>(
          `SELECT metadata->>'reversalPostingId' AS reversal FROM audit_events
            WHERE action = 'listing_fee.charged_back' AND target_id = $1`,
          [each.id],
        );
        if (audit!.reversal === null) tally.reversedByPayment += 1;
        else tally.reversedByChargeback += 1;
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `payment against chargeback, 10 rounds: reversed by the chargeback ${tally.reversedByChargeback}, by the payment ${tally.reversedByPayment}`,
      );
    });

    it('forced at commit, each blind to the other: the second to check waits on the invoice’s row, then is refused', async () => {
      const [payer, charger] = [await connection(), await connection()];
      const disputeId = randomUUID();
      try {
        await payer.query('BEGIN');
        await payer.query(
          `UPDATE listing_fee_invoices SET status = 'paid', paid_at = now(), paid_by_event = 'raw:pay'
            WHERE id = $1`,
          [invoice.id],
        );
        await payer.query(
          `INSERT INTO listing_fee_periods (id, invoice_id, listing_id, period, granted_at)
           SELECT $1, id, listing_id, daterange(period_start, period_end, '[)'), now()
             FROM listing_fee_invoices WHERE id = $2`,
          [randomUUID(), invoice.id],
        );
        await charger.query('BEGIN');
        await charger.query(
          `INSERT INTO listing_fee_disputes
             (id, invoice_id, provider, provider_reference, status, amount_minor, currency, opened_at, decided_at)
           VALUES ($1, $2, $3, $4, 'lost', $5, $6, now(), now())`,
          [disputeId, invoice.id, invoice.provider, invoice.providerReference, 150_00, 'GHS'],
        );
        await charger.query(
          `INSERT INTO listing_fee_chargebacks
             (id, dispute_id, invoice_id, listing_id, amount_minor, currency, ends_on, charged_back_at, recorded_at)
           VALUES ($1, $2, $3, $4, $5, 'GHS', '2027-03-14', now(), now())`,
          [randomUUID(), disputeId, invoice.id, listing, 150_00],
        );
        // The chargeback checks now, before the payment commits: it must wait on the invoice.
        const checking = charger.query('SET CONSTRAINTS ALL IMMEDIATE').then(
          () => 'passed',
          (error: Refusal) => `${error.code}:${error.constraint}`,
        );
        await waitUntilSomeoneWaits();
        // The payment checks and commits without a reversal: it sees no chargeback.
        await payer.query('SET CONSTRAINTS ALL IMMEDIATE');
        await payer.query('COMMIT');
        expect(await checking).toBe('23514:listing_fee_chargebacks_reversed');
        await charger.query('ROLLBACK');
      } finally {
        await Promise.all([payer.end(), charger.end()]);
      }
      expect(await chargebackOf(invoice.id)).toBeNull();
    });
  });

  /* ============================================ a chargeback racing a publication */

  describe('a chargeback racing a publication (INV-D8)', () => {
    let listing: string;
    let invoice: ListingFeeInvoiceEntity;

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      invoice = await payNext(listing);
    });

    it('forced, the publication commits first: published, then hidden the moment the chargeback commits, and lapsed', async () => {
      const holder = await connection();
      let charging: Promise<unknown>;
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE listing_fee_chargebacks IN SHARE MODE');
        charging = applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
        await waitUntilSomeoneWaits();

        await publishNow(listing);
        expect(await isPublic(listing)).toBe(true);

        await holder.query('COMMIT');
        expect(await charging).toMatchObject({ outcome: 'charged_back' });
      } finally {
        await holder.end();
      }
      expect(await isPublic(listing)).toBe(false);
      expect(await lapse()).toMatchObject({ affected: 1 });
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
      });
    });

    it('forced, the chargeback is written first: the publication waits on the listing’s row, then is refused', async () => {
      const holder = await connection();
      let charging: Promise<unknown>;
      let publishing: Promise<unknown>;
      try {
        await holder.query('BEGIN');
        // The chargeback writes its row, which key-shares the listing's, then
        // stops at the ledger, before its commit.
        await holder.query('LOCK TABLE ledger_postings IN SHARE MODE');
        charging = applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
        await waitUntilWaiting(1);
        publishing = publishNow(listing).then(
          () => 'published',
          (error: Refusal) => error,
        );
        await waitUntilWaiting(2);

        await holder.query('COMMIT');
        expect(await charging).toMatchObject({ outcome: 'charged_back' });
        expect(await publishing).toMatchObject({
          code: ErrorCode.PUBLISH_GATE_FAILED,
          unmetConditions: [PublishCondition.FeePaid],
        });
      } finally {
        await holder.end();
      }
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Submitted });
      expect(await isPublic(listing)).toBe(false);
    });
  });

  /* ======================================================= the database alone */

  describe('the database, on its own', () => {
    let listing: string;
    let invoice: ListingFeeInvoiceEntity;
    const lostDispute = async (client: Client | null, status = 'lost') => {
      const id = randomUUID();
      const sql = `INSERT INTO listing_fee_disputes
           (id, invoice_id, provider, provider_reference, status, amount_minor, currency, opened_at, decided_at)
         VALUES ($1, $2, $3, $4, $5, 15000, 'GHS', now(), CASE WHEN $5 IN ('won', 'lost') THEN now() END)`;
      const parameters = [id, invoice.id, invoice.provider, invoice.providerReference, status];
      if (client) await client.query(sql, parameters);
      else await query(sql, parameters);
      return id;
    };
    const chargebackRaw = (client: Client | null, disputeId: string) => {
      const sql = `INSERT INTO listing_fee_chargebacks
           (id, dispute_id, invoice_id, listing_id, amount_minor, currency, ends_on, charged_back_at, recorded_at)
         VALUES ($1, $2, $3, $4, 15000, 'GHS', '2027-03-20', now(), now())`;
      const parameters = [randomUUID(), disputeId, invoice.id, listing];
      return client ? client.query(sql, parameters) : query(sql, parameters);
    };
    const refusal = (work: Promise<unknown>) =>
      work.then(
        () => 'accepted',
        (error: Refusal) => `${error.code}:${error.constraint}`,
      );

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      invoice = await payNext(listing);
    });

    it('refuses at commit a chargeback of a paid invoice whose payment is not reversed', async () => {
      const client = await connection();
      try {
        await client.query('BEGIN');
        const disputeId = await lostDispute(client);
        await chargebackRaw(client, disputeId);
        expect(await refusal(client.query('COMMIT'))).toBe(
          '23514:listing_fee_chargebacks_reversed',
        );
      } finally {
        await client.end();
      }
      expect(await chargebackOf(invoice.id)).toBeNull();
    });

    it('refuses a chargeback of a dispute not lost, a decided dispute decided again, and any deletion', async () => {
      const open = await lostDispute(null, 'open');
      expect(await refusal(chargebackRaw(null, open))).toBe(
        '23514:listing_fee_chargebacks_from_lost_dispute',
      );
      await query(
        `UPDATE listing_fee_disputes SET status = 'won', decided_at = now() WHERE id = $1`,
        [open],
      );
      expect(await refusal(chargebackRaw(null, open))).toBe(
        '23514:listing_fee_chargebacks_from_lost_dispute',
      );
      expect(
        await refusal(
          query(`UPDATE listing_fee_disputes SET status = 'lost' WHERE id = $1`, [open]),
        ),
      ).toBe('23514:listing_fee_disputes_transition');
      expect(await refusal(query(`DELETE FROM listing_fee_disputes WHERE id = $1`, [open]))).toBe(
        '23514:listing_fee_disputes_transition',
      );
    });

    it('will not revert its migration while a chargeback exists, and says why rather than failing a check', async () => {
      await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
      const message = await revertRefusal(new ListingFeeDisputes1796490000000());
      expect(message).toMatch(
        /^Cannot revert ListingFeeDisputes1796490000000 while it holds records/,
      );
      expect(message).toContain('1 chargeback(s)');
      expect(message).toContain('1 dispute(s)');
      expect(message).not.toContain('listing_fee_payment_events_type_valid');
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_chargebacks`)).toBe(1);
    });

    it('keeps a charged-back period, the chargeback and the dispute as they were written', async () => {
      at('2027-03-20');
      await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
      expect(
        await refusal(query(`UPDATE listing_fee_chargebacks SET ends_on = '2027-04-14'`)),
      ).toBe('23514:listing_fee_chargebacks_immutable');
      expect(await refusal(query(`DELETE FROM listing_fee_chargebacks`))).toBe(
        '23514:listing_fee_chargebacks_immutable',
      );
      expect(await refusal(query(`UPDATE listing_fee_periods SET granted_at = now()`))).toBe(
        '23514:listing_fee_periods_immutable',
      );
      expect(await refusal(query(`UPDATE listing_fee_disputes SET status = 'won'`))).toBe(
        '23514:listing_fee_disputes_transition',
      );
    });

    it('still refuses a period overlapping what another still covers, but not the dates a chargeback took away', async () => {
      at('2027-03-20');
      await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
      const back = await payNext(listing);
      expect(back.periodStart).toBe('2027-03-20');
      // Now [14 March, 20 March) and [20 March, 20 April) are covered. A
      // period from 10 April overlaps the second, whatever the first lost.
      const shifted = randomUUID();
      const insert = `INSERT INTO listing_fee_invoices
           (id, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
            tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end, time_zone,
            status, provider, provider_reference, issue_key, issued_by, issued_at)
         SELECT $1::uuid, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
                tax_treatment, tax_amount_minor, total_amount_minor, '2027-04-10', '2027-05-10', time_zone,
                'issued', provider, 'raw_' || $1::text, 'raw-' || $1::text, issued_by, issued_at
           FROM listing_fee_invoices WHERE id = $2`;
      // Since slice 7 the invoice itself is refused (FEE-021). To reach the
      // period guard behind it, insert it with that one trigger off, in a
      // transaction that turns it back on before it commits.
      expect(await refusal(query(insert, [shifted, back.id]))).toBe(
        '23P01:listing_fee_invoices_one_per_period',
      );
      await harness.dataSource.transaction(async (manager) => {
        await manager.query(
          `ALTER TABLE listing_fee_invoices DISABLE TRIGGER listing_fee_invoices_one_per_period`,
        );
        await manager.query(insert, [shifted, back.id]);
        await manager.query(
          `ALTER TABLE listing_fee_invoices ENABLE TRIGGER listing_fee_invoices_one_per_period`,
        );
      });
      const client = await connection();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE listing_fee_invoices SET status = 'paid', paid_at = now(), paid_by_event = 'raw' WHERE id = $1`,
          [shifted],
        );
        expect(
          await refusal(
            client.query(
              `INSERT INTO listing_fee_periods (id, invoice_id, listing_id, period, granted_at)
               VALUES ($1, $2, $3, '[2027-04-10,2027-05-10)', now())`,
              [randomUUID(), shifted, listing],
            ),
          ),
        ).toBe('23P01:listing_fee_periods_no_overlap');
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    });
  });
});
