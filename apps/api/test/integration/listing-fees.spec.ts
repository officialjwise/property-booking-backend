import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  FeeTaxTreatment,
  ListingFeeInvoiceStatus,
  ListingFeeStanding,
  ListingIntent,
  OrganizationRole,
  PlatformRole,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import {
  GetListingFeeReceiptUseCase,
  ListListingFeeInvoicesUseCase,
} from '../../src/modules/fees/application/fee-invoice.use-cases';
import { ListListingFeesUseCase } from '../../src/modules/fees/application/fee-schedule.use-cases';
import { presentReceipt } from '../../src/modules/fees/api/presenters';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import {
  draftListing,
  feeAdministrator,
  feePostingsOf,
  issueInvoice,
  payInSandbox,
  scheduleFee,
  storedInvoice,
  backendOf,
  waitUntilWaiting,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson, type Person } from '../support/organization-flows';

interface DatabaseRefusal {
  readonly code?: string;
  readonly constraint?: string;
}

/** Noon in Accra, which keeps UTC: the property's date is the UTC date. */
const FEE_START = '2027-03-14T09:00:00.000Z';
const DAY_MS = 86_400_000;

/**
 * The fee schedule and listing-fee invoices (ADR-0010; FEE-001 to FEE-005,
 * FEE-014, FEE-016), and INV-B11: a fee comes from the schedule in force at
 * invoicing, never from the client, and a change of fee, up or down, never
 * reaches an invoice already issued.
 *
 * INV-B11 is held to INV-A's standard: through the use-cases, by raw writes
 * past them, by fee changes and invoices racing at one instant, and by a
 * forced interleaving seen waiting in `pg_stat_activity`.
 */
