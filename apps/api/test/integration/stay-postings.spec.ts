import { randomUUID } from 'node:crypto';
import {
  FinanceAlertKind,
  PayoutSchedule,
  TaxBase,
  TaxMode,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import { vi } from 'vitest';
import {
  CompleteSandboxPaymentUseCase,
  ReceivePaymentEventUseCase,
} from '../../src/modules/bookings/application/payment.use-cases';
import { Ledger, type PostingDraft } from '../../src/modules/ledger/public';
import { RevokeMandateUseCase } from '../../src/modules/mandates/application/mandate.use-cases';
import { SetCommercialTermsUseCase } from '../../src/modules/organizations/application/commercial-terms/commercial-terms.use-cases';
import { PaymentInbox, SandboxPaymentGateway } from '../../src/modules/payments/public';
import { CreateTaxRuleUseCase } from '../../src/modules/rates/application/tax-rule.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import type { Person } from '../support/organization-flows';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  bookHold,
  financeOf,
  holdStay,
  localDay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

interface LineRow {
  kind: string;
  source_id: string;
  booking_id: string | null;
  account: string;
  organization_id: string | null;
  amount_minor: string;
}

/**
 * Slice 3 of phase 7: a verified capture and the commission confirmation
 * earns, each posted once per provider event, in the transaction that
 * applies the event (PAY-028, PAY-038, INV-B6, INV-B8). Real PostgreSQL.
 */
describe('capture and commission postings (PAY-028, PAY-038, INV-B8)', () => {
  let h: ApplicationHarness;
  let world: StayWorld;
  let inbox: PaymentInbox;
  let gateway: SandboxPaymentGateway;
  let processor: ReceivePaymentEventUseCase;
  let finance: Person | null;

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    h = await bootApplication(STAY_START, { guestPayments: true });
    inbox = h.moduleRef.get(PaymentInbox);
    gateway = h.moduleRef.get(SandboxPaymentGateway);
    processor = h.moduleRef.get(ReceivePaymentEventUseCase);
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await truncateAll(h.dataSource);
    h.clock.set(STAY_START);
    world = await stayWorld(h);
    finance = null;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const query = <T>(sql: string, args: unknown[] = []) => h.dataSource.query<T[]>(sql, args);

  /** Finance staff, made once per test: a second sign-up under the same address is refused. */
  async function financeSubject() {
    finance ??= await financeOf(h);
    return finance.subject();
  }

  async function setPlatformRate(rateBasisPoints: number) {
    return h.moduleRef
      .get(SetCommercialTermsUseCase)
      .execute(await financeSubject(), world.agency, {
        commissionRateBasisPoints: rateBasisPoints,
        payoutSchedule: PayoutSchedule.Monthly,
      });
  }

  /** 2.5% added on accommodation and charges, and 15% VAT inside the accommodation. */
  async function ghanaTaxes() {
    const finance = await financeSubject();
    const create = h.moduleRef.get(CreateTaxRuleUseCase);
    const from = asIsoDate(localDay(h, 0));
    h.clock.advanceSeconds(1);
    await create.execute(finance, {
      countryCode: 'GH',
      name: 'VAT',
      basisPoints: 1500,
      mode: TaxMode.Inclusive,
      base: TaxBase.Accommodation,
      activeFrom: from,
      activeUntil: null,
    });
    h.clock.advanceSeconds(1);
    await create.execute(finance, {
      countryCode: 'GH',
      name: 'Tourism levy',
      basisPoints: 250,
      mode: TaxMode.Additive,
      base: TaxBase.AccommodationAndCharges,
      activeFrom: from,
      activeUntil: null,
    });
  }

  /** A three-night stay awaiting payment. */
  async function pendingStay(arrivalDay = 10) {
    const guest = await world.guest.subject();
    const held = await holdStay(
      h,
      guest,
      world.listingId,
      localDay(h, arrivalDay),
      localDay(h, arrivalDay + 3),
    );
    return bookHold(h, guest, held.id);
  }

  function signed(
    reference: string,
    amountMinor: number,
    type = 'payment.succeeded',
    occurredAt = h.clock.now(),
  ) {
    const raw = Buffer.from(
      JSON.stringify({
        id: 'evt_' + randomUUID(),
        type,
        providerReference: reference,
        amount: { amountMinor, currency: 'GHS' },
        occurredAt: occurredAt.toISOString(),
      }) + '\n',
    );
    return { raw, signature: gateway.sign(raw) };
  }

  async function deliver(reference: string, amountMinor: number, type = 'payment.succeeded') {
    const { raw, signature } = signed(reference, amountMinor, type);
    const accepted = await inbox.accept(raw, signature);
    return processor.processInbox(accepted.inboxId);
  }

  function lines(kind?: string): Promise<LineRow[]> {
    return query<LineRow>(
      `SELECT p.kind, p.source_id, p.booking_id, a.type AS account, a.organization_id,
              l.amount_minor::text AS amount_minor
         FROM ledger_lines l
         JOIN ledger_postings p ON p.id = l.posting_id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE ($1::text IS NULL OR p.kind = $1::text)
        ORDER BY p.recorded_at, p.kind, l.amount_minor DESC`,
      [kind ?? null],
    );
  }

  async function postingCounts(): Promise<Record<string, number>> {
    const rows = await query<{ kind: string; count: number }>(
      'SELECT kind, count(*)::int AS count FROM ledger_postings GROUP BY kind ORDER BY kind',
    );
    return Object.fromEntries(rows.map((row) => [row.kind, row.count]));
  }

  async function ledgerTotals() {
    return query<{ currency: string; total: string }>(
      'SELECT currency, sum(amount_minor)::text AS total FROM ledger_lines GROUP BY currency',
    );
  }

  it('posts the capture and earns out the prepayment three ways, odd amounts exact, tax uncommissioned', async () => {
    await setPlatformRate(1000);
    await ghanaTaxes();
    const { booking, intent } = await pendingStay();
    const accommodation = 3 * NIGHTLY;
    const levy = 3_625; // 2.5% of 145,000
    const vat = 17_609; // 135,000 × 15 / 115 = 17,608.7, inside the accommodation
    const total = accommodation + CLEANING + levy;
    expect(Number(booking.totalMinor)).toBe(total);

    expect(await deliver(intent!.providerReference, total)).toMatchObject({ outcome: 'confirmed' });

    const base = total - levy - vat; // 127,391: odd
    // 10% is 12,739.1, 2.5% is 3,184.775, the rest 111,467.125: the leftover
    // unit goes to the largest dropped fraction, the agency's.
    const [platform, agency, host] = [12_739, 3_185, 111_467];
    expect(platform + agency + host).toBe(base);
    expect(await lines('payment_captured')).toEqual([
      expect.objectContaining({ account: 'provider_clearing', amount_minor: String(total) }),
      expect.objectContaining({
        account: 'guest_prepayment_liability',
        amount_minor: String(-total),
        booking_id: booking.id,
      }),
    ]);
    const commission = await lines('commission_accrued');
    expect(
      commission.map((line) => [line.account, line.organization_id, Number(line.amount_minor)]),
    ).toEqual([
      ['guest_prepayment_liability', null, total],
      ['supplier_liability', world.agency, -agency],
      ['platform_revenue', null, -platform],
      ['tax_collected', null, -(levy + vat)],
      ['supplier_liability', world.ownerOrganization, -host],
    ]);
    expect(commission.reduce((sum, line) => sum + Number(line.amount_minor), 0)).toBe(0);
    const [details] = await query<{ details: Record<string, unknown> }>(
      "SELECT details FROM ledger_postings WHERE kind='commission_accrued'",
    );
    expect(details!.details).toMatchObject({
      termsVersion: 1,
      platformRateBasisPoints: 1000,
      mandateId: world.mandateId,
      mandateVersion: 1,
      agencyRateBasisPoints: 250,
      baseMinor: base,
      taxMinor: levy + vat,
    });
    // The capture is still owed to the guest until earned out: now it is, to the penny.
    expect(
      await query(
        `SELECT coalesce(sum(l.amount_minor),0)::text AS balance FROM ledger_lines l
           JOIN ledger_accounts a ON a.id=l.account_id WHERE a.type='guest_prepayment_liability'`,
      ),
    ).toEqual([{ balance: '0' }]);
    expect(await ledgerTotals()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('posts one capture and one commission under concurrent replay and repeated delivery (PAY-028, INV-B8)', async () => {
    await setPlatformRate(1000);
    const { booking, intent } = await pendingStay();
    const total = Number(booking.totalMinor);
    const { raw, signature } = signed(intent!.providerReference, total);
    const accepted = await Promise.all(
      Array.from({ length: 4 }, () => inbox.accept(raw, signature)),
    );
    const inboxId = accepted[0]!.inboxId;
    const receipts = await Promise.all(
      Array.from({ length: 6 }, () => processor.processInbox(inboxId)),
    );
    expect(receipts.filter((receipt) => !receipt.duplicate)).toHaveLength(1);
    expect(receipts.every((receipt) => receipt.outcome === 'confirmed')).toBe(true);
    // The outbox delivers the same notification once more, and a worker replays it.
    await h.deliverOutbox();
    expect(await processor.processInbox(inboxId)).toMatchObject({ duplicate: true });

    expect(await postingCounts()).toEqual({ commission_accrued: 1, payment_captured: 1 });
    const sources = await query<{ source_id: string }>(
      'SELECT DISTINCT source_id FROM ledger_postings',
    );
    expect(sources).toHaveLength(1);
    expect(await query('SELECT outcome FROM payment_events')).toEqual([{ outcome: 'confirmed' }]);
    expect(await ledgerTotals()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('posts once when the same capture draft races into the ledger from callers that are not serializable', async () => {
    const ledger = h.moduleRef.get(Ledger);
    const draft = (): PostingDraft => ({
      kind: 'payment_captured',
      currency: 'GHS',
      idempotencyKey: 'payment_captured:sandbox:evt_race',
      source: { type: 'payment_event', id: 'sandbox:evt_race' },
      reason: 'A capture delivered to five workers at once.',
      effectiveAt: h.clock.now(),
      lines: [
        { account: { type: 'provider_clearing' }, amountMinor: 1001 },
        { account: { type: 'guest_prepayment_liability' }, amountMinor: -1001 },
      ],
    });
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        // READ COMMITTED: no isolation-level conflict to lean on, only the database's uniqueness.
        h.dataSource.transaction('READ COMMITTED', (manager) => ledger.post(manager, draft())),
      ),
    );
    const posted = results.filter(
      (result) => result.status === 'fulfilled' && !result.value.duplicate,
    );
    expect(posted).toHaveLength(1);
    expect(await postingCounts()).toEqual({ payment_captured: 1 });
  });

  it('rolls back the capture with the confirmation when the commission fails, and posts both on retry', async () => {
    await setPlatformRate(1000);
    const { booking, intent } = await pendingStay();
    const total = Number(booking.totalMinor);
    const { raw, signature } = signed(intent!.providerReference, total);
    const { inboxId } = await inbox.accept(raw, signature);
    const ledger = h.moduleRef.get(Ledger);
    const post = ledger.post.bind(ledger);
    let captures = 0;
    const spy = vi.spyOn(ledger, 'post').mockImplementation(async (manager, draft) => {
      const result = await post(manager, draft);
      if (draft.kind === 'payment_captured') {
        captures += 1;
      }
      if (draft.kind === 'commission_accrued') {
        throw new Error('injected after the commission was written');
      }
      return result;
    });

    await expect(processor.processInbox(inboxId)).rejects.toThrow(/injected/);
    expect(captures).toBe(1); // the capture was written, inside the transaction that failed
    expect(await query('SELECT id FROM ledger_postings')).toEqual([]);
    expect(await query('SELECT id FROM ledger_lines')).toEqual([]);
    expect(await query('SELECT id FROM payment_events')).toEqual([]);
    expect(
      await query('SELECT status, payment_state FROM bookings WHERE id=$1', [booking.id]),
    ).toEqual([{ status: 'pending_payment', payment_state: 'awaiting_payment' }]);

    spy.mockRestore();
    expect(await processor.processInbox(inboxId)).toMatchObject({
      outcome: 'confirmed',
      duplicate: false,
    });
    expect(await postingCounts()).toEqual({ commission_accrued: 1, payment_captured: 1 });
    expect(await ledgerTotals()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('settles under the terms in force at the capture, not those set after it (PAY-038, ORG-023)', async () => {
    await setPlatformRate(1000);
    const { booking, intent } = await pendingStay();
    const total = Number(booking.totalMinor);
    // The provider captured now; the notification is processed after new terms take effect.
    const { raw, signature } = signed(intent!.providerReference, total);
    const { inboxId } = await inbox.accept(raw, signature);
    h.clock.advanceSeconds(60);
    await setPlatformRate(2000);
    await processor.processInbox(inboxId);

    const [first] = await query<{ details: Record<string, unknown> }>(
      "SELECT details FROM ledger_postings WHERE kind='commission_accrued'",
    );
    expect(first!.details).toMatchObject({ termsVersion: 1, platformRateBasisPoints: 1000 });
    const platformLine = (await lines('commission_accrued')).find(
      (line) => line.account === 'platform_revenue',
    );
    expect(Number(platformLine!.amount_minor)).toBe(-Math.floor(total / 10));

    // A stay paid now settles under version 2.
    const later = await pendingStay(20);
    await deliver(later.intent!.providerReference, Number(later.booking.totalMinor));
    // Both postings can carry one recorded_at: it comes from the fixed clock,
    // which nothing advances between them. Ties broke either way, and the
    // test passed or failed at random (phase 7 slice 7). The tie-break is the
    // stay each posting is for, in the order the stays were made, a minute
    // apart: the first stay's commission, then the later one's.
    const versions = await query<{ version: number; rate: number }>(
      `SELECT (p.details->>'termsVersion')::int AS version,
              (p.details->>'platformRateBasisPoints')::int AS rate
         FROM ledger_postings p JOIN bookings b ON b.id = p.booking_id
        WHERE p.kind = 'commission_accrued'
        ORDER BY p.recorded_at, b.created_at, b.id`,
    );
    expect(versions).toEqual([
      { version: 1, rate: 1000 },
      { version: 2, rate: 2000 },
    ]);
  });

  it('pays the agency under the mandate version in force at the capture after the owner revokes it (ORG-023)', async () => {
    const { booking, intent } = await pendingStay();
    const total = Number(booking.totalMinor);
    const { raw, signature } = signed(intent!.providerReference, total);
    const { inboxId } = await inbox.accept(raw, signature);
    h.clock.advanceSeconds(60);
    await h.moduleRef
      .get(RevokeMandateUseCase)
      .execute(await world.owner.subject(), world.mandateId, 'The owner is selling up.');
    expect(await processor.processInbox(inboxId)).toMatchObject({ outcome: 'confirmed' });

    const [posting] = await query<{ details: Record<string, unknown> }>(
      "SELECT details FROM ledger_postings WHERE kind='commission_accrued'",
    );
    expect(posting!.details).toMatchObject({
      mandateId: world.mandateId,
      mandateVersion: 1,
      agencyRateBasisPoints: 250,
      termsId: null,
      platformRateBasisPoints: 0,
    });
    const agencyLine = (await lines('commission_accrued')).find(
      (line) => line.organization_id === world.agency,
    );
    expect(Number(agencyLine!.amount_minor)).toBe(-Math.floor((total * 250) / 10_000));
  });

  it('posts a capture but earns nothing for a late, unmatched or mismatched payment; failure and processing post nothing', async () => {
    await setPlatformRate(1000);
    const late = await pendingStay(10);
    const short = await pendingStay(30);
    const pending = await pendingStay(40);
    expect(await deliver('sbx_nobody_knows', 12_345)).toMatchObject({ outcome: 'reconciliation' });
    expect(
      await deliver(short.intent!.providerReference, Number(short.booking.totalMinor) - 1),
    ).toMatchObject({ outcome: 'reconciliation' });
    for (const type of ['payment.processing', 'payment.failed']) {
      expect(
        await deliver(pending.intent!.providerReference, Number(pending.booking.totalMinor), type),
      ).toMatchObject({ outcome: 'recorded' });
    }
    // Last, a day on, when the first stay's hold has long lapsed.
    h.clock.advanceSeconds(24 * 60 * 60);
    expect(
      await deliver(late.intent!.providerReference, Number(late.booking.totalMinor)),
    ).toMatchObject({ outcome: 'reconciliation' });

    expect(await postingCounts()).toEqual({ payment_captured: 3 });
    const captured = await query<{ booking_id: string | null; amount: string }>(
      `SELECT p.booking_id, l.amount_minor::text AS amount FROM ledger_postings p
         JOIN ledger_lines l ON l.posting_id=p.id
         JOIN ledger_accounts a ON a.id=l.account_id
        WHERE a.type='provider_clearing' ORDER BY p.recorded_at, p.id`,
    );
    expect(captured).toEqual(
      expect.arrayContaining([
        { booking_id: late.booking.id, amount: late.booking.totalMinor },
        { booking_id: null, amount: '12345' },
        { booking_id: short.booking.id, amount: String(Number(short.booking.totalMinor) - 1) },
      ]),
    );
    // Every capture is still owed to a guest: nothing was earned.
    expect(
      await query(
        `SELECT coalesce(sum(l.amount_minor),0)::text AS balance FROM ledger_lines l
           JOIN ledger_accounts a ON a.id=l.account_id WHERE a.type='provider_clearing'`,
      ),
    ).toEqual([
      {
        balance: String(
          Number(late.booking.totalMinor) + 12_345 + Number(short.booking.totalMinor) - 1,
        ),
      },
    ]);
    expect(await ledgerTotals()).toEqual([{ currency: 'GHS', total: '0' }]);
  });

  it('confirms the stay but leaves the prepayment owed and alerts finance when the terms cannot be applied', async () => {
    // 99% to the platform and 2.5% to the agency take more than the whole.
    await setPlatformRate(9900);
    const { booking, intent } = await pendingStay();
    expect(
      await h.moduleRef
        .get(CompleteSandboxPaymentUseCase)
        .execute(await world.guest.subject(), intent!.providerReference, 'succeeded'),
    ).toMatchObject({ outcome: 'confirmed' });

    expect(await postingCounts()).toEqual({ payment_captured: 1 });
    const alerts = await query<{ kind: string; subject_id: string }>(
      'SELECT kind, subject_id FROM finance_alerts',
    );
    expect(alerts).toEqual([
      { kind: FinanceAlertKind.CommissionUnresolved, subject_id: booking.id },
    ]);
    expect(await query('SELECT status FROM bookings WHERE id=$1', [booking.id])).toEqual([
      { status: 'confirmed' },
    ]);
  });
});
