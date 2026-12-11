import {
  ErrorCode,
  LedgerPostingKind,
  RefundStatus,
} from '@officialjwise/property-booking-contracts';
import { presentBooking, presentReceipt } from '../../src/modules/bookings/api/presenters';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
  GetCancellationTermsUseCase,
} from '../../src/modules/bookings/application/booking-changes.use-cases';
import {
  GetBookingUseCase,
  GetReceiptUseCase,
} from '../../src/modules/bookings/application/booking.use-cases';
import { Refunds } from '../../src/modules/bookings/application/refunds';
import { ReverseLedgerPostingUseCase } from '../../src/modules/ledger/application/finance.use-cases';
import { PaymentPollJob } from '../../src/modules/payments/application/payment-poll.job';
import type { UserSubject } from '../../src/modules/authorization/public';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  CLEANING,
  NIGHTLY,
  STAY_START,
  confirmedStay,
  financeOf,
  localDay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';

const ghs = (amountMinor: number) => ({ amountMinor, currency: 'GHS' });

/**
 * Phase 7 slice 4b: a booking's money is read from the ledger (PAY-056),
 * with a refund owed shown apart from one returned (PAY-034). Every case
 * makes the ledger and the booking row disagree, by reversing a posting
 * the row knows nothing of, and shows the view, the receipt, the cancellation
 * terms and the amendment all following the ledger.
 */