describe('listing fees: the schedule, invoices and INV-B11 (FEE-001 to FEE-005, FEE-014, FEE-016)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let admin: Person;
  let listingId: string;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const later = (ms: number) => new Date(harness.clock.nowMs() + ms);
  /**
   * The person as they are now, kept: a test that moves the clock by days
   * outlives an access token, and a request carries the subject it was
   * authenticated as.
   */
  const asOfNow = async (who: Person): Promise<Person> => {
    const subject = await who.subject();
    return { ...who, subject: () => Promise.resolve(subject) };
  };
  const codeOf = async (work: Promise<unknown>): Promise<string | undefined> =>
    work.then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );

  /* ----------------------------------------------- raw connections at a barrier */

  const connections = async (count: number): Promise<Client[]> => {
    const clients = Array.from(
      { length: count },
      () => new Client({ connectionString: process.env.DATABASE_URL }),
    );
    await Promise.all(clients.map((client) => client.connect()));
    return clients;
  };
  const refusalOf = async (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'accepted',
      (error: DatabaseRefusal) => `${error.code}:${error.constraint}`,
    );

  /** Inserts an invoice by raw SQL, copying a real one but for the fields given. */
  const insertInvoiceLike = (
    client: { query: (sql: string, parameters: unknown[]) => Promise<unknown> },
    templateId: string,
    changes: {
      listingId?: string;
      feeId?: string;
      feeMinor?: string;
      taxMinor?: string;
      issuedAt?: Date;
      periodStart?: string;
    },
  ) =>
    client.query(
      `INSERT INTO listing_fee_invoices
         (id, organization_id, listing_id, intent, listing_fee_id, currency, fee_amount_minor,
          tax_treatment, tax_amount_minor, total_amount_minor, period_start, period_end, time_zone,
          status, provider, provider_reference, issue_key, issued_by, issued_at)
       SELECT $2::uuid, organization_id, coalesce($8::uuid, listing_id), intent, coalesce($3::uuid, listing_fee_id), currency,
              coalesce($4::bigint, fee_amount_minor), tax_treatment,
              coalesce($7::bigint, tax_amount_minor),
              coalesce($4::bigint, fee_amount_minor) + coalesce($7::bigint, tax_amount_minor),
              coalesce($6::date, period_start + 400), coalesce($6::date, period_start + 400) + 30,
              time_zone, 'issued', provider, 'raw_' || $2::text, 'raw-' || $2::text, issued_by,
              coalesce($5::timestamptz, issued_at)
         FROM listing_fee_invoices WHERE id = $1`,
      [
        templateId,
        randomUUID(),
        changes.feeId ?? null,
        changes.feeMinor ?? null,
        changes.issuedAt ?? null,
        changes.periodStart ?? null,
        changes.taxMinor ?? null,
        changes.listingId ?? null,
      ],
    );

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
    admin = await feeAdministrator(harness);
    listingId = await draftListing(harness, world);
  });

  /* ================================================================ schedule */

  describe('the schedule (FEE-001 to FEE-003)', () => {
    it('is set by a platform administrator from an instant, audited, and read by anyone', async () => {
      const first = await scheduleFee(harness, admin, 150_00);
      harness.clock.advanceSeconds(60);
      const second = await scheduleFee(harness, admin, 175_00, {
        effectiveFrom: later(10 * DAY_MS),
        reason: 'Annual review',
      });

      expect(first.fee).toMatchObject({
        intent: ListingIntent.LongTermRent,
        currency: 'GHS',
        amountMinor: '15000',
        taxTreatment: FeeTaxTreatment.None,
      });
      const audits = await query<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_events WHERE action = $1 ORDER BY occurred_at, id`,
        [AuditAction.ListingFeeScheduled],
      );
      expect(audits.map((audit) => audit.metadata)).toMatchObject([
        { amountMinor: 150_00, replacesFeeId: null, taxTreatment: 'none' },
        { amountMinor: 175_00, replacesFeeId: first.fee.id, replacesAmountMinor: 150_00 },
      ]);

      // Public: no subject at all.
      const page = await use(ListListingFeesUseCase).execute({});
      expect(page.items.map((item) => [item.fee.id, item.fee.amountMinor])).toEqual([
        [second.fee.id, '17500'],
        [first.fee.id, '15000'],
      ]);

      harness.clock.advanceSeconds(10 * 86_400);
      const now = await use(ListListingFeesUseCase).execute({});
      expect(now.items.map((item) => item.fee.id)).toEqual([second.fee.id]);
      const history = await use(ListListingFeesUseCase).execute({ history: true });
      expect(history.items.map((item) => item.fee.id)).toEqual([second.fee.id, first.fee.id]);
      const { standingOf } = await import('../../src/modules/fees/domain/fee-rules');
      expect(history.items.map((item) => standingOf(item.fee, item.peers, item.at))).toEqual([
        ListingFeeStanding.InForce,
        ListingFeeStanding.Superseded,
      ]);
    });

    it('is set by nobody but a platform administrator, freshly re-authenticated', async () => {
      const finance = await staffPerson(harness, 'finance@platform.test', [
        PlatformRole.FinanceOperator,
      ]);
      expect(await codeOf(scheduleFee(harness, finance, 1))).toBe(ErrorCode.FORBIDDEN);
      expect(await codeOf(scheduleFee(harness, world.owner, 1))).toBe(ErrorCode.FORBIDDEN);

      harness.clock.advanceSeconds(301);
      expect(await codeOf(scheduleFee(harness, admin, 1))).toBe(ErrorCode.STEP_UP_REQUIRED);
      expect(await query<unknown[]>('SELECT 1 FROM listing_fees')).toHaveLength(0);
    });

    it('is scheduled in the platform’s billing currency and no other (FEE-018)', async () => {
      for (const currency of ['USD', 'EUR', 'NGN']) {
        expect(await codeOf(scheduleFee(harness, admin, 150_00, { currency }))).toBe(
          ErrorCode.VALIDATION_FAILED,
        );
      }
      expect(await query<unknown[]>('SELECT 1 FROM listing_fees')).toHaveLength(0);
      await scheduleFee(harness, admin, 150_00, { currency: 'GHS' });
      expect(await query<unknown[]>('SELECT 1 FROM listing_fees')).toHaveLength(1);
    });

    it('never rewrites a fee: no backdating, no second fee at one instant, no change to a row', async () => {
      const fee = await scheduleFee(harness, admin, 150_00);

      expect(await codeOf(scheduleFee(harness, admin, 1, { effectiveFrom: later(-1) }))).toBe(
        ErrorCode.VALIDATION_FAILED,
      );
      expect(await codeOf(scheduleFee(harness, admin, 99_00))).toBe(ErrorCode.CONFLICT);
      expect(await codeOf(scheduleFee(harness, admin, 1, { currency: 'XQQ' }))).toBe(
        ErrorCode.VALIDATION_FAILED,
      );

      // And past the use-case, in the database.
      expect(
        await refusalOf(
          query(`UPDATE listing_fees SET amount_minor = 1 WHERE id = $1`, [fee.fee.id]),
        ),
      ).toBe('23514:listing_fees_immutable');
      expect(await refusalOf(query(`DELETE FROM listing_fees WHERE id = $1`, [fee.fee.id]))).toBe(
        '23514:listing_fees_immutable',
      );
      expect(
        await refusalOf(
          query(
            `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                       effective_from, reason, created_by, created_at)
             VALUES ($1, 'sale', 'GHS', 100, 'none', now() - interval '1 day', 'Backdated', $2, now())`,
            [randomUUID(), admin.userId],
          ),
        ),
      ).toBe('23514:listing_fees_not_backdated');
      expect(
        await refusalOf(
          query(
            `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                       effective_from, reason, created_by, created_at)
             VALUES ($1, 'sale', 'GHS', 100, 'vat_standard', now(), 'Taxed', $2, now())`,
            [randomUUID(), admin.userId],
          ),
        ),
      ).toBe('23514:listing_fees_tax_treatment_valid');
    });
  });

  /* ================================================================ invoices */

  describe('an invoice (FEE-004, FEE-005, FEE-014)', () => {
    // Changed in slice 6 (FEE-018): this case also scheduled a USD fee for the
    // same intent, which did not apply. A fee in any currency but the billing
    // one is now refused when scheduled; that refusal has its own case.
    it('carries the fee in force for its intent, in the billing currency, for the next month in the property’s calendar', async () => {
      const fee = await scheduleFee(harness, admin, 150_00);
      // A fee for another intent does not apply.
      await scheduleFee(harness, admin, 900_00, { intent: ListingIntent.Sale });

      const { invoice, replayed } = await issueInvoice(harness, world.owner, listingId);

      expect(replayed).toBe(false);
      expect(invoice).toMatchObject({
        listingId,
        organizationId: world.ownerOrganization,
        intent: ListingIntent.LongTermRent,
        listingFeeId: fee.fee.id,
        currency: 'GHS',
        feeAmountMinor: '15000',
        taxTreatment: FeeTaxTreatment.None,
        taxAmountMinor: '0',
        totalAmountMinor: '15000',
        periodStart: '2027-03-14',
        periodEnd: '2027-04-14',
        timeZone: 'Africa/Accra',
        status: ListingFeeInvoiceStatus.Issued,
        provider: 'sandbox',
      });
      // FEE-014: the tax is a stored zero, never an absent figure.
      expect(await storedInvoice(harness, invoice.id)).toMatchObject({
        fee_amount_minor: 15000,
        tax_amount_minor: 0,
        total_amount_minor: 15000,
        tax_treatment: 'none',
      });
    });

    it('is issued once per key, and once per period: a second request is told to pay the first', async () => {
      await scheduleFee(harness, admin, 150_00);
      const first = await issueInvoice(harness, world.owner, listingId, 'issue-key-0001');

      const again = await issueInvoice(harness, world.owner, listingId, 'issue-key-0001');
      expect(again).toMatchObject({ replayed: true, invoice: { id: first.invoice.id } });
      expect(await codeOf(issueInvoice(harness, world.owner, listingId, 'issue-key-0002'))).toBe(
        ErrorCode.LISTING_FEE_INVOICE_OPEN,
      );
      expect(await query<unknown[]>('SELECT 1 FROM listing_fee_invoices')).toHaveLength(1);
    });

    it('is refused when no fee is in force for the intent and currency', async () => {
      await scheduleFee(harness, admin, 150_00, { effectiveFrom: later(DAY_MS) });
      expect(await codeOf(issueInvoice(harness, world.owner, listingId))).toBe(
        ErrorCode.LISTING_FEE_NOT_SCHEDULED,
      );
    });

    it('is issued and paid by the listing organization’s billing members, read by its members, and hidden from others', async () => {
      await scheduleFee(harness, admin, 150_00);
      const reader = await person(harness, 'reader@owner.test');
      await addMember(
        harness,
        world.owner,
        world.ownerOrganization,
        reader,
        OrganizationRole.ReadOnly,
      );
      const stranger = await person(harness, 'stranger@elsewhere.test');

      expect(await codeOf(issueInvoice(harness, reader, listingId))).toBe(ErrorCode.FORBIDDEN);
      expect(await codeOf(issueInvoice(harness, stranger, listingId))).toBe(ErrorCode.NOT_FOUND);
      // The agency holds a mandate over the property, but this is the owner's listing.
      expect(await codeOf(issueInvoice(harness, world.agent, listingId))).toBe(ErrorCode.NOT_FOUND);

      const { invoice } = await issueInvoice(harness, world.owner, listingId);
      expect(await codeOf(payInSandbox(harness, reader, invoice.id))).toBe(ErrorCode.FORBIDDEN);
      expect(await codeOf(payInSandbox(harness, stranger, invoice.id))).toBe(ErrorCode.NOT_FOUND);
      const page = await use(ListListingFeeInvoicesUseCase).execute(
        await reader.subject(),
        listingId,
        {},
      );
      expect(page.items.map((item) => item.id)).toEqual([invoice.id]);
      expect(
        await codeOf(
          use(ListListingFeeInvoicesUseCase).execute(await stranger.subject(), listingId, {}),
        ),
      ).toBe(ErrorCode.NOT_FOUND);
    });

    it('is voided and replaced, at the fee then in force, once its period has begun unpaid', async () => {
      await scheduleFee(harness, admin, 150_00);
      const owner = await asOfNow(world.owner);
      const stale = await issueInvoice(harness, owner, listingId);
      harness.clock.advanceSeconds(86_400);
      const fresh = await feeAdministrator(harness);
      await scheduleFee(harness, fresh, 160_00);
      harness.clock.advanceSeconds(1);

      const { invoice } = await issueInvoice(harness, owner, listingId);

      expect(invoice).toMatchObject({
        periodStart: '2027-03-15',
        periodEnd: '2027-04-15',
        feeAmountMinor: '16000',
      });
      expect(await storedInvoice(harness, stale.invoice.id)).toMatchObject({
        status: 'void',
        fee_amount_minor: 15000,
        period_start: '2027-03-14',
      });
    });

    it('has a receipt that is the invoice’s fee and nothing else: no tax line, and the total the ledger recorded', async () => {
      await scheduleFee(harness, admin, 150_00);
      const { invoice } = await issueInvoice(harness, world.owner, listingId);
      expect(
        await codeOf(
          use(GetListingFeeReceiptUseCase).execute(await world.owner.subject(), invoice.id),
        ),
      ).toBe(ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID);

      await payInSandbox(harness, world.owner, invoice.id);
      const receipt = presentReceipt(
        await use(GetListingFeeReceiptUseCase).execute(await world.owner.subject(), invoice.id),
      );

      expect(receipt.lines).toEqual([
        {
          description: 'Listing fee, long-term rent, 2027-03-14 to 2027-04-13',
          amount: { amountMinor: 150_00, currency: asCurrencyCode('GHS') },
        },
      ]);
      expect(receipt.lines.some((line) => /tax/i.test(line.description))).toBe(false);
      expect(receipt.total).toEqual({ amountMinor: 150_00, currency: 'GHS' });
      const [posting] = await feePostingsOf(harness, invoice.id);
      expect(receipt.ledgerPostingId).toBe(posting!.id);
      expect(posting).toMatchObject({ revenue: '15000', clearing: '15000' });
    });
  });

  /* ================================================================= INV-B11 */

  describe('INV-B11: a fee change, up or down, never reaches an invoice already issued (FEE-016)', () => {
    it('an increase leaves an issued invoice untouched, which is then paid at its own fee; the next invoice carries the increase', async () => {
      await scheduleFee(harness, admin, 100_00);
      const issued = await issueInvoice(harness, world.owner, listingId);
      const before = await storedInvoice(harness, issued.invoice.id);

      // At the invoice's own instant the change is refused; a second later it takes effect.
      expect(await codeOf(scheduleFee(harness, admin, 150_00))).toBe(
        ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY,
      );
      harness.clock.advanceSeconds(1);
      const increase = await scheduleFee(harness, admin, 150_00);

      expect(await storedInvoice(harness, issued.invoice.id)).toEqual(before);
      const paid = await payInSandbox(harness, world.owner, issued.invoice.id);
      expect(paid).toMatchObject({
        status: 'paid',
        feeAmountMinor: '10000',
        totalAmountMinor: '10000',
      });
      expect(await feePostingsOf(harness, issued.invoice.id)).toMatchObject([
        { revenue: '10000', clearing: '10000' },
      ]);

      const next = await issueInvoice(harness, world.owner, listingId);
      expect(next.invoice).toMatchObject({
        listingFeeId: increase.fee.id,
        feeAmountMinor: '15000',
        totalAmountMinor: '15000',
        periodStart: '2027-04-14',
        periodEnd: '2027-05-14',
      });
      const { ['status']: _s, ['paid_at']: _p, ['paid_by_event']: _e, ...fixed } = before;
      expect(await storedInvoice(harness, issued.invoice.id)).toMatchObject(fixed);
    });

    it('a decrease leaves an issued invoice untouched, which is still owed in full; the next invoice carries the decrease', async () => {
      await scheduleFee(harness, admin, 150_00);
      const issued = await issueInvoice(harness, world.owner, listingId);
      const before = await storedInvoice(harness, issued.invoice.id);
      harness.clock.advanceSeconds(1);
      const decrease = await scheduleFee(harness, admin, 80_00);

      expect(await storedInvoice(harness, issued.invoice.id)).toEqual(before);
      // Paying the new, lower fee against it pays nothing: it goes to reconciliation.
      const { applyFeeEvent, feeEvent } = await import('../support/fee-flows');
      const short = await applyFeeEvent(
        harness,
        feeEvent(harness, issued.invoice, { amountMinor: 80_00 }),
      );
      expect(short.outcome).toBe('reconciliation');
      expect(await storedInvoice(harness, issued.invoice.id)).toEqual(before);
      // Paid in full, at the fee it was issued with.
      expect(await payInSandbox(harness, world.owner, issued.invoice.id)).toMatchObject({
        status: 'paid',
        totalAmountMinor: '15000',
      });

      const next = await issueInvoice(harness, world.owner, listingId);
      expect(next.invoice).toMatchObject({
        listingFeeId: decrease.fee.id,
        feeAmountMinor: '8000',
        periodStart: '2027-04-14',
      });
    });

    it('a change scheduled ahead applies to invoices issued from its instant, and to none before', async () => {
      await scheduleFee(harness, admin, 100_00);
      const ahead = await scheduleFee(harness, admin, 200_00, { effectiveFrom: later(5 * DAY_MS) });
      const issued = await issueInvoice(harness, world.owner, listingId);
      expect(issued.invoice.feeAmountMinor).toBe('10000');
      const other = await draftListing(harness, world);
      const owner = await asOfNow(world.owner);

      harness.clock.advanceSeconds(5 * 86_400);
      const after = await issueInvoice(harness, owner, other);

      expect(after.invoice).toMatchObject({ listingFeeId: ahead.fee.id, feeAmountMinor: '20000' });
      expect((await storedInvoice(harness, issued.invoice.id)).fee_amount_minor).toBe(10000);
    });

    it('when changes and invoices race at one instant, every invoice carries the fee in force at its own instant', async () => {
      await scheduleFee(harness, admin, 100_00);
      let changesTaken = 0;
      for (let round = 0; round < 5; round += 1) {
        const listings = await Promise.all(
          Array.from({ length: 6 }, () => draftListing(harness, world)),
        );
        harness.clock.advanceSeconds(1);
        const results = await Promise.allSettled<unknown>([
          ...listings.map((id) => issueInvoice(harness, world.owner, id)),
          scheduleFee(harness, admin, 100_00 + (round + 1) * 10_00),
        ]);
        // Every invoice is issued. The change either takes effect or, having
        // lost to an invoice at its own instant, is refused: never applied under it.
        expect(results.slice(0, 6).every((result) => result.status === 'fulfilled')).toBe(true);
        const change = results[6]!;
        if (change.status === 'fulfilled') changesTaken += 1;
        else {
          expect((change.reason as { code?: string }).code).toBe(
            ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY,
          );
        }
      }
      // Recorded, so a run that never raced says so.
      // Recorded in the phase evidence: which way each race went.
      console.warn(`fee changes that took effect while racing invoices: ${changesTaken} of 5`);

      const misfiled = await query<Array<{ id: string }>>(
        `SELECT i.id FROM listing_fee_invoices i
          WHERE i.listing_fee_id IS DISTINCT FROM (
                  SELECT f.id FROM listing_fees f
                   WHERE f.intent = i.intent AND f.currency = i.currency
                     AND f.effective_from <= i.issued_at
                   ORDER BY f.effective_from DESC LIMIT 1)
             OR i.fee_amount_minor <> (SELECT amount_minor FROM listing_fees f WHERE f.id = i.listing_fee_id)`,
      );
      expect(misfiled).toEqual([]);
      expect(
        (
          await query<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM listing_fee_invoices`)
        )[0]!.n,
      ).toBe(30);
    });

    describe('in the database, past every use-case', () => {
      it('refuses an invoice whose fee is not its cited entry’s, or whose entry was not in force at its instant', async () => {
        const old = await scheduleFee(harness, admin, 100_00);
        harness.clock.advanceSeconds(1);
        await scheduleFee(harness, admin, 150_00);
        harness.clock.advanceSeconds(1);
        const { invoice } = await issueInvoice(harness, world.owner, listingId);
        // Raw invoices go on a listing of their own, which has none open.
        const raw = { listingId: await draftListing(harness, world) };

        // A fee the schedule never had.
        expect(
          await refusalOf(
            insertInvoiceLike(harness.dataSource, invoice.id, { ...raw, feeMinor: '1' }),
          ),
        ).toBe('23503:listing_fee_invoices_fee_from_schedule');
        // The old fee, exactly, cited at an instant it was no longer in force.
        expect(
          await refusalOf(
            insertInvoiceLike(harness.dataSource, invoice.id, {
              ...raw,
              feeId: old.fee.id,
              feeMinor: '10000',
            }),
          ),
        ).toBe('23514:listing_fee_invoices_fee_in_force');
        // FEE-014: under `none` the tax is zero, and the total is always the fee plus the tax.
        expect(
          await refusalOf(
            insertInvoiceLike(harness.dataSource, invoice.id, { ...raw, taxMinor: '5' }),
          ),
        ).toBe('23514:listing_fee_invoices_tax_follows_treatment');
        // And it was in force a second before the change: then it is accepted.
        expect(
          await refusalOf(
            insertInvoiceLike(harness.dataSource, invoice.id, {
              ...raw,
              feeId: old.fee.id,
              feeMinor: '10000',
              issuedAt: new Date(old.fee.effectiveFrom.getTime() + 500),
            }),
          ),
        ).toBe('accepted');
      });

      it('refuses any change to an issued invoice’s figures, and its deletion', async () => {
        await scheduleFee(harness, admin, 100_00);
        const { invoice } = await issueInvoice(harness, world.owner, listingId);
        for (const change of [
          'fee_amount_minor = 1, total_amount_minor = 1',
          'tax_amount_minor = 5, total_amount_minor = fee_amount_minor + 5',
          'period_start = period_start + 1',
          `issued_at = issued_at + interval '1 day'`,
          'listing_fee_id = gen_random_uuid()',
          `provider_reference = 'elsewhere'`,
        ]) {
          expect(
            await refusalOf(
              query(`UPDATE listing_fee_invoices SET ${change} WHERE id = $1`, [invoice.id]),
            ),
          ).toBe('23514:listing_fee_invoices_figures_fixed');
        }
        expect(
          await refusalOf(query(`DELETE FROM listing_fee_invoices WHERE id = $1`, [invoice.id])),
        ).toBe('23514:listing_fee_invoices_figures_fixed');
        expect(await storedInvoice(harness, invoice.id)).toMatchObject({
          fee_amount_minor: 10000,
          tax_amount_minor: 0,
          total_amount_minor: 10000,
        });
      });

      it('refuses a fee change that would take effect at or before an invoice already issued', async () => {
        await scheduleFee(harness, admin, 100_00);
        const { invoice } = await issueInvoice(harness, world.owner, listingId);
        const insertFee = (effectiveFrom: Date) =>
          query(
            `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                       effective_from, reason, created_by, created_at)
             VALUES ($1, 'long_term_rent', 'GHS', 1, 'none', $2, 'Raw', $3, $2)`,
            [randomUUID(), effectiveFrom, admin.userId],
          );
        expect(await refusalOf(insertFee(invoice.issuedAt))).toBe(
          '23514:listing_fees_never_reach_issued_invoice',
        );
        expect(await refusalOf(insertFee(new Date(invoice.issuedAt.getTime() + 1)))).toBe(
          'accepted',
        );
      });

      it('orders a fee change behind an invoice being issued at its instant: refused at the invoice’s commit, accepted after its rollback', async () => {
        await scheduleFee(harness, admin, 100_00);
        const { invoice } = await issueInvoice(harness, world.owner, listingId);

        for (const ending of ['COMMIT', 'ROLLBACK'] as const) {
          const [first, second] = await connections(2);
          const at = new Date(
            invoice.issuedAt.getTime() + (ending === 'COMMIT' ? 60_000 : 120_000),
          );
          try {
            await first!.query('BEGIN');
            await insertInvoiceLike(first!, invoice.id, {
              listingId: await draftListing(harness, world),
              issuedAt: at,
            });
            await second!.query('BEGIN');
            const pid = await backendOf(second!);
            const change = second!.query(
              `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                         effective_from, reason, created_by, created_at)
               VALUES ($1, 'long_term_rent', 'GHS', 1, 'none', $2, 'Raw', $3, $2)`,
              [randomUUID(), at, admin.userId],
            );
            const settled = refusalOf(change);
            await waitUntilWaiting(harness, pid);
            await first!.query(ending);
            expect(await settled).toBe(
              ending === 'COMMIT' ? '23514:listing_fees_never_reach_issued_invoice' : 'accepted',
            );
            await second!.query('ROLLBACK');
          } finally {
            await Promise.all([first!.end(), second!.end()]);
          }
        }
      });
    });
  });

  /* ================================================================= INV-B13 */

  /**
   * INV-B13 (CR-001), FEE-009's statement raised to an invariant: a fee
   * receipt is reproducible from the invoice's stored snapshot and the
   * ledger alone. The receipt test above reads one receipt once, at payment,
   * which cannot tell "built from those two" from "built from whatever is
   * true now". This one lets everything else move, then changes each of the
   * two sources past its guards, and the receipt follows them and nothing else.
   */
  describe('INV-B13: a fee receipt is reproducible from the invoice and the ledger alone (FEE-009)', () => {
    it('is the same receipt after the fee, the invoices and the months move on, none while the ledger disagrees, and follows the invoice’s stored dates', async () => {
      const owner = await asOfNow(world.owner);
      const read = async (invoiceId: string) =>
        presentReceipt(
          await use(GetListingFeeReceiptUseCase).execute(await owner.subject(), invoiceId),
        );
      await scheduleFee(harness, admin, 150_00);
      const first = (await issueInvoice(harness, owner, listingId)).invoice;
      await payInSandbox(harness, owner, first.id);
      const original = await read(first.id);
      expect(original.total).toEqual({ amountMinor: 150_00, currency: 'GHS' });

      // Everything a receipt must not be built from moves: the fee in force, the
      // listing's next invoice, paid at the new fee, and three months.
      harness.clock.advanceSeconds(1);
      await scheduleFee(harness, admin, 175_00);
      const second = (await issueInvoice(harness, owner, listingId)).invoice;
      await payInSandbox(harness, owner, second.id);
      harness.clock.advanceSeconds(90 * 24 * 60 * 60);

      expect(await read(first.id)).toEqual(original);
      expect((await read(second.id)).total).toEqual({ amountMinor: 175_00, currency: 'GHS' });

      // The ledger, rewritten past its append-only guards and still balanced, no
      // longer bears the invoice out: there is no receipt, not one from the invoice
      // alone. Put back, the same two sources give the same receipt again.
      const [posting] = await feePostingsOf(harness, first.id);
      const rewriteLedger = (amountMinor: number) =>
        harness.dataSource.transaction(async (manager) => {
          await manager.query(`ALTER TABLE ledger_lines DISABLE TRIGGER USER`);
          await manager.query(
            `UPDATE ledger_lines SET amount_minor = sign(amount_minor) * $2 WHERE posting_id = $1`,
            [posting!.id, amountMinor],
          );
          await manager.query(`ALTER TABLE ledger_lines ENABLE TRIGGER USER`);
        });
      await rewriteLedger(140_00);
      await expect(read(first.id)).rejects.toThrow(/does not bear out/);
      await rewriteLedger(150_00);
      expect(await read(first.id)).toEqual(original);

      // The invoice's stored dates, rewritten past their guards: the receipt follows
      // the invoice, to dates no granted period has. Its fee cannot be moved the same
      // way, and need not be: a composite foreign key binds it to the schedule entry
      // the invoice cites, which never changes, so the two are one stored figure.
      const weekEarlier = (date: string) =>
        new Date(Date.parse(`${date}T00:00:00Z`) - 7 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
      const lastDay = (end: string) =>
        new Date(Date.parse(`${end}T00:00:00Z`) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      await harness.dataSource.transaction(async (manager) => {
        await manager.query(`ALTER TABLE listing_fee_invoices DISABLE TRIGGER USER`);
        await manager.query(
          `UPDATE listing_fee_invoices
              SET period_start = period_start - 7, period_end = period_end - 7
            WHERE id = $1`,
          [first.id],
        );
        await manager.query(`ALTER TABLE listing_fee_invoices ENABLE TRIGGER USER`);
      });
      const { start, end } = original.period;
      expect(await read(first.id)).toEqual({
        ...original,
        period: { ...original.period, start: weekEarlier(start), end: weekEarlier(end) },
        lines: [
          {
            ...original.lines[0]!,
            description: original.lines[0]!.description.replace(start, weekEarlier(start)).replace(
              lastDay(end),
              lastDay(weekEarlier(end)),
            ),
          },
        ],
      });
      const [granted] = await harness.dataSource.query<Array<{ start: string; end: string }>>(
        `SELECT lower(period)::text AS start, upper(period)::text AS end
           FROM listing_fee_periods WHERE invoice_id = $1`,
        [first.id],
      );
      expect(granted).toEqual({ start, end });
      // The other receipt never moved.
      expect((await read(second.id)).total).toEqual({ amountMinor: 175_00, currency: 'GHS' });
    });
  });
});
