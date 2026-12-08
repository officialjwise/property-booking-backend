import { LedgerAccountType, LedgerPostingKind } from '@officialjwise/property-booking-contracts';
import {
  consolidate,
  credit,
  debit,
  negated,
  platformAccount,
  postingProblems,
  supplierAccount,
  type PostingDraft,
} from './posting';

const CLEARING = platformAccount(LedgerAccountType.ProviderClearing);
const PREPAYMENT = platformAccount(LedgerAccountType.GuestPrepaymentLiability);
const HOST = supplierAccount('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

function draft(overrides: Partial<PostingDraft> = {}): PostingDraft {
  return {
    kind: LedgerPostingKind.PaymentCaptured,
    currency: 'GHS',
    idempotencyKey: 'payment:evt_0001',
    source: { type: 'payment_event', id: 'evt_0001' },
    reason: 'A guest paid for a stay',
    effectiveAt: new Date('2027-03-01T09:00:00.000Z'),
    lines: [debit(CLEARING, 1_000_00), credit(PREPAYMENT, 1_000_00)],
    ...overrides,
  };
}

/** PAY-025, PAY-026, PAY-028: a posting balances, in one currency, and names what it corrects. */
describe('posting balance validation (PAY-025)', () => {
  it('accepts a posting whose debits equal its credits', () => {
    expect(postingProblems(draft())).toEqual([]);
  });

  it('refuses a posting whose debits and credits differ, and says by how much', () => {
    const problems = postingProblems(
      draft({ lines: [debit(CLEARING, 1_000_00), credit(PREPAYMENT, 999_99)] }),
    );
    expect(problems).toEqual(['debits and credits differ by 1']);
  });

  it('refuses a single line, a zero line, a fraction and an amount past the bound', () => {
    expect(postingProblems(draft({ lines: [debit(CLEARING, 0)] }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/2 to 50 lines/)]),
    );
    expect(
      postingProblems(draft({ lines: [debit(CLEARING, 10.5), credit(PREPAYMENT, 10.5)] })),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/non-zero integer/)]));
    expect(
      postingProblems(
        draft({ lines: [debit(CLEARING, 9_000_000_000_000_001), credit(PREPAYMENT, 1)] }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/largest amount/)]));
  });

  it('refuses what is not a currency, a key or a reason', () => {
    const problems = postingProblems(
      draft({ currency: 'ghs', idempotencyKey: 'short', reason: ' ' }),
    );
    expect(problems).toHaveLength(3);
  });

  it('names what a reversal corrects, and only a reversal names one (PAY-026)', () => {
    expect(postingProblems(draft({ kind: LedgerPostingKind.Reversal }))).toEqual([
      'a reversal, and only a reversal, names the posting it reverses',
    ]);
    expect(
      postingProblems(draft({ reversesPostingId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })),
    ).toEqual(['a reversal, and only a reversal, names the posting it reverses']);
    expect(
      postingProblems(
        draft({
          kind: LedgerPostingKind.Reversal,
          reversesPostingId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        }),
      ),
    ).toEqual([]);
  });

  it('adds lines on one account together and drops what moves nothing, keeping their order', () => {
    expect(
      consolidate([
        debit(CLEARING, 100),
        credit(HOST, 60),
        credit(HOST, 40),
        debit(PREPAYMENT, 5),
        credit(PREPAYMENT, 5),
      ]),
    ).toEqual([debit(CLEARING, 100), credit(HOST, 100)]);
  });

  it('reverses a posting by negating every line, which balances whenever the original did', () => {
    const lines = [debit(CLEARING, 1_000_00), credit(PREPAYMENT, 1_000_00)];
    expect(negated(lines)).toEqual([credit(CLEARING, 1_000_00), debit(PREPAYMENT, 1_000_00)]);
    expect(
      postingProblems(
        draft({
          kind: LedgerPostingKind.Reversal,
          reversesPostingId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          lines: negated(lines),
        }),
      ),
    ).toEqual([]);
  });
});
