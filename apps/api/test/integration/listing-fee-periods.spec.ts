import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { PaymentInbox, SandboxPaymentGateway } from '../../src/modules/payments/public';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import {
  applyFeeEvent,
  backendOf,
  draftListing,
  feeAdministrator,
  feeEvent,
  feePostingsOf,
  issueInvoice,
  periodsOf,
  scheduleFee,
  waitUntilWaiting,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';

interface DatabaseRefusal {
  readonly code?: string;
  readonly constraint?: string;
}

const FEE_START = '2027-03-14T09:00:00.000Z';

/**
 * INV-B12 (FEE-006 to FEE-008): one paid invoice grants exactly one period,
 * however often or concurrently its provider event arrives.
 *
 * The same shape of problem as INV-A's double-selling, held to the same
 * standard: real transactions on PostgreSQL competing for one period at the
 * same moment, through the use-case and past it; raw writes at a barrier;
 * a forced interleaving seen waiting in `pg_stat_activity`. The use-case
 * takes no lock of its own before deciding to pay, so whatever these tests
 * prove, the database proves.
 */
describe('one paid invoice grants exactly one period (INV-B12, FEE-006 to FEE-008)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let owner: Person;
  let listingId: string;
  let invoice: ListingFeeInvoiceEntity;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;

  /** What the database holds for an invoice: never more than one of each. */
  const holdings = async (invoiceId: string) => ({
    status: (
      await query<Array<{ status: string }>>(
        `SELECT status FROM listing_fee_invoices WHERE id = $1`,
        [invoiceId],
      )
    )[0]!.status,
    periods: await count(
      `SELECT count(*)::int AS n FROM listing_fee_periods WHERE invoice_id = $1`,
      [invoiceId],
    ),
    postings: (await feePostingsOf(harness, invoiceId)).length,
    paidEvents: await count(
      `SELECT count(*)::int AS n FROM listing_fee_payment_events WHERE invoice_id = $1 AND outcome = 'paid'`,
      [invoiceId],
    ),
  });

  /** Pairs of one listing's periods that overlap. Always zero. */
  const overlappingPeriods = (): Promise<number> =>
    count(
      `SELECT count(*)::int AS n FROM listing_fee_periods a JOIN listing_fee_periods b
          ON a.listing_id = b.listing_id AND a.id < b.id AND a.period && b.period`,
    );

  const settle = <T>(work: Array<() => Promise<T>>) => Promise.allSettled(work.map((run) => run()));
  const fulfilled = <T>(results: PromiseSettledResult<T>[]) =>
    results.filter((result): result is PromiseFulfilledResult<T> => result.status === 'fulfilled');

  /* ----------------------------------------------- raw connections at a barrier */

  const connections = async (count: number): Promise<Client[]> => {
    const clients = Array.from(
      { length: count },
      () => new Client({ connectionString: process.env.DATABASE_URL }),
    );
    await Promise.all(clients.map((client) => client.connect()));
    return clients;
  };

  const atBarrier = async <T>(
    clients: Client[],
    write: (client: Client, index: number) => Promise<T>,
  ): Promise<PromiseSettledResult<T>[]> => {
    await Promise.all(clients.map((client) => client.query('BEGIN')));
    return Promise.allSettled(
      clients.map(async (client, index) => {
        try {
          const result = await write(client, index);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }),
    );
  };
  const constraintsOf = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => {
        const refusal = result.reason as DatabaseRefusal;
        return `${refusal.code}:${refusal.constraint}`;
      });

  /** Waits until some backend other than the pool's asking one is blocked on a lock. */
  const waitUntilSomeoneWaits = async (): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await count(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (waiting > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the replacement never waited on the payment');
  };

  /** Pays an invoice and grants its period, by raw SQL, as the use-case would. */
  const payRaw = async (client: Client, invoiceId: string) => {
    await client.query(
      `UPDATE listing_fee_invoices SET status = 'paid', paid_at = now(), paid_by_event = $2
        WHERE id = $1`,
      [invoiceId, `raw:${randomUUID()}`],
    );
    await grantRaw(client, invoiceId);
  };
  const grantRaw = (client: Client, invoiceId: string) =>
    client.query(
      `INSERT INTO listing_fee_periods (id, invoice_id, listing_id, period, granted_at)
       SELECT $1, id, listing_id, daterange(period_start, period_end, '[)'), now()
         FROM listing_fee_invoices WHERE id = $2`,
      [randomUUID(), invoiceId],
    );

  /** A second issued invoice for the listing whose period overlaps the first's by `shift` days. */
  /**
   * An invoice for dates `invoice` covers, `shift` days on. Since slice 7
   * (FEE-021) the database refuses one outright
   * (`listing_fee_invoices_one_per_period`), so to reach the period guard
   * behind it this inserts it with that one trigger off, in one transaction
   * that turns it back on before committing: no other session ever sees it
   * off.
   */
  const overlappingInvoice = async (shift: number): Promise<string> => {
    const id = randomUUID();
    const insert = `INSERT INTO listing_fee_invoices
         (id, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
          tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end, time_zone,
          status, provider, provider_reference, issue_key, issued_by, issued_at)
       SELECT $1::uuid, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
              tax_treatment, tax_amount_minor, total_amount_minor, period_start + $3::int,
              period_end + $3::int, time_zone, 'issued', provider, 'raw_' || $1::text,
              'raw-' || $1::text, issued_by, issued_at
         FROM listing_fee_invoices WHERE id = $2`;
    await expect(query(insert, [id, invoice.id, shift])).rejects.toMatchObject({
      code: '23P01',
      constraint: 'listing_fee_invoices_one_per_period',
    });
    await harness.dataSource.transaction(async (manager) => {
      await manager.query(
        `ALTER TABLE listing_fee_invoices DISABLE TRIGGER listing_fee_invoices_one_per_period`,
      );
      await manager.query(insert, [id, invoice.id, shift]);
      await manager.query(
        `ALTER TABLE listing_fee_invoices ENABLE TRIGGER listing_fee_invoices_one_per_period`,
      );
    });
    return id;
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
    owner = world.owner;
    await scheduleFee(harness, await feeAdministrator(harness), 150_00);
    listingId = await draftListing(harness, world);
    invoice = (await issueInvoice(harness, owner, listingId)).invoice;
  });

  describe('one event, applied once', () => {
    it('pays the invoice, grants its period and posts its fee, in one transaction', async () => {
      const receipt = await applyFeeEvent(harness, feeEvent(harness, invoice));

      expect(receipt).toEqual({ invoiceId: invoice.id, outcome: 'paid', duplicate: false });
      expect(await holdings(invoice.id)).toEqual({
        status: 'paid',
        periods: 1,
        postings: 1,
        paidEvents: 1,
      });
      expect(await periodsOf(harness, listingId)).toEqual([
        { invoice_id: invoice.id, period: '[2027-03-14,2027-04-14)' },
      ]);
      expect(await feePostingsOf(harness, invoice.id)).toMatchObject([
        { revenue: '15000', clearing: '15000' },
      ]);
    });

    it('records processing and failure, and reconciles a payment that is not the invoice’s total, granting nothing', async () => {
      for (const type of ['payment.processing', 'payment.failed'] as const) {
        expect((await applyFeeEvent(harness, feeEvent(harness, invoice, { type }))).outcome).toBe(
          'recorded',
        );
      }
      for (const wrong of [{ amountMinor: 149_99 }, { currency: 'USD' }]) {
        expect((await applyFeeEvent(harness, feeEvent(harness, invoice, wrong))).outcome).toBe(
          'reconciliation',
        );
      }
      expect(await holdings(invoice.id)).toEqual({
        status: 'issued',
        periods: 0,
        postings: 0,
        paidEvents: 0,
      });
      expect(
        await query<Array<{ reconciliation_reason: string }>>(
          `SELECT reconciliation_reason FROM listing_fee_payment_events
            WHERE outcome = 'reconciliation' ORDER BY reconciliation_reason`,
        ),
      ).toEqual([
        { reconciliation_reason: 'amount_mismatch' },
        { reconciliation_reason: 'amount_mismatch' },
      ]);
    });

    it('answers a repeat of the same event, and a second payment of a paid invoice, with no second period', async () => {
      const event = feeEvent(harness, invoice);
      await applyFeeEvent(harness, event);
      expect(await applyFeeEvent(harness, event)).toEqual({
        invoiceId: invoice.id,
        outcome: 'paid',
        duplicate: true,
      });
      expect((await applyFeeEvent(harness, feeEvent(harness, invoice))).outcome).toBe(
        'reconciliation',
      );
      expect(await holdings(invoice.id)).toMatchObject({ periods: 1, postings: 1, paidEvents: 1 });
    });

    it('takes the signed delivery through the inbox, once however often it is delivered', async () => {
      const delivery = await use(SandboxPaymentGateway).report(
        invoice.providerReference,
        Number(invoice.totalAmountMinor),
        invoice.currency,
        'succeeded',
      );
      const accepted = await settle(
        Array.from(
          { length: 8 },
          () => () => use(PaymentInbox).accept(delivery.raw, delivery.signature),
        ),
      );
      expect(fulfilled(accepted).filter((result) => !result.value.duplicate)).toHaveLength(1);
      await harness.deliverOutbox();

      expect(await holdings(invoice.id)).toEqual({
        status: 'paid',
        periods: 1,
        postings: 1,
        paidEvents: 1,
      });
      // The fee's event never reached the guest-payment path.
      expect(await count(`SELECT count(*)::int AS n FROM reconciliation_items`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM payment_events`)).toBe(0);
    });
  });

  describe('forged, out of order and unmatched (PAY-020, INV-B3, INV-B4)', () => {
    it('refuses a forged delivery, ignores older news after the payment, and sends a payment for no invoice to reconciliation', async () => {
      const gateway = use(SandboxPaymentGateway);
      const inbox = use(PaymentInbox);

      // Forged: the fee's own reference and total, with a signature the provider never made.
      const genuine = await gateway.report(
        invoice.providerReference,
        Number(invoice.totalAmountMinor),
        invoice.currency,
        'succeeded',
      );
      await expect(inbox.accept(genuine.raw, 'forged-signature')).rejects.toMatchObject({
        code: ErrorCode.WEBHOOK_SIGNATURE_INVALID,
      });
      const tampered = Buffer.from(genuine.raw.toString().replace(/15000/g, '1'));
      await expect(inbox.accept(tampered, genuine.signature)).rejects.toMatchObject({
        code: ErrorCode.WEBHOOK_SIGNATURE_INVALID,
      });
      await harness.deliverOutbox();
      expect(await holdings(invoice.id)).toEqual({
        status: 'issued',
        periods: 0,
        postings: 0,
        paidEvents: 0,
      });

      // Out of order: the success first, then the older processing and failure.
      const paidAt = harness.clock.now();
      await applyFeeEvent(harness, feeEvent(harness, invoice, { occurredAt: paidAt }));
      for (const type of ['payment.processing', 'payment.failed'] as const) {
        const late = await applyFeeEvent(
          harness,
          feeEvent(harness, invoice, { type, occurredAt: new Date(paidAt.getTime() - 60_000) }),
        );
        expect(late.outcome).toBe('recorded');
      }
      expect(await holdings(invoice.id)).toEqual({
        status: 'paid',
        periods: 1,
        postings: 1,
        paidEvents: 1,
      });

      // Unmatched: a signed payment whose reference is no invoice and no booking.
      const stray = await gateway.report('sbx_fee_no_such_invoice', 150_00, 'GHS', 'succeeded');
      expect((await inbox.accept(stray.raw, stray.signature)).duplicate).toBe(false);
      await harness.deliverOutbox();
      expect(
        await query(
          `SELECT r.reason FROM reconciliation_items r
             JOIN payment_events e ON e.id = r.payment_event_id
            WHERE e.provider_reference = $1`,
          ['sbx_fee_no_such_invoice'],
        ),
      ).toEqual([{ reason: 'unmatched_payment' }]);
      expect(await count(`SELECT count(*)::int AS n FROM listing_fee_payment_events`)).toBe(3);
    });
  });

  describe('concurrent deliveries competing for the period', () => {
    it('grants one period when the same event is applied eight times at once, over five rounds', async () => {
      for (let round = 0; round < 5; round += 1) {
        if (round > 0) {
          listingId = await draftListing(harness, world);
          invoice = (await issueInvoice(harness, owner, listingId)).invoice;
        }
        const event = feeEvent(harness, invoice);

        const results = await settle(
          Array.from({ length: 8 }, () => () => applyFeeEvent(harness, event)),
        );

        expect(fulfilled(results)).toHaveLength(8);
        expect(fulfilled(results).filter((result) => !result.value.duplicate)).toHaveLength(1);
        expect(await holdings(invoice.id)).toEqual({
          status: 'paid',
          periods: 1,
          postings: 1,
          paidEvents: 1,
        });
      }
      expect(await overlappingPeriods()).toBe(0);
    });

    it('grants one period when six different payments of one invoice arrive at once, and reconciles the rest', async () => {
      for (let round = 0; round < 5; round += 1) {
        if (round > 0) {
          listingId = await draftListing(harness, world);
          invoice = (await issueInvoice(harness, owner, listingId)).invoice;
        }
        const events = Array.from({ length: 6 }, () => feeEvent(harness, invoice));

        const results = await settle(events.map((event) => () => applyFeeEvent(harness, event)));

        const outcomes = fulfilled(results)
          .map((result) => result.value.outcome)
          .sort();
        expect(outcomes).toEqual(['paid', ...Array(5).fill('reconciliation')].sort());
        expect(await holdings(invoice.id)).toEqual({
          status: 'paid',
          periods: 1,
          postings: 1,
          paidEvents: 1,
        });
        expect(
          await count(
            `SELECT count(*)::int AS n FROM listing_fee_payment_events
              WHERE invoice_id = $1 AND reconciliation_reason = 'invoice_already_paid'`,
            [invoice.id],
          ),
        ).toBe(5);
      }
      expect(await overlappingPeriods()).toBe(0);
    });

    it('never both voids an invoice and pays it when its late payment races its replacement', async () => {
      const listings: string[] = [];
      const invoices: ListingFeeInvoiceEntity[] = [invoice];
      listings.push(listingId);
      for (let round = 1; round < 6; round += 1) {
        const next = await draftListing(harness, world);
        listings.push(next);
        invoices.push((await issueInvoice(harness, owner, next)).invoice);
      }
      const subject = await owner.subject();
      const frozen = { ...owner, subject: () => Promise.resolve(subject) };
      // A day on, each invoice's period has begun unpaid: a new request replaces it.
      harness.clock.advanceSeconds(86_400);
      const outcomes: string[] = [];

      for (const [round, late] of invoices.entries()) {
        const [payment, reissue] = await Promise.allSettled([
          applyFeeEvent(harness, feeEvent(harness, late)),
          issueInvoice(harness, frozen, listings[round]!),
        ]);

        expect(payment.status).toBe('fulfilled');
        expect(reissue.status).toBe('fulfilled');
        const outcome = (payment as PromiseFulfilledResult<{ outcome: string }>).value.outcome;
        outcomes.push(outcome);
        const replacement = (
          reissue as PromiseFulfilledResult<{ invoice: ListingFeeInvoiceEntity }>
        ).value.invoice;
        const held = await holdings(late.id);
        if (outcome === 'paid') {
          // Paid first: its period stands, and the replacement follows it.
          expect(held).toEqual({ status: 'paid', periods: 1, postings: 1, paidEvents: 1 });
          expect(replacement.periodStart).toBe(late.periodEnd);
        } else {
          // Voided first: the payment is reconciled and grants nothing.
          expect(outcome).toBe('reconciliation');
          expect(held).toEqual({ status: 'void', periods: 0, postings: 0, paidEvents: 0 });
        }
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(`late payments racing a replacement: ${outcomes.join(', ')}`);
      expect(await overlappingPeriods()).toBe(0);
    });

    it('makes a replacement that decided to void an invoice being paid wait, and then follow the paid period; after a rollback, void it', async () => {
      const subject = await owner.subject();
      const frozen = { ...owner, subject: () => Promise.resolve(subject) };
      const second = await draftListing(harness, world);
      const invoices = {
        COMMIT: { listing: listingId, invoice },
        ROLLBACK: {
          listing: second,
          invoice: (await issueInvoice(harness, owner, second)).invoice,
        },
      };
      harness.clock.advanceSeconds(86_400);

      for (const ending of ['COMMIT', 'ROLLBACK'] as const) {
        const { listing, invoice: late } = invoices[ending];
        const [payer] = await connections(1);
        try {
          await payer!.query('BEGIN');
          await payRaw(payer!, late.id);
          // The replacement reads the invoice as open and no period paid, then
          // waits on the row the payment holds.
          const replacing = issueInvoice(harness, frozen, listing);
          await waitUntilSomeoneWaits();
          await payer!.query(ending);
          const { invoice: replacement } = await replacing;

          if (ending === 'COMMIT') {
            expect(await holdings(late.id)).toMatchObject({ status: 'paid', periods: 1 });
            expect(replacement.periodStart).toBe(late.periodEnd);
          } else {
            expect(await holdings(late.id)).toMatchObject({ status: 'void', periods: 0 });
            expect(replacement.periodStart).toBe('2027-03-15');
          }
        } finally {
          await payer!.end();
        }
      }
      expect(await overlappingPeriods()).toBe(0);
    });

    it('replays the invoice a repeat of the same request committed between the repeat’s lookup by key and its lookup of the open invoice', async () => {
      const repeated = await draftListing(harness, world);
      const key = 'issue-key-between-reads';
      const [blocker, first] = await connections(2);
      try {
        // Holds the repeat after its lookup by key: it reads the listing's
        // paid periods next, before it looks for an open invoice.
        await blocker!.query('BEGIN');
        await blocker!.query('LOCK TABLE listing_fee_periods IN ACCESS EXCLUSIVE MODE');
        const repeat = issueInvoice(harness, owner, repeated, key);
        await waitUntilSomeoneWaits();

        // The first request with that key commits now, in between.
        const firstId = randomUUID();
        await first!.query(
          `INSERT INTO listing_fee_invoices
             (id, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
              tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end, time_zone,
              status, provider, provider_reference, issue_key, issued_by, issued_at)
           SELECT $1::uuid, organization_id, $3::uuid, intent, listing_fee_id, currency, fee_amount_minor,
                  tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end,
                  time_zone, 'issued', provider, 'raw_' || $1::text, $4, issued_by, issued_at
             FROM listing_fee_invoices WHERE id = $2`,
          [firstId, invoice.id, repeated, key],
        );
        await blocker!.query('COMMIT');

        const answer = await repeat;
        expect(answer).toMatchObject({ replayed: true, invoice: { id: firstId } });
        expect(
          await count(`SELECT count(*)::int AS n FROM listing_fee_invoices WHERE listing_id = $1`, [
            repeated,
          ]),
        ).toBe(1);
      } finally {
        await Promise.all([blocker!.end(), first!.end()]);
      }
    });

    it('issues one invoice for the next period when eight requests race for it, and one for eight repeats of one request', async () => {
      const other = await draftListing(harness, world);
      const distinct = await settle(
        Array.from({ length: 8 }, () => () => issueInvoice(harness, owner, other)),
      );
      expect(fulfilled(distinct)).toHaveLength(1);
      expect(
        distinct
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => (result.reason as { code?: string }).code),
      ).toEqual(Array(7).fill(ErrorCode.LISTING_FEE_INVOICE_OPEN));

      const third = await draftListing(harness, world);
      const repeated = await settle(
        Array.from(
          { length: 8 },
          () => () => issueInvoice(harness, owner, third, 'issue-key-one-period'),
        ),
      );
      expect(fulfilled(repeated)).toHaveLength(8);
      expect(new Set(fulfilled(repeated).map((result) => result.value.invoice.id)).size).toBe(1);
      for (const id of [other, third])
        expect(
          await count(`SELECT count(*)::int AS n FROM listing_fee_invoices WHERE listing_id = $1`, [
            id,
          ]),
        ).toBe(1);
    });
  });

  /*
   * Past the use-case. A listing has one open invoice at a time
   * (listing_fee_invoices_one_open), so two writers can only ever compete
   * for the same invoice: its row lock and listing_fee_invoices_settled_once
   * decide that contest, and listing_fee_periods_one_per_invoice backs it.
   * Two invoices for overlapping periods can meet only one after the other,
   * where listing_fee_periods_no_overlap refuses the second.
   */
  describe('in the database, past the use-case', () => {
    it('by listing_fee_invoices_settled_once: of four payments of one invoice written at a barrier, one lands', async () => {
      for (let round = 0; round < 5; round += 1) {
        if (round > 0) {
          listingId = await draftListing(harness, world);
          invoice = (await issueInvoice(harness, owner, listingId)).invoice;
        }
        const clients = await connections(4);
        try {
          const results = await atBarrier(clients, (client) => payRaw(client, invoice.id));
          expect(fulfilled(results)).toHaveLength(1);
          expect(constraintsOf(results)).toEqual(
            Array(3).fill('23514:listing_fee_invoices_settled_once'),
          );
          expect(await holdings(invoice.id)).toMatchObject({ status: 'paid', periods: 1 });
        } finally {
          await Promise.all(clients.map((client) => client.end()));
        }
      }
    });

    it('by listing_fee_periods_one_per_invoice: of four more grants of a paid invoice written at a barrier, none lands', async () => {
      await applyFeeEvent(harness, feeEvent(harness, invoice));
      const clients = await connections(4);
      try {
        const results = await atBarrier(clients, (client) => grantRaw(client, invoice.id));
        expect(fulfilled(results)).toHaveLength(0);
        expect(constraintsOf(results)).toEqual(
          Array(4).fill('23505:listing_fee_periods_one_per_invoice'),
        );
        expect(await holdings(invoice.id)).toMatchObject({ periods: 1 });
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
    });

    it('by listing_fee_periods_no_overlap: a later invoice for an overlapping period cannot be paid', async () => {
      await applyFeeEvent(harness, feeEvent(harness, invoice));
      const second = await overlappingInvoice(10);
      const [client] = await connections(1);
      try {
        await client!.query('BEGIN');
        const refused = await payRaw(client!, second).then(
          () => 'accepted',
          (error: DatabaseRefusal) => `${error.code}:${error.constraint}`,
        );
        await client!.query('ROLLBACK');
        expect(refused).toBe('23P01:listing_fee_periods_no_overlap');
      } finally {
        await client!.end();
      }
      expect(await overlappingPeriods()).toBe(0);
    });

    it('holds a second payment of an invoice until the first ends: refused at its commit, accepted after its rollback', async () => {
      for (const ending of ['COMMIT', 'ROLLBACK'] as const) {
        if (ending === 'ROLLBACK') {
          listingId = await draftListing(harness, world);
          invoice = (await issueInvoice(harness, owner, listingId)).invoice;
        }
        const [first, other] = await connections(2);
        try {
          await first!.query('BEGIN');
          await payRaw(first!, invoice.id);
          await other!.query('BEGIN');
          const pid = await backendOf(other!);
          const contested = payRaw(other!, invoice.id).then(
            () => 'accepted',
            (error: DatabaseRefusal) => `${error.code}:${error.constraint}`,
          );
          await waitUntilWaiting(harness, pid);
          await first!.query(ending);
          expect(await contested).toBe(
            ending === 'COMMIT' ? '23514:listing_fee_invoices_settled_once' : 'accepted',
          );
          await other!.query(ending === 'COMMIT' ? 'ROLLBACK' : 'COMMIT');
        } finally {
          await Promise.all([first!.end(), other!.end()]);
        }
        expect(await holdings(invoice.id)).toMatchObject({ status: 'paid', periods: 1 });
      }
    });

    it('refuses a period from an unpaid invoice, a paid invoice with no period, and any change to either', async () => {
      const refusal = (work: Promise<unknown>) =>
        work.then(
          () => 'accepted',
          (error: DatabaseRefusal) => `${error.code}:${error.constraint}`,
        );
      const [client] = await connections(1);
      try {
        await client!.query('BEGIN');
        expect(await refusal(grantRaw(client!, invoice.id))).toBe(
          '23514:listing_fee_periods_from_paid_invoice',
        );
        await client!.query('ROLLBACK');

        await client!.query('BEGIN');
        await client!.query(
          `UPDATE listing_fee_invoices SET status = 'paid', paid_at = now(), paid_by_event = 'raw:y' WHERE id = $1`,
          [invoice.id],
        );
        expect(await refusal(client!.query('COMMIT'))).toBe(
          '23514:listing_fee_invoices_paid_grants_period',
        );
      } finally {
        await client!.end();
      }

      await applyFeeEvent(harness, feeEvent(harness, invoice));
      expect(
        await refusal(
          query(`UPDATE listing_fee_periods SET period = daterange('2030-01-01','2030-02-01')`),
        ),
      ).toBe('23514:listing_fee_periods_immutable');
      expect(await refusal(query(`DELETE FROM listing_fee_periods`))).toBe(
        '23514:listing_fee_periods_immutable',
      );
      expect(await refusal(query(`DELETE FROM listing_fee_payment_events`))).toBe(
        '23514:listing_fee_payment_events_immutable',
      );
      expect(
        await refusal(
          query(
            `UPDATE listing_fee_invoices SET status = 'void', voided_at = now() WHERE id = $1`,
            [invoice.id],
          ),
        ),
      ).toBe('23514:listing_fee_invoices_settled_once');
    });
  });
});