describe('booking figures from the ledger (PAY-056, PAY-034)', () => {
  let h: ApplicationHarness;
  let world: StayWorld;
  let guest: UserSubject;
  const total = 3 * NIGHTLY + CLEANING; // 145,000

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    h = await bootApplication(STAY_START, { guestPayments: true });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await truncateAll(h.dataSource);
    h.clock.set(STAY_START);
    world = await stayWorld(h);
    guest = await world.guest.subject();
  });

  const use = <T>(type: new (...args: never[]) => T): T => h.moduleRef.get(type);

  const stay = (arrivalDay: number) =>
    confirmedStay(h, guest, world.listingId, localDay(h, arrivalDay), localDay(h, arrivalDay + 3));

  const view = async (bookingId: string) =>
    presentBooking(await use(GetBookingUseCase).execute(guest, bookingId)).payment;
  const cancellation = async (bookingId: string) => {
    const shown = presentBooking(
      await use(GetBookingUseCase).execute(guest, bookingId),
    ).cancellation;
    return { refund: shown?.refund, refundStatus: shown?.refundStatus };
  };
  const receipt = async (bookingId: string) =>
    presentReceipt(await use(GetReceiptUseCase).execute(guest, bookingId));

  async function postingOf(bookingId: string, kind: LedgerPostingKind): Promise<string> {
    const [row] = await h.dataSource.query<Array<{ id: string }>>(
      'SELECT id FROM ledger_postings WHERE booking_id = $1 AND kind = $2',
      [bookingId, kind],
    );
    return row!.id;
  }

  async function reverse(bookingId: string, kind: LedgerPostingKind): Promise<void> {
    const finance = await (await financeOf(h)).subject();
    await use(ReverseLedgerPostingUseCase).execute(
      finance,
      await postingOf(bookingId, kind),
      'A correction in a test.',
    );
  }

  async function settleRefunds(): Promise<void> {
    await use(Refunds).submitDue();
    await use(PaymentPollJob).run();
    await h.deliverOutbox();
  }

  it('shows a refund owed as pending, and as refunded only once the provider settles it (PAY-034)', async () => {
    const record = await stay(5);
    expect(await view(record.booking.id)).toMatchObject({
      paid: ghs(total),
      refunded: ghs(0),
      refundPending: ghs(0),
    });

    await use(CancelBookingUseCase).execute(guest, record.booking.id, {
      expectedVersion: 2,
      reason: 'Plans changed.',
    });
    const owed = { paid: ghs(total), refunded: ghs(0), refundPending: ghs(total / 2) };
    expect(await view(record.booking.id)).toMatchObject(owed);
    expect(await cancellation(record.booking.id)).toEqual({
      refund: ghs(total / 2),
      refundStatus: RefundStatus.Requested,
    });
    expect(await receipt(record.booking.id)).toMatchObject(owed);
    // The row still says what phase 6 wrote: given back at the moment it was decided.
    const [row] = await h.dataSource.query<Array<{ refunded: string }>>(
      'SELECT refunded_minor::text AS refunded FROM bookings WHERE id = $1',
      [record.booking.id],
    );
    expect(row!.refunded).toBe(String(total / 2));

    await settleRefunds();
    const settled = { paid: ghs(total), refunded: ghs(total / 2), refundPending: ghs(0) };
    expect(await view(record.booking.id)).toMatchObject(settled);
    expect(await receipt(record.booking.id)).toMatchObject(settled);
    expect(await cancellation(record.booking.id)).toEqual({
      refund: ghs(total / 2),
      refundStatus: RefundStatus.Settled,
    });

    // Finance reverses the settlement: the money is owed again, not given back.
    await reverse(record.booking.id, LedgerPostingKind.RefundSettled);
    expect(await view(record.booking.id)).toMatchObject(owed);
  });

  it('reads what was paid from the ledger, not the booking row (PAY-056)', async () => {
    const record = await stay(20);
    expect(await view(record.booking.id)).toMatchObject({ paid: ghs(total) });
    const terms = await use(GetCancellationTermsUseCase).execute(guest, record.booking.id);
    expect(terms.terms).toMatchObject({ refundBaseMinor: total, refundableMinor: total });

    // Finance reverses the capture on the ledger. The booking row still says it was paid
    // in full; every figure follows the ledger, which now holds nothing for it.
    await reverse(record.booking.id, LedgerPostingKind.PaymentCaptured);
    const [row] = await h.dataSource.query<Array<{ paid: string }>>(
      'SELECT paid_minor::text AS paid FROM bookings WHERE id = $1',
      [record.booking.id],
    );
    expect(row!.paid).toBe(String(total));
    expect(await view(record.booking.id)).toMatchObject({ paid: ghs(0) });
    expect(await receipt(record.booking.id)).toMatchObject({ paid: ghs(0) });
    const after = await use(GetCancellationTermsUseCase).execute(guest, record.booking.id);
    expect(after.terms).toMatchObject({ refundBaseMinor: 0, refundableMinor: 0 });

    // An amendment to dates that cost the same now needs money the ledger does not hold.
    await expect(
      use(AmendBookingUseCase).execute(guest, record.booking.id, {
        expectedVersion: 2,
        arrival: localDay(h, 21) as never,
        departure: localDay(h, 24) as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AMENDMENT_REQUIRES_PAYMENT });
  });

  it('counts a refund owed against what an amendment can draw on before it is settled (PAY-056)', async () => {
    const record = await stay(20);
    // Two nights instead of three, a fortnight and more out: one night owed back in full.
    const shorter = await use(AmendBookingUseCase).execute(guest, record.booking.id, {
      expectedVersion: 2,
      arrival: localDay(h, 20) as never,
      departure: localDay(h, 22) as never,
    });
    expect(shorter.figures).toEqual({
      paidMinor: total,
      refundOwedMinor: NIGHTLY,
      refundSettledMinor: 0,
    });
    expect(presentBooking(shorter).payment).toMatchObject({
      refunded: ghs(0),
      refundPending: ghs(NIGHTLY),
    });
    // Back to three nights costs more than what remains, though nothing has been returned yet.
    await expect(
      use(AmendBookingUseCase).execute(guest, record.booking.id, {
        expectedVersion: 3,
        arrival: localDay(h, 20) as never,
        departure: localDay(h, 23) as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AMENDMENT_REQUIRES_PAYMENT });
    // Cancelling refunds what is left, not what was paid: never more than was captured.
    const cancelled = await use(CancelBookingUseCase).execute(guest, record.booking.id, {
      expectedVersion: 3,
      reason: 'Plans changed.',
    });
    expect(cancelled.figures).toEqual({
      paidMinor: total,
      refundOwedMinor: total,
      refundSettledMinor: 0,
    });
  });
});
