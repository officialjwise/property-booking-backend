import {
  ListingStatus,
  ListingWithdrawalCause,
  OrganizationNoticeKind,
  PublishCondition,
} from '@officialjwise/property-booking-contracts';
import { JobRuns } from '../../src/common/jobs/job-runs';
import type { AppConfig } from '../../src/config/app-config';
import { presentStanding } from '../../src/modules/fees/api/presenters';
import { FeeCollectionPauses } from '../../src/modules/fees/application/fee-collection-pauses';
import { IssueListingFeeInvoiceUseCase } from '../../src/modules/fees/application/fee-invoice.use-cases';
import { ListingFeeReminderJob } from '../../src/modules/fees/application/fee-notices';
import {
  ListingFeeBillingJob,
  ListingFeeLapseJob,
  ListingFeeStanding,
} from '../../src/modules/fees/application/fee-publication';
import { GetListingFeeStandingUseCase } from '../../src/modules/fees/application/fee-standing.use-cases';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { WithdrawListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import { ListingDirectory, ListingLifecycle } from '../../src/modules/listings/public';
import { OutboxService } from '../../src/modules/outbox/public';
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
  periodsOf,
  scheduleFee,
  signedInAgain,
} from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';

interface Refusal {
  readonly code?: string;
  readonly unmetConditions?: readonly string[];
}

/** 09:00 in Accra, which keeps UTC: the property's calendar day is the instant's. */
const FEE_START = '2027-03-14T09:00:00.000Z';
const DAY_S = 86_400;

/**
 * Listing fees pause while fee collection is off (ADR-0010, settled later on
 * 2026-12-15; FEE-010 to FEE-012, FEE-017, FEE-020, INV-D8). The product
 * owner: the clock that lapses a listing stops while collection is off and
 * resumes without resetting, and a listing already lapsed stays lapsed.
 * Switching payments off must never take down the catalogue.
 *
 * A listing fee has no grace after its cover, so the clock is the time a
 * listing has to pay before it: the calendar month before its cover ends,
 * or its response window. Proven as the subscriptions' pause was, by moving
 * the clock through a pause and its end and reading the public surface, the
 * jobs, the billing screen and the database's own refusals at each step.
 * Collection being off is a job built with `FEATURE_PAYMENTS` off, as a
 * worker deployed that way is.
 */
