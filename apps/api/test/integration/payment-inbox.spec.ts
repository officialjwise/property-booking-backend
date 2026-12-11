import { randomUUID } from 'node:crypto';
import { ErrorCode, AuditAction } from '@officialjwise/property-booking-contracts';
import { PaymentInbox, SandboxPaymentGateway } from '../../src/modules/payments/public';
import { PaymentPollJob } from '../../src/modules/payments/application/payment-poll.job';
import {
  CompleteSandboxPaymentUseCase,
  ReceivePaymentEventUseCase,
} from '../../src/modules/bookings/application/payment.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  stayWorld,
  bookHold,
  holdStay,
  STAY_START,
  localDay,
  type StayWorld,
} from '../support/stay-flows';

describe('durable payment notifications (PAY-014 through PAY-022)', () => {
  let h: ApplicationHarness;
  let world: StayWorld;
  let inbox: PaymentInbox;
  let gateway: SandboxPaymentGateway;
  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    h = await bootApplication(STAY_START, { guestPayments: true });
    inbox = h.moduleRef.get(PaymentInbox);
    gateway = h.moduleRef.get(SandboxPaymentGateway);
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await truncateAll(h.dataSource);
    h.clock.set(STAY_START);
    world = await stayWorld(h);
  });
  async function booking() {
    const guest = await world.guest.subject();
    const held = await holdStay(h, guest, world.listingId, localDay(h, 10), localDay(h, 13));
    return bookHold(h, guest, held.id);
  }
  function body(
    reference: string,
    amountMinor: number,
    type = 'payment.succeeded',
    occurredAt = h.clock.now(),
  ) {
    return Buffer.from(
      JSON.stringify(
        {
          id: 'evt_' + randomUUID(),
          type,
          providerReference: reference,
          amount: { amountMinor, currency: 'GHS' },
          occurredAt: occurredAt.toISOString(),
        },
        null,
        2,
      ) + '\n',
    );
  }
  const accept = (raw: Buffer) => inbox.accept(raw, gateway.sign(raw));
  const query = <T>(sql: string, args: unknown[] = []) => h.dataSource.query<T[]>(sql, args);

  it('INV-B2: invalid, missing and expired signatures raise audit events before parsing or persistence', async () => {
    const raw = Buffer.from('malformed');
    const signature = gateway.sign(raw);
    h.clock.advanceSeconds(301);
    for (const invalid of [undefined, 'invalid', signature]) {
      await expect(inbox.accept(raw, invalid)).rejects.toMatchObject({
        code: ErrorCode.WEBHOOK_SIGNATURE_INVALID,
      });
    }
    expect(
      await query('SELECT metadata FROM audit_events WHERE action=$1', [
        AuditAction.PaymentSignatureRejected,
      ]),
    ).toEqual([{ metadata: {} }, { metadata: {} }, { metadata: {} }]);
    expect(await query('SELECT id FROM payment_deliveries')).toEqual([]);
    expect(await query('SELECT id FROM payment_events')).toEqual([]);
    expect(await query("SELECT id FROM outbox_events WHERE event_type='payment.received'")).toEqual(
      [],
    );
  });

  it('refuses malformed, extended and duplicate-key signed bodies before retaining bytes (PAY-002, PAY-016)', async () => {
    const valid = body('sbx_fixture', 100).toString();
    for (const text of [
      '{',
      valid.replace('"id":', '"extra":"forbidden", "id":'),
      valid.replace('"id":', '"id":"shadowed", "id":'),
      valid.replace('"amountMinor": 100', '"amountMinor": 100.0000000000000001'),
    ]) {
      await expect(accept(Buffer.from(text))).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    expect(await query('SELECT id FROM payment_inbox')).toEqual([]);
    expect(await query('SELECT id FROM payment_deliveries')).toEqual([]);
  });

  it('rolls back every inbox write if the outbox insert fails, then accepts a retry', async () => {
    const raw = body('sbx_atomic', 100);
    await h.dataSource.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT test_payment_publish_failure CHECK (event_type <> 'payment.received') NOT VALID",
    );
    try {
      await expect(accept(raw)).rejects.toThrow(/test_payment_publish_failure/);
      expect(await query('SELECT id FROM payment_inbox')).toEqual([]);
      expect(await query('SELECT id FROM payment_deliveries')).toEqual([]);
    } finally {
      await h.dataSource.query(
        'ALTER TABLE outbox_events DROP CONSTRAINT test_payment_publish_failure',
      );
    }
    expect(await accept(raw)).toMatchObject({ duplicate: false });
  });

  it('INV-B3: six concurrent deliveries retain exact bytes, enqueue once and confirm once even on worker replay', async () => {
    const { booking: stay, intent } = await booking();
    const raw = body(intent!.providerReference, Number(intent!.amountMinor));
    const receipts = await Promise.all(Array.from({ length: 6 }, () => accept(raw)));
    expect(receipts.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(new Set(receipts.map((r) => r.inboxId)).size).toBe(1);
    const deliveries = await query<{ raw_body: Buffer; signature: string; received_at: Date }>(
      'SELECT raw_body,signature,received_at FROM payment_deliveries',
    );
    expect(deliveries).toHaveLength(6);
    for (const row of deliveries)
      expect(row).toEqual({
        raw_body: raw,
        signature: gateway.sign(raw),
        received_at: h.clock.now(),
      });
    expect(
      await query("SELECT payload FROM outbox_events WHERE event_type='payment.received'"),
    ).toEqual([{ payload: { inboxId: receipts[0]!.inboxId } }]);
    expect(await query('SELECT status FROM bookings WHERE id=$1', [stay.id])).toEqual([
      { status: 'pending_payment' },
    ]);
    await h.deliverOutbox();
    const processor = h.moduleRef.get(ReceivePaymentEventUseCase);
    expect(await processor.processInbox(receipts[0]!.inboxId)).toMatchObject({
      duplicate: true,
      outcome: 'confirmed',
    });
    expect(await query('SELECT status, version FROM bookings WHERE id=$1', [stay.id])).toEqual([
      { status: 'confirmed', version: 2 },
    ]);
    expect(await query('SELECT outcome FROM payment_events')).toEqual([{ outcome: 'confirmed' }]);
    expect(await query("SELECT id FROM booking_events WHERE type='confirmed'")).toHaveLength(1);
  });

  it('INV-B4: a delayed processing event cannot overwrite a newer failure and an older capture reaches finance', async () => {
    const { booking: stay, intent } = await booking();
    const older = h.clock.now();
    h.clock.advanceSeconds(5);
    const receive = async (type: string, at: Date) => {
      await accept(body(intent!.providerReference, Number(intent!.amountMinor), type, at));
      await h.deliverOutbox();
    };
    await receive('payment.failed', h.clock.now());
    await receive('payment.processing', older);
    await receive('payment.succeeded', older);
    expect(
      await query('SELECT status,payment_state,version FROM bookings WHERE id=$1', [stay.id]),
    ).toEqual([{ status: 'pending_payment', payment_state: 'failed', version: 2 }]);
    expect(await query('SELECT status FROM payment_intents')).toEqual([{ status: 'failed' }]);
    expect(await query('SELECT reason FROM reconciliation_items')).toEqual([
      { reason: 'older_capture' },
    ]);
    await receive('payment.succeeded', h.clock.now());
    expect(await query('SELECT status FROM payment_intents')).toEqual([{ status: 'succeeded' }]);
  });

  it('records an unmatched signed delivery once in the finance queue (PAY-020)', async () => {
    const raw = body('unknown_sandbox_reference', 234);
    await accept(raw);
    await accept(raw);
    await h.deliverOutbox();
    expect(
      await query(`SELECT r.reason,r.booking_id,r.amount_minor,e.outcome FROM reconciliation_items r
      JOIN payment_events e ON e.id=r.payment_event_id`),
    ).toEqual([
      {
        reason: 'unmatched_payment',
        booking_id: null,
        amount_minor: '234',
        outcome: 'reconciliation',
      },
    ]);
  });

  it('polls a missed capture while the hold is live and confirms it once (PAY-022)', async () => {
    const { booking: stay, intent } = await booking();
    const checkout = h.moduleRef.get(CompleteSandboxPaymentUseCase);
    await checkout.execute(await world.guest.subject(), intent!.providerReference, 'timeout');
    const poll = h.moduleRef.get(PaymentPollJob);
    expect(await poll.run()).toMatchObject({ outcome: 'succeeded', affected: 1 });
    await h.deliverOutbox();
    expect(await poll.run()).toMatchObject({ outcome: 'succeeded', affected: 0 });
    expect(await query('SELECT status,version FROM bookings WHERE id=$1', [stay.id])).toEqual([
      { status: 'confirmed', version: 2 },
    ]);
    expect(await query('SELECT outcome FROM payment_events')).toEqual([{ outcome: 'confirmed' }]);
    expect(await query('SELECT id FROM reconciliation_items')).toEqual([]);
  });

  it('recovers an undelivered sandbox capture by polling, including after a hold expires (PAY-013, PAY-019, PAY-022, INV-B5)', async () => {
    const { booking: stay, intent } = await booking();
    const checkout = h.moduleRef.get(CompleteSandboxPaymentUseCase);
    expect(
      await checkout.execute(await world.guest.subject(), intent!.providerReference, 'timeout'),
    ).toMatchObject({ outcome: 'pending' });
    expect(await query('SELECT id FROM payment_inbox')).toHaveLength(0);
    h.clock.advanceMinutes(16);
    const poll = h.moduleRef.get(PaymentPollJob);
    expect(await poll.run()).toMatchObject({ outcome: 'succeeded', affected: 1 });
    expect(await poll.run()).toMatchObject({ outcome: 'succeeded', affected: 0 });
    await h.deliverOutbox();
    expect(await query('SELECT status FROM bookings WHERE id=$1', [stay.id])).toEqual([
      { status: 'cancelled_by_platform' },
    ]);
    expect(await query('SELECT status FROM payment_intents')).toEqual([{ status: 'expired' }]);
    expect(await query('SELECT reason FROM reconciliation_items')).toEqual([
      { reason: 'payment_after_hold_ended' },
    ]);
    expect(
      h.mail.messagesTo(world.guest.email).filter((msg) => msg.template === 'late_booking_payment'),
    ).toHaveLength(1);
  });
});
