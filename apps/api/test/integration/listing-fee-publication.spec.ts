import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  ListingIntent,
  ListingStatus,
  ListingWithdrawalCause,
  ModeratedContentType,
  PriceBasis,
  PublishCondition,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import { Client } from 'pg';
import {
  ListingFeeBillingJob,
  ListingFeeLapseJob,
} from '../../src/modules/fees/application/fee-publication';
import { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { ListingEligibilitySweep } from '../../src/modules/listings/application/listing-jobs';
import { ListingDirectory } from '../../src/modules/listings/public';
import { RevokeMandateUseCase } from '../../src/modules/mandates/application/mandate.use-cases';
import { truncateAll } from '../database-harness';
import { grantedMandate } from '../support/authority-flows';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  takenDown,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import {
  applyFeeEvent,
  feeAdministrator,
  feeEvent,
  feePostingsOf,
  issueInvoice,
  periodsOf,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { person, type Person } from '../support/organization-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly unmetConditions?: readonly string[];
}

/** 09:00 in Accra, which keeps UTC: the property's calendar day is the instant's. */
const FEE_START = '2027-03-14T09:00:00.000Z';
const DAY_S = 86_400;

/**
 * Phase 7 slice 5: the publish gate and lapse (FEE-010, FEE-011, FEE-012,
 * FEE-015) and INV-D8, a listing is visible only while it is in standing for
 * its listing fee. ADR-0010, settled 2026-12-13, defines standing:
 *
 * - nothing owed, because no fee is in force for its intent (FEE-018: the
 *   currency it is priced in plays no part);
 * - a paid period covering the present, in its property's calendar;
 * - or, for a listing already published when the first fee took effect,
 *   that fee's first period: its response window, while it is invoiced.
 *
 * Held to the standard of INV-A and INV-B12: real transactions competing at
 * the same moment, forced interleavings seen waiting in `pg_stat_activity`,
 * and raw writes the database refuses on its own.
 */
describe('the listing fee in the publish gate, and lapse (FEE-010 to FEE-012, FEE-015, INV-D8)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const onlyRow = async <T>(sql: string, parameters: unknown[] = []): Promise<T> => {
    const [row] = await query<T[]>(sql, parameters);
    if (row === undefined) throw new Error(`no row for: ${sql}`);
    return row;
  };
  const settle = <T>(work: Array<() => Promise<T>>) => Promise.allSettled(work.map((run) => run()));

  const standing = async (listingId: string, at = harness.clock.now()): Promise<string> =>
    (
      await query<Array<{ standing: string }>>(
        `SELECT pmtp_listing_fee_standing($1, $2) AS standing`,
        [listingId, at],
      )
    )[0]!.standing;
  const listingRow = async (listingId: string) =>
    (
      await query<
        Array<{ status: string; withdrawal_cause: string | null; published_at: Date | null }>
      >(`SELECT status, withdrawal_cause, published_at FROM listings WHERE id = $1`, [listingId])
    )[0]!;
  const isPublic = (listingId: string) =>
    use(ListingDirectory).isPublic(harness.dataSource.manager, listingId);
  const publicAmong = (listingIds: string[]) =>
    use(ListingDirectory).publicAmong(harness.dataSource.manager, listingIds);

  /** Publishes, or issues, as `who` signed in now: the clock moves past tokens' lives. */
  const publishNow = async (who: Person, listingId: string) =>
    publish(harness, await signedInAgain(harness, who), listingId);
  const invoiceNow = async (who: Person, listingId: string) =>
    issueInvoice(harness, await signedInAgain(harness, who), listingId);

  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return error as Refusal;
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const publishRefusal = (who: Person, listingId: string) =>
    refusalOf(() => publishNow(who, listingId));

  /** Issues the listing's next invoice and applies its verified capture. */
  const payNext = async (who: Person, listingId: string): Promise<ListingFeeInvoiceEntity> => {
    const { invoice } = await invoiceNow(who, listingId);
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    return invoice;
  };
  const lapse = () => use(ListingFeeLapseJob).run();
  const bill = () => use(ListingFeeBillingJob).run();
  const firstFee = async (amountMinor = 150_00, currency = 'GHS', effectiveFrom?: Date) =>
    scheduleFee(harness, await feeAdministrator(harness), amountMinor, {
      currency,
      ...(effectiveFrom ? { effectiveFrom } : {}),
    });

  /** Moves the clock to `HH:MM:SS` UTC on `date` (Accra keeps UTC). */
  const at = (date: string, time = '00:00:00') =>
    harness.clock.set(new Date(`${date}T${time}.000Z`).toISOString());

  /* ------------------------------------------------------------ raw connections */

  const connection = async (): Promise<Client> => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    return client;
  };
  const waitUntilSomeoneWaits = async (): Promise<void> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const [row] = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`,
      );
      if (row!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('no backend ever waited on the held lock');
  };
  /** Publishes by raw SQL under the gate's setting, as the gate's own write does. */
  const publishRaw = async (client: Client, listingId: string, when: Date) => {
    const publicationId = randomUUID();
    await client.query(
      `INSERT INTO listing_publications (id, listing_id, organization_id, content_version,
                                         authority_basis, mandate_id, agent_user_id,
                                         published_by, published_at, expires_at)
       SELECT $2, id, organization_id, content_version, 'ownership', NULL, created_by, created_by,
              $3, $3::timestamptz + interval '90 days'
         FROM listings WHERE id = $1`,
      [listingId, publicationId, when],
    );
    await client.query(`SELECT set_config('pmtp.publish_gate', $1, true)`, [listingId]);
    await client.query(
      `UPDATE listings
          SET status = 'published', published_at = $2, publication_id = $3,
              expires_at = $2::timestamptz + interval '90 days',
              agent_user_id = coalesce(agent_user_id, created_by), withdrawal_cause = NULL,
              withdrawal_reason = NULL, updated_at = $2
        WHERE id = $1`,
      [listingId, when, publicationId],
    );
  };
  /** Withdraws by raw SQL with the cause the lapse job writes. */
  const lapseRaw = (listingId: string): Promise<unknown> =>
    query(
      `UPDATE listings
          SET status = 'withdrawn', withdrawn_at = $2, withdrawal_cause = 'fee_lapsed',
              withdrawal_reason = 'raw lapse', updated_at = $2
        WHERE id = $1`,
      [listingId, harness.clock.now()],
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
    moderator = await moderatorOf(harness);
  });

  /* ======================================================== the gate's condition */

  describe('publication (FEE-010, INV-D1)', () => {
    it('publishes with no fee scheduled, because nothing is owed', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');

      await publishNow(world.owner, listing);

      expect(await standing(listing)).toBe('not_owed');
      expect(await isPublic(listing)).toBe(true);
      expect(await refusalOf(() => invoiceNow(world.owner, listing))).toMatchObject({
        code: ErrorCode.LISTING_FEE_NOT_SCHEDULED,
      });
    });

    it('refuses publication without a paid period once a fee is in force, listing fee_paid among every unmet condition', async () => {
      await firstFee();
      const ready = await readyListing(harness, world, moderator, 'owner');
      const incomplete = await readyListing(harness, world, moderator, 'agency', {
        description: 'Too short to say anything.',
      });

      expect(await publishRefusal(world.owner, ready)).toMatchObject({
        code: ErrorCode.PUBLISH_GATE_FAILED,
        unmetConditions: [PublishCondition.FeePaid],
      });
      const both = await publishRefusal(world.agent, incomplete);
      expect(both.code).toBe(ErrorCode.PUBLISH_GATE_FAILED);
      expect(both.unmetConditions).toEqual(
        expect.arrayContaining([PublishCondition.ListingComplete, PublishCondition.FeePaid]),
      );
      expect(await listingRow(ready)).toMatchObject({ status: ListingStatus.Submitted });

      await payNext(world.owner, ready);
      await publishNow(world.owner, ready);
      expect(await standing(ready)).toBe('paid');
      expect(await isPublic(ready)).toBe(true);
    });

    // Changed in slice 6 for the product owner's answer of 2026-12-13 (FEE-018):
    // this case read "owes only the fee for its own intent and the currency it
    // is priced in", with a rent priced in USD owing nothing under a GHS fee.
    // A fee is now owed per intent alone, so that rent owes the rent fee.
    it('owes the fee for its own intent whatever currency it is priced in, and none for another intent', async () => {
      await firstFee(150_00, 'GHS');
      const rentInUsd = await readyListing(harness, world, moderator, 'owner', {
        price: {
          amount: { amountMinor: 1_200_00, currency: asCurrencyCode('USD') },
          basis: PriceBasis.PerMonth,
        },
      });
      const saleInGhs = await readyListing(harness, world, moderator, 'owner', {
        intent: ListingIntent.Sale,
        price: {
          amount: { amountMinor: 2_500_000_00, currency: asCurrencyCode('GHS') },
          basis: PriceBasis.TotalSalePrice,
        },
      });

      expect(await publishRefusal(world.owner, rentInUsd)).toMatchObject({
        code: ErrorCode.PUBLISH_GATE_FAILED,
        unmetConditions: [PublishCondition.FeePaid],
      });
      await publishNow(world.owner, saleInGhs);

      expect(await standing(rentInUsd)).toBe('unpaid');
      expect(await standing(saleInGhs)).toBe('not_owed');

      // Paid in the billing currency, the rent priced in USD publishes.
      const { invoice } = await invoiceNow(world.owner, rentInUsd);
      expect(invoice).toMatchObject({ currency: 'GHS', totalAmountMinor: '15000' });
      await applyFeeEvent(harness, feeEvent(harness, invoice));
      await publishNow(world.owner, rentInUsd);
      expect(await standing(rentInUsd)).toBe('paid');
    });

    it('treats a fee scheduled ahead as owed only from its instant', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');
      const later = new Date(harness.clock.nowMs() + 10 * DAY_S * 1_000);
      await firstFee(150_00, 'GHS', later);

      await publishNow(world.owner, listing);
      expect(await standing(listing)).toBe('not_owed');
      expect(await standing(listing, later)).toBe('response_window');
    });
  });

  /* ======================================================= a catalogue, then a fee */

  describe('the first fee over a catalogue already published (ADR-0010, settled 2026-12-13)', () => {
    it('keeps every published listing up, invoices each, and withdraws only those whose window ends unpaid', async () => {
      const rents = [
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'agency'),
      ];
      const sale = await readyListing(harness, world, moderator, 'owner', {
        intent: ListingIntent.Sale,
        price: {
          amount: { amountMinor: 2_500_000_00, currency: asCurrencyCode('GHS') },
          basis: PriceBasis.TotalSalePrice,
        },
      });
      const owners = [world.owner, world.owner, world.owner, world.agent];
      for (const [index, listing] of rents.entries()) {
        await publishNow(owners[index]!, listing);
      }
      await publishNow(world.owner, sale);
      harness.clock.advanceSeconds(60);

      // The first fee for long-term rent in GHS takes effect now.
      await firstFee(150_00, 'GHS');

      // Nothing comes down: each rent is in its response window, the sale owes nothing.
      for (const listing of rents) {
        expect(await standing(listing)).toBe('response_window');
        expect(await isPublic(listing)).toBe(true);
      }
      expect(await standing(sale)).toBe('not_owed');
      expect(await publicAmong([...rents, sale])).toEqual(new Set([...rents, sale]));
      expect(await lapse()).toMatchObject({ outcome: 'succeeded', examined: 0, affected: 0 });
      expect(await use(ListingEligibilitySweep).run()).toMatchObject({ affected: 0 });

      // The system invoices each rent for the window, once; the sale, never.
      expect(await bill()).toMatchObject({ outcome: 'succeeded', examined: 4, affected: 4 });
      expect(await bill()).toMatchObject({ examined: 0, affected: 0 });
      const issued = await query<
        Array<{ listing_id: string; period_start: string; period_end: string; issued_by: null }>
      >(
        `SELECT listing_id, to_char(period_start, 'YYYY-MM-DD') AS period_start,
                to_char(period_end, 'YYYY-MM-DD') AS period_end, issued_by
           FROM listing_fee_invoices ORDER BY listing_id`,
      );
      expect(issued.map((row) => row.listing_id).sort()).toEqual([...rents].sort());
      for (const row of issued) {
        expect(row).toMatchObject({
          period_start: '2027-03-14',
          period_end: '2027-04-14',
          issued_by: null,
        });
      }
      const audits = await query<Array<{ actor_type: string }>>(
        `SELECT actor_type FROM audit_events WHERE action = 'listing_fee_invoice.issued'`,
      );
      expect(audits.map((row) => row.actor_type)).toEqual(Array(4).fill('system'));

      // One listing's invoice is paid; the agency's and two others are not.
      const [paid] = await query<Array<{ id: string }>>(
        `SELECT id FROM listing_fee_invoices WHERE listing_id = $1`,
        [rents[0]],
      );
      const invoice = await harness.dataSource
        .getRepository(ListingFeeInvoiceEntity)
        .findOneByOrFail({ id: paid!.id });
      await applyFeeEvent(harness, feeEvent(harness, invoice));

      // It renews before the window ends, as any paid listing would.
      at('2027-04-01');
      expect((await payNext(world.owner, rents[0]!)).periodStart).toBe('2027-04-14');

      // The last moment of the window: everything still up.
      at('2027-04-13', '23:59:59');
      for (const listing of rents) expect(await isPublic(listing)).toBe(true);
      expect(await lapse()).toMatchObject({ examined: 0 });

      // The window has ended. The unpaid ones are hidden at once, before any job runs.
      at('2027-04-14', '00:00:00');
      expect(await isPublic(rents[0]!)).toBe(true);
      for (const listing of rents.slice(1)) {
        expect(await standing(listing)).toBe('unpaid');
        expect(await isPublic(listing)).toBe(false);
      }
      expect(await publicAmong([...rents, sale])).toEqual(new Set([rents[0], sale]));

      // The eligibility sweep leaves a lapse alone; the lapse job withdraws, through the gate's path.
      expect(await use(ListingEligibilitySweep).run()).toMatchObject({ affected: 0 });
      expect(await lapse()).toMatchObject({ outcome: 'succeeded', examined: 3, affected: 3 });
      expect(await listingRow(rents[0]!)).toMatchObject({ status: ListingStatus.Published });
      for (const listing of rents.slice(1)) {
        expect(await listingRow(listing)).toMatchObject({
          status: ListingStatus.Withdrawn,
          withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
        });
      }
      expect(await listingRow(sale)).toMatchObject({ status: ListingStatus.Published });
      const told = await query<Array<{ cause: string; n: number }>>(
        `SELECT details->>'cause' AS cause, count(*)::int AS n FROM organization_notices
          WHERE kind = 'listing_withdrawn' AND reference_id = ANY($1::uuid[])
          GROUP BY details->>'cause'`,
        [rents.slice(1)],
      );
      expect(told).toEqual([{ cause: ListingWithdrawalCause.FeeLapsed, n: 3 }]);
      const unpublished = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM outbox_events
          WHERE event_type = 'listing.unpublished' AND aggregate_id = ANY($1::text[])`,
        [rents.slice(1)],
      );
      expect(unpublished[0]!.n).toBe(3);
      expect(await lapse()).toMatchObject({ examined: 0, affected: 0 });

      // A lapsed listing is still invoiceable (FEE-015's exception), so it can return.
      const back = rents[3]!;
      const returned = await payNext(world.agent, back);
      expect(returned.periodStart).toBe('2027-04-14');
      await publishNow(world.agent, back);
      expect(await isPublic(back)).toBe(true);
      expect(await standing(back)).toBe('paid');
    });

    it('gives a listing published after the fee was scheduled, but before it took effect, the same window', async () => {
      const effective = new Date(harness.clock.nowMs() + 3 * DAY_S * 1_000);
      await firstFee(150_00, 'GHS', effective);
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publishNow(world.owner, listing);

      harness.clock.set(effective.toISOString());
      expect(await standing(listing)).toBe('response_window');
      expect(await bill()).toMatchObject({ examined: 1, affected: 1 });
      // The window is the fee's first period, from the fee's day: 17 March to 17 April.
      at('2027-04-16', '23:59:59');
      expect(await isPublic(listing)).toBe(true);
      at('2027-04-17');
      expect(await isPublic(listing)).toBe(false);
    });

    it('never stretches the window by voiding and reissuing its invoice', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publishNow(world.owner, listing);
      harness.clock.advanceSeconds(60);
      await firstFee();
      await bill();

      // On the window's last day, the organization asks for a fresh invoice:
      // the stale one is voided, the new one runs a month from today...
      at('2027-04-13', '12:00:00');
      const { invoice } = await invoiceNow(world.owner, listing);
      expect(invoice.periodStart).toBe('2027-04-13');

      // ...and the window still ends where the fee put it.
      at('2027-04-14');
      expect(await standing(listing)).toBe('unpaid');
      expect(await isPublic(listing)).toBe(false);
    });
  });

  /* ============================================================ lapse and renewal */

  describe('lapse and renewal (FEE-011, FEE-012)', () => {
    let listing: string;

    beforeEach(async () => {
      await firstFee();
      listing = await readyListing(harness, world, moderator, 'owner');
      await payNext(world.owner, listing);
      await publishNow(world.owner, listing);
    });

    it('keeps a renewed listing public across the end of its period, with no gap', async () => {
      at('2027-04-01');
      const renewal = await payNext(world.owner, listing);
      expect(renewal.periodStart).toBe('2027-04-14');

      at('2027-04-13', '23:59:59');
      expect(await isPublic(listing)).toBe(true);
      at('2027-04-14');
      expect(await standing(listing)).toBe('paid');
      expect(await isPublic(listing)).toBe(true);
      expect(await lapse()).toMatchObject({ examined: 0, affected: 0 });
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
    });

    it('withdraws a listing whose period ends unpaid, and hides it before the job runs', async () => {
      at('2027-04-13', '23:59:59');
      expect(await isPublic(listing)).toBe(true);
      at('2027-04-14');
      expect(await isPublic(listing)).toBe(false);
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });

      expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
      });
      expect(await publishRefusal(world.owner, listing)).toMatchObject({
        unmetConditions: [PublishCondition.FeePaid],
      });
    });

    it('dates the period in the property’s own calendar, not the server’s', async () => {
      await query(`UPDATE properties SET time_zone = 'Asia/Tokyo' WHERE id = $1`, [
        world.dwellingId,
      ]);
      // The paid period is [14 March, 14 April). Midnight on 14 April in Tokyo
      // is 15:00 on 13 April in UTC.
      expect(await standing(listing, new Date('2027-04-13T14:59:59.000Z'))).toBe('paid');
      expect(await standing(listing, new Date('2027-04-13T15:00:00.000Z'))).toBe('unpaid');
    });
  });

  /* ======================================================= withdrawn mid-period */

  describe('a listing withdrawn mid-period (FEE-015)', () => {
    it('loses its mandate: stops at once, keeps its period unextended, gets nothing back, and is not invoiced until it could publish again', async () => {
      await firstFee();
      const listing = await readyListing(harness, world, moderator, 'agency');
      const paid = await payNext(world.agent, listing);
      await publishNow(world.agent, listing);
      const postingsBefore = await feePostingsOf(harness, paid.id);
      const ledgerBefore = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM ledger_postings`,
      );

      at('2027-03-25');
      await use(RevokeMandateUseCase).execute(
        await (await signedInAgain(harness, world.owner)).subject(),
        world.mandateId,
        'Revoked mid-period',
      );
      await harness.deliverOutbox();

      expect(await isPublic(listing)).toBe(false);
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.GateFailure,
      });
      // No fee back, no reversal, no extension.
      expect(await periodsOf(harness, listing)).toEqual([
        { invoice_id: paid.id, period: '[2027-03-14,2027-04-14)' },
      ]);
      expect(await feePostingsOf(harness, paid.id)).toEqual(postingsBefore);
      expect(
        (await query<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM ledger_postings`))[0]!.n,
      ).toBe(ledgerBefore[0]!.n);

      // Within a month of its period's end, it would be renewable. It is not invoiced.
      at('2027-04-01');
      expect(await refusalOf(() => invoiceNow(world.agent, listing))).toMatchObject({
        code: ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        unmetConditions: [PublishCondition.AuthorityHeld],
      });
      expect(await bill()).toMatchObject({ examined: 0, affected: 0 });

      // A new mandate: it could publish again, so it is invoiced again, from where it was paid to.
      await grantedMandate(
        harness,
        {
          ...world,
          owner: await signedInAgain(harness, world.owner),
          agent: await signedInAgain(harness, world.agent),
          propertyId: world.dwellingId,
        },
        {
          intents: [ListingIntent.LongTermRent],
          isExclusive: false,
          endsAt: new Date(harness.clock.nowMs() + 200 * DAY_S * 1_000),
        },
      );
      const next = await invoiceNow(world.agent, listing);
      expect(next.invoice.periodStart).toBe('2027-04-14');
      await publishNow(world.agent, listing);
      expect(await isPublic(listing)).toBe(true);
    });

    it('taken down by a moderator: hidden before the reaction, then withdrawn, and not invoiced', async () => {
      await firstFee();
      const listing = await readyListing(harness, world, moderator, 'owner');
      const paid = await payNext(world.owner, listing);
      await publishNow(world.owner, listing);
      const reporter = await person(harness, 'reporter@example.test');

      // Mid-period: the period runs from 14 March to 14 April.
      await takenDown(harness, reporter, moderator, ModeratedContentType.Listing, listing);
      expect(await isPublic(listing)).toBe(false);
      await harness.deliverOutbox();
      expect(await listingRow(listing)).toMatchObject({
        status: ListingStatus.Withdrawn,
        withdrawal_cause: ListingWithdrawalCause.Moderation,
      });
      expect(await periodsOf(harness, listing)).toEqual([
        { invoice_id: paid.id, period: '[2027-03-14,2027-04-14)' },
      ]);

      at('2027-04-02');
      expect(await refusalOf(() => invoiceNow(world.owner, listing))).toMatchObject({
        code: ErrorCode.LISTING_FEE_INVOICE_STATE_INVALID,
        unmetConditions: [PublishCondition.NotTakenDown],
      });
    });
  });

  /* ================================================================== the races */

  describe('a lapse racing a renewal payment (INV-D8)', () => {
    let listings: string[];
    let members: Person[];

    beforeEach(async () => {
      await firstFee();
      listings = [
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'owner'),
        await readyListing(harness, world, moderator, 'agency'),
      ];
      members = [world.owner, world.owner, world.owner, world.agent];
      for (const [index, listing] of listings.entries()) {
        await payNext(members[index]!, listing);
        await publishNow(members[index]!, listing);
      }
    });

    it('five rounds of the lapse job racing every renewal at the end of a period: each listing is either still published and paid, or withdrawn and paid, never withdrawn by a lapse that a committed renewal preceded', async () => {
      const tally = { renewedFirst: 0, lapsedFirst: 0 };
      let end = '2027-04-14';
      for (let round = 0; round < 5; round += 1) {
        // A renewal invoice for each listing, issued before the period ends.
        const renewals: ListingFeeInvoiceEntity[] = [];
        for (const [index, listing] of listings.entries()) {
          renewals.push((await invoiceNow(members[index]!, listing)).invoice);
        }
        // The period has just ended. The renewals and the lapse job arrive together.
        at(end);
        const results = await settle<unknown>([
          () => lapse(),
          ...renewals.map((invoice) => () => applyFeeEvent(harness, feeEvent(harness, invoice))),
        ]);
        expect(results.filter((result) => result.status === 'rejected')).toEqual([]);

        for (const [index, listing] of listings.entries()) {
          const row = await listingRow(listing);
          // Every renewal was paid, and pays for the period that now runs.
          expect(await standing(listing)).toBe('paid');
          if (row.status === ListingStatus.Published) {
            tally.renewedFirst += 1;
          } else {
            expect(row).toMatchObject({
              status: ListingStatus.Withdrawn,
              withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
            });
            tally.lapsedFirst += 1;
            // The organization publishes it again through the gate, on the period it paid for.
            await publishNow(members[index]!, listing);
          }
          expect(await isPublic(listing)).toBe(true);
        }
        end = renewals[0]!.periodEnd;
      }
      // Recorded in the phase evidence: which way each race went.
      console.warn(
        `lapse against renewal, 20 races: renewal first ${tally.renewedFirst}, lapse first ${tally.lapsedFirst}`,
      );
    });

    it('forced, the renewal commits first: the lapse decided on what it read, and the database refuses its write', async () => {
      const listing = listings[0]!;
      const { invoice } = await invoiceNow(world.owner, listing);
      at('2027-04-14');
      expect(await standing(listing)).toBe('unpaid');

      // Holding listings in SHARE mode lets the lapse read and lock its row,
      // and stops it at its write.
      const holder = await connection();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE listings IN SHARE MODE');
        const lapsing = lapse();
        await waitUntilSomeoneWaits();

        // The renewal commits while the lapse waits to write.
        await applyFeeEvent(harness, feeEvent(harness, invoice));
        expect(await standing(listing)).toBe('paid');

        await holder.query('COMMIT');
        expect(await lapsing).toMatchObject({ outcome: 'succeeded', examined: 4, affected: 3 });
      } finally {
        await holder.end();
      }
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
      expect(await isPublic(listing)).toBe(true);
    });

    it('forced, the lapse commits first: the renewal still pays, and the listing returns through the gate', async () => {
      const listing = listings[0]!;
      const { invoice } = await invoiceNow(world.owner, listing);
      at('2027-04-14');

      // Holding the periods in SHARE mode stops the renewal before it grants its period.
      const holder = await connection();
      let paying: Promise<unknown>;
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE listing_fee_periods IN SHARE MODE');
        paying = applyFeeEvent(harness, feeEvent(harness, invoice));
        await waitUntilSomeoneWaits();

        expect(await lapse()).toMatchObject({ examined: 4, affected: 4 });
        expect(await listingRow(listing)).toMatchObject({
          status: ListingStatus.Withdrawn,
          withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
        });

        await holder.query('COMMIT');
        expect(await paying).toMatchObject({ outcome: 'paid' });
      } finally {
        await holder.end();
      }
      expect(await standing(listing)).toBe('paid');
      expect(await isPublic(listing)).toBe(false);
      await publishNow(world.owner, listing);
      expect(await isPublic(listing)).toBe(true);
    });
  });

  describe('the first fee racing publications (INV-D8)', () => {
    /*
     * Changed in slice 6 (FEE-018): each round used to schedule the first fee
     * for a new currency, with listings priced in it. A fee is now per intent
     * alone, so each round starts from an empty schedule instead: the table
     * is emptied between rounds by TRUNCATE, which the append-only guard does
     * not see, standing for a fresh deployment's first fee. The race itself,
     * three publications against the first fee at one instant, is unchanged.
     */
    const ROUNDS = 5;
    const readyIn = (currency: string) =>
      readyListing(harness, world, moderator, 'owner', {
        price: {
          amount: { amountMinor: 1_000_00, currency: asCurrencyCode(currency) },
          basis: PriceBasis.PerMonth,
        },
      });
    const emptySchedule = () => query(`TRUNCATE TABLE listing_fees CASCADE`);

    it('five rounds of three publications and the first fee at one instant: no listing is ever published owing a fee it was not given a window for', async () => {
      const tally = { feeScheduled: 0, feeRefused: 0, published: 0, refused: 0 };
      for (let round = 0; round < ROUNDS; round += 1) {
        await emptySchedule();
        const ready = [await readyIn('GHS'), await readyIn('USD'), await readyIn('GHS')];
        const administrator = await feeAdministrator(harness);
        // The fee starts a little later each round, so the two orders both come up.
        const delay = round * 15;
        const [fee, ...publications] = await settle<unknown>([
          async () => {
            await new Promise((resolve) => setTimeout(resolve, delay));
            return scheduleFee(harness, administrator, 100_00);
          },
          ...ready.map((listing) => () => publishNow(world.owner, listing)),
        ]);
        if (fee!.status === 'fulfilled') {
          tally.feeScheduled += 1;
        } else {
          tally.feeRefused += 1;
          expect(fee!.reason).toMatchObject({ code: ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY });
        }
        for (const [index, publication] of publications.entries()) {
          const listing = ready[index]!;
          if (publication.status === 'fulfilled') {
            tally.published += 1;
            // Published: either nothing is owed, or it has the window the first fee gives.
            expect(['not_owed', 'response_window']).toContain(await standing(listing));
            expect(await isPublic(listing)).toBe(true);
          } else {
            tally.refused += 1;
            expect(publication.reason).toMatchObject({
              code: ErrorCode.PUBLISH_GATE_FAILED,
              unmetConditions: [PublishCondition.FeePaid],
            });
            expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Submitted });
          }
        }
        // Whatever the order, nothing published is unpaid, now or at the fee's instant.
        const [unpaid] = await query<Array<{ n: number }>>(
          `SELECT count(*)::int AS n FROM listings
            WHERE status = 'published' AND pmtp_listing_fee_standing(id, $1) = 'unpaid'`,
          [harness.clock.now()],
        );
        expect(unpaid!.n).toBe(0);
        harness.clock.advanceSeconds(1);
      }
      console.warn(
        `first fee against publications, 5 rounds: fee scheduled ${tally.feeScheduled}, refused ${tally.feeRefused}; publications ${tally.published}, refused ${tally.refused}`,
      );
    });

    it('forced, the fee holds its lock: a publication that read no fee waits, then is refused at commit and accepted after rollback', async () => {
      const administrator = await feeAdministrator(harness);
      const { id: adminId } = await onlyRow<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [administrator.email],
      );
      // Changed in slice 6 (FEE-018): the two endings used a fee in USD and one
      // in EUR, each a first fee. A fee is per intent now, so the rollback
      // comes first and leaves the schedule empty for the commit.
      for (const ending of ['ROLLBACK', 'COMMIT'] as const) {
        const listing = await readyIn(ending === 'COMMIT' ? 'USD' : 'EUR');
        const fee = await connection();
        try {
          await fee.query('BEGIN');
          await fee.query(
            `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                       effective_from, reason, created_by, created_at)
             VALUES ($1, 'long_term_rent', 'GHS', 100, 'none', $2, 'forced', $3, $2)`,
            [randomUUID(), harness.clock.now(), adminId],
          );
          const publishing = publishNow(world.owner, listing).then(
            () => 'published',
            (error: Refusal) => error,
          );
          await waitUntilSomeoneWaits();
          await fee.query(ending);
          const outcome = await publishing;
          if (ending === 'COMMIT') {
            expect(outcome).toMatchObject({
              code: ErrorCode.PUBLISH_GATE_FAILED,
              unmetConditions: [PublishCondition.FeePaid],
            });
            expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Submitted });
          } else {
            expect(outcome).toBe('published');
            expect(await standing(listing)).toBe('not_owed');
          }
        } finally {
          await fee.end();
        }
        // The commit round's fee must not reach back over the rollback round's publication.
        harness.clock.advanceSeconds(1);
      }
    });

    it('forced, a publication holds the lock: the first fee waits, then is refused for reaching back over it', async () => {
      const listing = await readyIn('USD');
      // Signed in first: a second factor's sign-in moves the harness clock.
      const administrator = await feeAdministrator(harness);
      const publisher = await connection();
      try {
        await publisher.query('BEGIN');
        await publishRaw(publisher, listing, harness.clock.now());
        const scheduling = scheduleFee(harness, administrator, 100_00).then(
          () => 'scheduled',
          (error: Refusal) => error,
        );
        await waitUntilSomeoneWaits();
        await publisher.query('COMMIT');
        expect(await scheduling).toMatchObject({ code: ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY });
      } finally {
        await publisher.end();
      }
      expect(await standing(listing)).toBe('not_owed');

      // A moment later, the same fee is accepted, and the listing has its window.
      harness.clock.advanceSeconds(1);
      await firstFee(100_00);
      expect(await standing(listing)).toBe('response_window');
    });
  });

  /* ============================================================ the database alone */

  describe('the database, on its own', () => {
    it('refuses to publish a listing that owes a fee and has no paid period, whatever the caller', async () => {
      await firstFee();
      const listing = await readyListing(harness, world, moderator, 'owner');
      const client = await connection();
      try {
        await client.query('BEGIN');
        await expect(publishRaw(client, listing, harness.clock.now())).rejects.toMatchObject({
          code: '23514',
          constraint: 'listings_published_with_fee_paid',
        });
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
      await payNext(world.owner, listing);
      const paidClient = await connection();
      try {
        await paidClient.query('BEGIN');
        await publishRaw(paidClient, listing, harness.clock.now());
        await paidClient.query('COMMIT');
      } finally {
        await paidClient.end();
      }
      expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
    });

    it('refuses a fee-lapse withdrawal while the listing is paid or in its window, and allows it once unpaid', async () => {
      const windowed = await readyListing(harness, world, moderator, 'owner');
      await publishNow(world.owner, windowed);
      harness.clock.advanceSeconds(60);
      await firstFee();
      const paid = await readyListing(harness, world, moderator, 'owner');
      await payNext(world.owner, paid);
      await publishNow(world.owner, paid);

      for (const listing of [windowed, paid]) {
        await expect(lapseRaw(listing)).rejects.toMatchObject({
          driverError: expect.objectContaining({
            code: '23514',
            constraint: 'listings_fee_lapse_only_when_unpaid',
          }),
        });
      }
      at('2027-04-14');
      await lapseRaw(windowed);
      await lapseRaw(paid);
      expect(await listingRow(windowed)).toMatchObject({ withdrawal_cause: 'fee_lapsed' });
      expect(await listingRow(paid)).toMatchObject({ withdrawal_cause: 'fee_lapsed' });
    });

    it('refuses a first fee taking effect at or before a publication already made', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publishNow(world.owner, listing);
      const { created_by: adminish } = await onlyRow<{ created_by: string }>(
        `SELECT created_by FROM listings WHERE id = $1`,
        [listing],
      );
      await expect(
        query(
          `INSERT INTO listing_fees (id, intent, currency, amount_minor, tax_treatment,
                                     effective_from, reason, created_by, created_at)
           VALUES ($1, 'long_term_rent', 'GHS', 100, 'none', $2, 'raw', $3, $2)`,
          [randomUUID(), harness.clock.now(), adminish],
        ),
      ).rejects.toMatchObject({
        driverError: expect.objectContaining({
          constraint: 'listing_fees_never_reach_publication',
        }),
      });
    });

    it('keeps a system-issued invoice’s issuer fixed', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publishNow(world.owner, listing);
      harness.clock.advanceSeconds(60);
      await firstFee();
      await bill();
      const { id } = await onlyRow<{ id: string }>(
        `SELECT id FROM listing_fee_invoices WHERE listing_id = $1 AND issued_by IS NULL`,
        [listing],
      );
      const { created_by: someone } = await onlyRow<{ created_by: string }>(
        `SELECT created_by FROM listings WHERE id = $1`,
        [listing],
      );
      await expect(
        // Voided in the same write, so settled_once lets it through and only
        // the issuer's own check can refuse it.
        query(
          `UPDATE listing_fee_invoices SET issued_by = $2, status = 'void', voided_at = now()
            WHERE id = $1`,
          [id, someone],
        ),
      ).rejects.toMatchObject({
        driverError: expect.objectContaining({ constraint: 'listing_fee_invoices_figures_fixed' }),
      });
    });
  });
});