describe('listing fees pause while fee collection is off (FEE-010 to FEE-012, FEE-017, FEE-020, INV-D8)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const count = async (sql: string, parameters: unknown[] = []): Promise<number> =>
    (await query<Array<{ n: number }>>(sql, parameters))[0]!.n;

  /** Moves the clock to `HH:MM:SS` UTC on `date` (Accra keeps UTC). */
  const at = (date: string, time = '00:00:00') =>
    harness.clock.set(new Date(`${date}T${time}.000Z`).toISOString());

  /* ---------------------------------------------------------------- the jobs */

  /** The configuration of a worker deployed with fee collection off. */
  const off = (): AppConfig => ({
    ...harness.config,
    features: { ...harness.config.features, payments: false },
  });
  const lapseJob = (collecting: boolean): ListingFeeLapseJob =>
    collecting
      ? use(ListingFeeLapseJob)
      : new ListingFeeLapseJob(
          harness.dataSource,
          harness.clock,
          off(),
          use(JobRuns),
          use(ListingLifecycle),
          use(ListingFeeStanding),
          use(FeeCollectionPauses),
        );
  const billingJob = (collecting: boolean): ListingFeeBillingJob =>
    collecting
      ? use(ListingFeeBillingJob)
      : new ListingFeeBillingJob(
          harness.dataSource,
          harness.clock,
          off(),
          use(JobRuns),
          use(IssueListingFeeInvoiceUseCase),
          use(FeeCollectionPauses),
        );
  const reminderJob = (collecting: boolean): ListingFeeReminderJob =>
    collecting
      ? use(ListingFeeReminderJob)
      : new ListingFeeReminderJob(
          harness.dataSource,
          harness.clock,
          off(),
          use(JobRuns),
          use(OutboxService),
          use(FeeCollectionPauses),
        );
  const succeeded = async (
    run: Promise<{ outcome: string; examined: number; affected: number }>,
  ) => {
    const result = await run;
    expect(result.outcome).toBe('succeeded');
    return result;
  };
  const lapse = (collecting = true) => succeeded(lapseJob(collecting).run());
  const bill = (collecting = true) => succeeded(billingJob(collecting).run());
  const remind = (collecting = true) => succeeded(reminderJob(collecting).run());

  /* ------------------------------------------------------------- the reads */

  const standing = async (listingId: string): Promise<string> =>
    (
      await query<Array<{ standing: string }>>(
        `SELECT pmtp_listing_fee_standing($1, $2) AS standing`,
        [listingId, harness.clock.now()],
      )
    )[0]!.standing;
  const isPublic = (listingId: string) =>
    use(ListingDirectory).isPublic(harness.dataSource.manager, listingId);
  const listingRow = async (listingId: string) =>
    (
      await query<Array<{ status: string; withdrawal_cause: string | null }>>(
        `SELECT status, withdrawal_cause FROM listings WHERE id = $1`,
        [listingId],
      )
    )[0]!;
  const view = async (listingId: string) =>
    presentStanding(
      await use(GetListingFeeStandingUseCase).execute(
        await (await signedInAgain(harness, world.owner)).subject(),
        listingId,
      ),
    );
  const pauses = () =>
    query<Array<{ started_at: Date; ended_at: Date | null }>>(
      `SELECT started_at, ended_at FROM fee_collection_pauses ORDER BY started_at`,
    );
  const reminders = () =>
    query<Array<{ reason: string; details: Record<string, string> }>>(
      `SELECT reason, details FROM organization_notices
        WHERE kind = $1 ORDER BY created_at`,
      [OrganizationNoticeKind.ListingFeePeriodEnding],
    );

  /* ------------------------------------------------------------ the moves */

  const firstFee = async () => scheduleFee(harness, await feeAdministrator(harness), 150_00);
  const publishNow = async (listingId: string) =>
    publish(harness, await signedInAgain(harness, world.owner), listingId);
  /** Issues the listing's next invoice as its owner and applies its verified capture. */
  const payNext = async (listingId: string): Promise<ListingFeeInvoiceEntity> => {
    const { invoice } = await issueInvoice(
      harness,
      await signedInAgain(harness, world.owner),
      listingId,
    );
    await applyFeeEvent(harness, feeEvent(harness, invoice));
    return invoice;
  };
  /** A listing paid from today, 14 March, to 14 April, and published. */
  const paidAndPublished = async (): Promise<{
    listing: string;
    invoice: ListingFeeInvoiceEntity;
  }> => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    const invoice = await payNext(listing);
    await publishNow(listing);
    return { listing, invoice };
  };
  const refusalOf = async (work: Promise<unknown>): Promise<Refusal> => {
    try {
      await work;
    } catch (error) {
      return error as Refusal;
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  /** Withdraws by raw SQL with the cause the lapse job writes. */
  const lapseRaw = (listingId: string) =>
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

  /* ======================================================== after a paid period */

  it('stops the clock while collection is off and resumes it without resetting: a listing whose period ends meanwhile stays published, and lapses later by exactly the time collection was off', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();

    // Off from 10 April, noon: three and a half days of the month before the
    // cover ends on 14 April are left.
    at('2027-04-10', '12:00:00');
    expect(await lapse(false)).toMatchObject({ examined: 0, affected: 0 });
    expect(await pauses()).toEqual([
      { started_at: new Date('2027-04-10T12:00:00.000Z'), ended_at: null },
    ]);

    // The period ends. Before the pause, this hid the listing at once and the job withdrew it.
    at('2027-04-14');
    expect(await standing(listing)).toBe('overdue');
    expect(await isPublic(listing)).toBe(true);
    expect(await lapse(false)).toMatchObject({ examined: 0, affected: 0 });
    expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
    expect(await view(listing)).toMatchObject({
      standing: 'overdue',
      owed: true,
      currentPeriod: null,
      paidUntil: null,
      responseWindow: null,
      overdue: {
        coverEndedOn: '2027-04-14',
        // If collection resumed now: the three and a half days left.
        lapsesAt: '2027-04-17T12:00:00.000Z',
        secondsLeft: 3.5 * DAY_S,
        paused: true,
        timeZone: 'Africa/Accra',
      },
    });

    // Ten days on, still off: it holds, and the answer still assumes collection resumes now.
    at('2027-04-24', '12:00:00');
    expect(await isPublic(listing)).toBe(true);
    expect(await lapse(false)).toMatchObject({ examined: 0, affected: 0 });
    expect((await view(listing)).overdue).toMatchObject({
      lapsesAt: '2027-04-28T00:00:00.000Z',
      secondsLeft: 3.5 * DAY_S,
      paused: true,
    });

    // On again from 25 April, noon: fifteen days off, so the lapse moves fifteen days.
    at('2027-04-25', '12:00:00');
    await lapse();
    expect(await pauses()).toEqual([
      {
        started_at: new Date('2027-04-10T12:00:00.000Z'),
        ended_at: new Date('2027-04-25T12:00:00.000Z'),
      },
    ]);
    expect((await view(listing)).overdue).toMatchObject({
      lapsesAt: '2027-04-29T00:00:00.000Z',
      secondsLeft: 3.5 * DAY_S,
      paused: false,
    });

    // A reset at the resumption would give it another month; it has the time it had left.
    at('2027-04-28', '23:59:59');
    expect(await standing(listing)).toBe('overdue');
    expect(await isPublic(listing)).toBe(true);
    expect(await lapse()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-29');
    expect(await standing(listing)).toBe('unpaid');
    expect(await isPublic(listing)).toBe(false);
    expect(await view(listing)).toMatchObject({ standing: 'unpaid', overdue: null });
    expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
    expect(await listingRow(listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
    });
  });

  it('counts only collection-off time within the month before the cover ends: a pause before that month moves nothing, one inside it moves the lapse by its length', async () => {
    await firstFee();
    const early = await paidAndPublished();
    const late = await paidAndPublished();

    // `late` renews on 1 April, so its cover runs to 14 May. Collection is
    // then off for three days, from 5 to 8 April.
    at('2027-04-01');
    await payNext(late.listing);
    expect((await periodsOf(harness, late.listing)).map((p) => p.period)).toEqual([
      '[2027-03-14,2027-04-14)',
      '[2027-04-14,2027-05-14)',
    ]);
    at('2027-04-05');
    await lapse(false);
    at('2027-04-08');
    await lapse();

    // `early` ends on 14 April, and three days of its month were off: it lapses on the 17th.
    at('2027-04-16', '23:59:59');
    expect(await standing(early.listing)).toBe('overdue');
    at('2027-04-17');
    expect(await standing(early.listing)).toBe('unpaid');
    expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });

    // `late` is covered to 14 May. Its month began on 14 April, after the
    // pause ended, so it lapses when its cover ends, as if nothing had paused.
    at('2027-05-13', '23:59:59');
    expect(await standing(late.listing)).toBe('paid');
    at('2027-05-14');
    expect(await standing(late.listing)).toBe('unpaid');
    expect(await isPublic(late.listing)).toBe(false);
  });

  it('renews while overdue once collection resumes: the period runs from that day, the listing never leaves the public surface, and the days it was overdue are not invoiced', async () => {
    await firstFee();
    const { listing, invoice: first } = await paidAndPublished();

    at('2027-04-10', '12:00:00');
    await lapse(false);
    // Nine and a half days off: the lapse moves from 14 April to 23 April, noon.
    at('2027-04-20');
    await lapse();
    expect((await view(listing)).overdue).toMatchObject({
      lapsesAt: '2027-04-23T12:00:00.000Z',
      paused: false,
    });

    at('2027-04-21', '10:00:00');
    expect(await standing(listing)).toBe('overdue');
    const renewal = await payNext(listing);
    // FEE-021: the earliest dates from today that nothing covers.
    expect(renewal).toMatchObject({ periodStart: '2027-04-21', periodEnd: '2027-05-21' });
    expect(await standing(listing)).toBe('paid');
    expect(await isPublic(listing)).toBe(true);
    expect(await periodsOf(harness, listing)).toEqual([
      { invoice_id: first.id, period: '[2027-03-14,2027-04-14)' },
      { invoice_id: renewal.id, period: '[2027-04-21,2027-05-21)' },
    ]);

    at('2027-04-23', '12:00:00');
    expect(await standing(listing)).toBe('paid');
    expect(await lapse()).toMatchObject({ examined: 0, affected: 0 });
    expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
  });

  /* ======================================================== a response window */

  it('stops a response window’s clock too, and invoices nothing while collection is off', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publishNow(listing);
    harness.clock.advanceSeconds(60);
    await firstFee();
    // The window runs from 09:01 on 14 March to the start of 14 April.

    at('2027-03-20');
    expect(await bill(false)).toMatchObject({ examined: 0, affected: 0 });
    at('2027-03-25');
    expect(await bill(false)).toMatchObject({ examined: 0, affected: 0 });
    expect(await count(`SELECT count(*)::int AS n FROM listing_fee_invoices`)).toBe(0);
    expect(await standing(listing)).toBe('response_window');
    // Five days off so far; if collection resumed now, the window would end five days late.
    expect((await view(listing)).responseWindow).toEqual({
      endsOn: '2027-04-19',
      endsAt: '2027-04-19T00:00:00.000Z',
      secondsLeft: 25 * DAY_S,
      paused: true,
      timeZone: 'Africa/Accra',
    });

    // On again: the run closes the pause and invoices the listing for its window.
    harness.clock.advanceSeconds(1);
    expect(await bill()).toMatchObject({ examined: 1, affected: 1 });
    expect(await pauses()).toEqual([
      {
        started_at: new Date('2027-03-20T00:00:00.000Z'),
        ended_at: new Date('2027-03-25T00:00:01.000Z'),
      },
    ]);

    // Five days and a second late, not a fresh month from the resumption.
    at('2027-04-19');
    expect(await standing(listing)).toBe('response_window');
    expect(await isPublic(listing)).toBe(true);
    expect(await lapse()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-19', '00:00:01');
    expect(await standing(listing)).toBe('unpaid');
    expect(await isPublic(listing)).toBe(false);
    expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
    expect(await listingRow(listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
    });
  });

  /* ============================================================ what it never does */

  it('does not revive a listing that lapsed before collection stopped, even one the job had not yet withdrawn', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();

    // The cover ended at the start of 14 April. A lapsed listing is not
    // reminded, though no reminder was sent and the job has not withdrawn it.
    at('2027-04-14', '00:00:10');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });

    // Collection stops half a minute after the cover ended, before any job
    // withdrew it. It had already lapsed.
    at('2027-04-14', '00:00:30');
    expect(await standing(listing)).toBe('unpaid');
    expect(await lapse(false)).toMatchObject({ examined: 1, affected: 1 });
    expect(await pauses()).toHaveLength(1);
    expect(await listingRow(listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
    });

    // While collection is off it stays lapsed, and cannot publish again unpaid.
    at('2027-04-16');
    expect(await standing(listing)).toBe('unpaid');
    expect(await isPublic(listing)).toBe(false);
    expect(
      await refusalOf(publish(harness, await signedInAgain(harness, world.owner), listing)),
    ).toMatchObject({ unmetConditions: [PublishCondition.FeePaid] });

    // On again: still lapsed. Paying brings it back, as for any lapse.
    at('2027-04-20');
    await lapse();
    expect(await standing(listing)).toBe('unpaid');
    expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Withdrawn });
    await payNext(listing);
    await publishNow(listing);
    expect(await isPublic(listing)).toBe(true);
  });

  it('lapses a listing whose payment is charged back at once, paused or not: collection being off did not take the money back', async () => {
    await firstFee();
    const inForce = await paidAndPublished();
    const inAdvance = await paidAndPublished();
    at('2027-04-01');
    const advance = await payNext(inAdvance.listing);
    at('2027-04-02');
    await lapse(false);

    // The month in force charged back: unpaid from today, though collection is off.
    at('2027-04-03');
    await applyDispute(harness, disputeEvent(harness, inForce.invoice, 'lost'));
    expect(await standing(inForce.listing)).toBe('unpaid');
    expect(await isPublic(inForce.listing)).toBe(false);
    expect(await lapse(false)).toMatchObject({ examined: 1, affected: 1 });
    expect(await listingRow(inForce.listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
    });

    // The month paid in advance charged back before it began: the month in
    // force runs to its end, and then the listing lapses with no clock.
    await applyDispute(harness, disputeEvent(harness, advance, 'lost'));
    at('2027-04-13', '23:59:59');
    expect(await standing(inAdvance.listing)).toBe('paid');
    at('2027-04-14');
    expect(await standing(inAdvance.listing)).toBe('unpaid');
    expect(await isPublic(inAdvance.listing)).toBe(false);
    expect(await view(inAdvance.listing)).toMatchObject({ standing: 'unpaid', overdue: null });
    expect(await lapse(false)).toMatchObject({ examined: 1, affected: 1 });
  });

  it('gives a cover a chargeback ended no clock, but still reminds it before that end; a chargeback of a month that had already run out leaves the clock and its reminder as they were', async () => {
    await firstFee();
    const cut = await paidAndPublished();
    const ran = await paidAndPublished();
    at('2027-04-01');
    const advance = await payNext(cut.listing);
    at('2027-04-02');
    await lapse(false);
    // `cut`'s month paid in advance is charged back before it begins: its
    // cover now ends on 14 April, by the chargeback.
    at('2027-04-03');
    await applyDispute(harness, disputeEvent(harness, advance, 'lost'));
    at('2027-04-05');
    await lapse();

    // Three days were off. `cut` has no clock, so it is reminded a week
    // before its cover ends, as before; `ran` lapses on 17 April, and is
    // reminded a week before that.
    at('2027-04-06', '23:59:59');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-07');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    await harness.deliverOutbox();
    at('2027-04-09', '23:59:59');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-10');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    await harness.deliverOutbox();
    expect(await reminders()).toEqual([
      {
        reason:
          'The listing’s paid period ends on 2027-04-14 and nothing is paid after it. Pay the next period to keep it published.',
        details: {
          invoiceId: cut.invoice.id,
          periodStart: '2027-03-14',
          periodEnd: '2027-04-14',
          endsOn: '2027-04-14',
        },
      },
      {
        reason:
          'The listing’s paid period ends on 2027-04-14 and nothing is paid after it. Fee collection was off for part of the month before it, so the listing stays published until 2027-04-17T00:00:00.000Z. Pay the next period to keep it published.',
        details: expect.objectContaining({
          invoiceId: ran.invoice.id,
          lapsesAt: '2027-04-17T00:00:00.000Z',
        }) as unknown,
      },
    ]);

    // On the day `ran`'s cover ends, its month is charged back. The month
    // had run out: the chargeback took back nothing it still covered, so
    // the clock runs on. `cut` lapses at its cover's end.
    at('2027-04-14');
    await applyDispute(harness, disputeEvent(harness, ran.invoice, 'lost'));
    expect(await standing(ran.listing)).toBe('overdue');
    expect(await isPublic(ran.listing)).toBe(true);
    expect((await view(ran.listing)).overdue).toMatchObject({
      lapsesAt: '2027-04-17T00:00:00.000Z',
      paused: false,
    });
    expect(await standing(cut.listing)).toBe('unpaid');
    expect(await isPublic(cut.listing)).toBe(false);
    expect(await view(cut.listing)).toMatchObject({ standing: 'unpaid', overdue: null });
    expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
    expect(await listingRow(cut.listing)).toMatchObject({ status: ListingStatus.Withdrawn });

    at('2027-04-16', '23:59:59');
    expect(await standing(ran.listing)).toBe('overdue');
    at('2027-04-17');
    expect(await standing(ran.listing)).toBe('unpaid');
    expect(await lapse()).toMatchObject({ examined: 1, affected: 1 });
  });

  it('keeps the clock of a listing whose month is charged back once it has run out, while collection is off, and reminds it once collection resumes', async () => {
    await firstFee();
    const { listing, invoice } = await paidAndPublished();
    at('2027-04-10');
    await lapse(false);

    // On the day its cover ends, with collection still off, the month it
    // bought is charged back. The month had run out: the clock is untouched.
    at('2027-04-14');
    await applyDispute(harness, disputeEvent(harness, invoice, 'lost'));
    expect(await standing(listing)).toBe('overdue');
    expect(await isPublic(listing)).toBe(true);

    // On again on 16 April: six days off, so it lapses on 20 April, and is reminded at once.
    at('2027-04-16');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    await harness.deliverOutbox();
    expect(await reminders()).toEqual([
      {
        reason:
          'The listing’s paid period ended on 2027-04-14 and nothing is paid after it. Fee collection was off, so the listing stays published until 2027-04-20T00:00:00.000Z. Pay the next period to keep it published.',
        details: expect.objectContaining({
          invoiceId: invoice.id,
          lapsesAt: '2027-04-20T00:00:00.000Z',
        }) as unknown,
      },
    ]);
    at('2027-04-19', '23:59:59');
    expect(await standing(listing)).toBe('overdue');
    at('2027-04-20');
    expect(await standing(listing)).toBe('unpaid');
  });

  it('lets an overdue listing stay up, but not come back once taken down, until it pays', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();
    at('2027-04-10');
    await lapse(false);
    at('2027-04-14');
    expect(await standing(listing)).toBe('overdue');

    await use(WithdrawListingUseCase).execute(
      await (await signedInAgain(harness, world.owner)).subject(),
      listing,
      { reason: 'Repainting the kitchen.' },
    );
    expect(await standing(listing)).toBe('unpaid');
    expect(
      await refusalOf(publish(harness, await signedInAgain(harness, world.owner), listing)),
    ).toMatchObject({ unmetConditions: [PublishCondition.FeePaid] });

    at('2027-04-15');
    await lapse();
    await payNext(listing);
    await publishNow(listing);
    expect(await standing(listing)).toBe('paid');
    expect(await isPublic(listing)).toBe(true);
  });

  /* ================================================================ reminders */

  it('reminds nobody while collection is off; once it resumes, a listing whose period ended meanwhile is reminded a week before its moved lapse, with that instant', async () => {
    await firstFee();
    const { listing, invoice } = await paidAndPublished();

    at('2027-04-01');
    expect(await remind(false)).toMatchObject({ examined: 0, affected: 0 });
    // A week before the cover's end, when it would have been reminded: nothing, collection is off.
    at('2027-04-07', '10:00:00');
    expect(await remind(false)).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-14');
    expect(await remind(false)).toMatchObject({ examined: 0, affected: 0 });
    expect(await standing(listing)).toBe('overdue');

    // On again from 16 April: fifteen days off, so it lapses on 29 April,
    // and is reminded a week before.
    at('2027-04-16');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-21', '23:59:59');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-22');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    await harness.deliverOutbox();
    expect(await reminders()).toEqual([
      {
        reason:
          'The listing’s paid period ended on 2027-04-14 and nothing is paid after it. Fee collection was off, so the listing stays published until 2027-04-29T00:00:00.000Z. Pay the next period to keep it published.',
        details: {
          invoiceId: invoice.id,
          periodStart: '2027-03-14',
          periodEnd: '2027-04-14',
          endsOn: '2027-04-14',
          lapsesAt: '2027-04-29T00:00:00.000Z',
        },
      },
    ]);
    at('2027-04-29');
    expect(await standing(listing)).toBe('unpaid');
  });

  it('reminds a period still running a week before its moved lapse, saying until when the listing stays published', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();
    at('2027-04-01');
    await remind(false);
    at('2027-04-04');
    await remind();

    // Three days off: the lapse moves from 14 to 17 April, and the reminder from the 7th to the 10th.
    at('2027-04-09', '23:59:59');
    expect(await remind()).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-10');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    await harness.deliverOutbox();
    expect(await reminders()).toEqual([
      {
        reason:
          'The listing’s paid period ends on 2027-04-14 and nothing is paid after it. Fee collection was off for part of the month before it, so the listing stays published until 2027-04-17T00:00:00.000Z. Pay the next period to keep it published.',
        details: expect.objectContaining({
          endsOn: '2027-04-14',
          lapsesAt: '2027-04-17T00:00:00.000Z',
        }),
      },
    ]);
    at('2027-04-16', '23:59:59');
    expect(await standing(listing)).toBe('overdue');
    at('2027-04-17');
    expect(await standing(listing)).toBe('unpaid');
  });

  it('reminds nobody while collection is off, even a listing within a week of its lapse that was never reminded; once it resumes, it is reminded at once, with the moved instant', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();

    // No reminder ran in the week before the cover ends. Collection stops on
    // 10 April, with four days left: nothing can be paid, so nobody is told to pay.
    at('2027-04-10');
    expect(await remind(false)).toMatchObject({ examined: 0, affected: 0 });
    at('2027-04-12');
    expect(await remind(false)).toMatchObject({ examined: 0, affected: 0 });
    expect(await reminders()).toEqual([]);

    // On again on 13 April: three days off, so it lapses on 17 April, inside the week.
    at('2027-04-13');
    expect(await remind()).toMatchObject({ examined: 1, affected: 1 });
    await harness.deliverOutbox();
    expect(await reminders()).toEqual([
      {
        reason:
          'The listing’s paid period ends on 2027-04-14 and nothing is paid after it. Fee collection was off for part of the month before it, so the listing stays published until 2027-04-17T00:00:00.000Z. Pay the next period to keep it published.',
        details: expect.objectContaining({ lapsesAt: '2027-04-17T00:00:00.000Z' }) as unknown,
      },
    ]);
    at('2027-04-17');
    expect(await standing(listing)).toBe('unpaid');
  });

  /* ============================================================ the database */

  it('refuses, in the database, a fee-lapse withdrawal while time collection was off keeps the listing in standing, and allows it once that time has run', async () => {
    await firstFee();
    const { listing } = await paidAndPublished();
    at('2027-04-10');
    await lapse(false);
    at('2027-04-15', '12:00:00');
    await lapse();
    // Five and a half days off: it lapses at noon on 19 April.

    at('2027-04-19', '11:59:59');
    expect(await standing(listing)).toBe('overdue');
    await expect(lapseRaw(listing)).rejects.toMatchObject({
      driverError: expect.objectContaining({
        code: '23514',
        constraint: 'listings_fee_lapse_only_when_unpaid',
      }) as unknown,
    });
    expect(await listingRow(listing)).toMatchObject({ status: ListingStatus.Published });
    at('2027-04-19', '12:00:00');
    await lapseRaw(listing);
    expect(await listingRow(listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.FeeLapsed,
    });
  });

  it('reads the clock on its own: only time collection was on counts, a pause still open ends at the instant asked about, and a pause that begins once the clock has run out moves nothing', async () => {
    const reaches = async (from: string, due: string, asked: string): Promise<string> =>
      (
        await query<Array<{ reaches: Date }>>(
          `SELECT pmtp_fee_clock_reaches($1, $2, $3) AS reaches`,
          [from, due, asked],
        )
      )[0]!.reaches.toISOString();
    const iso = (date: string) => `${date}T00:00:00.000Z`;

    // Off from 3 to 5 April, and from 14 to 16 April, as the jobs record it.
    at('2027-04-03');
    await lapse(false);
    at('2027-04-05');
    await lapse();
    at('2027-04-14');
    await lapse(false);
    at('2027-04-16');
    await lapse();
    const asked = iso('2027-04-20');

    // Ten days from 1 April: two were off, so they run out on the 13th. The
    // second pause began after that, and moves nothing.
    expect(await reaches(iso('2027-04-01'), iso('2027-04-11'), asked)).toBe(iso('2027-04-13'));
    // A clock that started inside a pause runs from its end: due on the 6th, it runs out on the 7th.
    expect(await reaches(iso('2027-04-04'), iso('2027-04-06'), asked)).toBe(iso('2027-04-07'));
    // It runs out at the very instant the second pause begins: it ran out then, and stays run out.
    expect(await reaches(iso('2027-04-01'), iso('2027-04-12'), asked)).toBe(iso('2027-04-14'));
    // A second longer, and it is caught by the second pause: a second is left when it ends.
    expect(await reaches(iso('2027-04-01'), '2027-04-12T00:00:01.000Z', asked)).toBe(
      '2027-04-16T00:00:01.000Z',
    );

    // Off again from 20 April, and still off: the pause is taken to end at the instant asked about.
    at('2027-04-20');
    await lapse(false);
    expect(await reaches(iso('2027-04-18'), iso('2027-04-22'), iso('2027-04-25'))).toBe(
      iso('2027-04-27'),
    );
    expect(await reaches(iso('2027-04-18'), iso('2027-04-22'), iso('2027-04-26'))).toBe(
      iso('2027-04-28'),
    );

    // The subscriptions' dunning clock is the same clock, counted in days.
    const [dunning] = await query<Array<{ same: boolean }>>(
      `SELECT pmtp_dunning_clock_reaches($1, 10, $2)
                = pmtp_fee_clock_reaches($1, $1::timestamptz + interval '10 days', $2) AS same`,
      [iso('2027-04-01'), asked],
    );
    expect(dunning!.same).toBe(true);
  });

  it('opens one pause when the lapse, billing and reminder jobs see collection off at once, and closes it once when they see it back on, in rounds', async () => {
    for (let round = 0; round < 3; round += 1) {
      at(`2027-04-0${1 + round * 2}`);
      await Promise.all([lapse(false), bill(false), remind(false)]);
      expect(
        await count(`SELECT count(*)::int AS n FROM fee_collection_pauses WHERE ended_at IS NULL`),
      ).toBe(1);
      harness.clock.advanceSeconds(3600);
      await Promise.all([lapse(), bill(), remind()]);
      expect(
        await count(`SELECT count(*)::int AS n FROM fee_collection_pauses WHERE ended_at IS NULL`),
      ).toBe(0);
    }
    expect(await count(`SELECT count(*)::int AS n FROM fee_collection_pauses`)).toBe(3);
  });
});
