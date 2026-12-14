import {
  LedgerAccountType,
  LedgerPostingKind,
  type LedgerDetailValue,
} from '@officialjwise/property-booking-contracts';

/**
 * The double-entry model (ADR-0004, PAY-024 to PAY-029).
 *
 * A posting is one movement of money: two or more lines in one currency
 * whose amounts sum to zero. A debit is a positive amount and a credit a
 * negative one, so "debits equal credits" is "the lines sum to zero", and
 * the whole ledger sums to zero in every currency. Nothing here is the
 * guarantee: the database refuses a posting that does not balance, and
 * refuses any change to one once written. This module checks first so a
 * mistake is reported as a mistake rather than as a refused commit.
 */

/** The account types that belong to one organization, and name it. */
type OrganizationAccountType =
  typeof LedgerAccountType.SupplierLiability | typeof LedgerAccountType.OrganizationReceivable;

/** A platform account: one per type and currency. */
export interface PlatformAccount {
  readonly type: Exclude<LedgerAccountType, OrganizationAccountType>;
}

/** What the platform owes one organization: one per organization and currency. */
export interface SupplierAccount {
  readonly type: typeof LedgerAccountType.SupplierLiability;
  readonly organizationId: string;
}

/**
 * What one organization owes the platform for services billed and not yet
 * paid (ADS-017): one per organization and currency. Never money held.
 */
export interface ReceivableAccount {
  readonly type: typeof LedgerAccountType.OrganizationReceivable;
  readonly organizationId: string;
}

export type AccountRef = PlatformAccount | SupplierAccount | ReceivableAccount;

export function platformAccount(type: PlatformAccount['type']): PlatformAccount {
  return { type };
}

export function supplierAccount(organizationId: string): SupplierAccount {
  return { type: LedgerAccountType.SupplierLiability, organizationId };
}

export function receivableAccount(organizationId: string): ReceivableAccount {
  return { type: LedgerAccountType.OrganizationReceivable, organizationId };
}

export function accountKey(account: AccountRef): string {
  return 'organizationId' in account ? `${account.type}:${account.organizationId}` : account.type;
}

export interface LineDraft {
  readonly account: AccountRef;
  /** Minor units. Positive is a debit, negative a credit; never zero. */
  readonly amountMinor: number;
}

export function debit(account: AccountRef, amountMinor: number): LineDraft {
  return { account, amountMinor };
}

export function credit(account: AccountRef, amountMinor: number): LineDraft {
  return { account, amountMinor: -amountMinor };
}

/** What caused a posting: a verified provider event, or an audited internal decision. */
export interface PostingSource {
  readonly type: string;
  readonly id: string;
}

export interface PostingDraft {
  readonly kind: LedgerPostingKind;
  /** ISO 4217. Every line is in it: a posting never crosses currencies (PAY-029). */
  readonly currency: string;
  /**
   * Unique across the ledger, so the same originating event never posts
   * twice, however often it is delivered or retried (PAY-028).
   */
  readonly idempotencyKey: string;
  readonly source: PostingSource;
  readonly bookingId?: string | null;
  /** The provider's own reference for money it moved: what reconciliation matches on. */
  readonly externalReference?: string | null;
  /** In words: why this money moved. */
  readonly reason: string;
  /** When the money moved: the provider's instant, or the decision's. The trial balance's date. */
  readonly effectiveAt: Date;
  /** The person whose audited decision this is; absent for a provider event or the system. */
  readonly recordedBy?: string | null;
  /** Set only on a reversal: the posting it compensates (PAY-026). */
  readonly reversesPostingId?: string | null;
  /** Anything a reader needs to explain the amounts, such as the terms a commission used. Flat. */
  readonly details?: Readonly<Record<string, LedgerDetailValue>>;
  readonly lines: readonly LineDraft[];
}

export const MAX_LINES = 50;

/** The largest amount one line carries: the bound every money column in the schema uses. */
export const MAX_LINE_MINOR = 9_000_000_000_000_000;

/**
 * Lines that move nothing are dropped, and lines on the same account are
 * added together, so a posting built from a formula reads as the movements
 * it made. The order of first appearance is kept.
 */
export function consolidate(lines: readonly LineDraft[]): LineDraft[] {
  const byAccount = new Map<string, { account: AccountRef; amount: bigint }>();
  for (const line of lines) {
    const key = accountKey(line.account);
    const entry = byAccount.get(key) ?? { account: line.account, amount: 0n };
    entry.amount += BigInt(line.amountMinor);
    byAccount.set(key, entry);
  }
  return [...byAccount.values()]
    .filter((entry) => entry.amount !== 0n)
    .map((entry) => ({ account: entry.account, amountMinor: Number(entry.amount) }));
}

/** Every reason this draft is not a posting. Empty when it is one. */
export function postingProblems(draft: PostingDraft): string[] {
  const problems: string[] = [];
  if (!/^[A-Z]{3}$/.test(draft.currency)) {
    problems.push(`currency ${draft.currency} is not an ISO 4217 code`);
  }
  if (draft.idempotencyKey.length < 8 || draft.idempotencyKey.length > 300) {
    problems.push('the idempotency key is 8 to 300 characters');
  }
  if (draft.reason.trim().length === 0 || draft.reason.length > 500) {
    problems.push('the reason is 1 to 500 characters');
  }
  if (Number.isNaN(draft.effectiveAt.getTime())) {
    problems.push('the effective instant is not a date');
  }
  if (draft.lines.length < 2 || draft.lines.length > MAX_LINES) {
    problems.push(`a posting has 2 to ${MAX_LINES} lines, not ${draft.lines.length}`);
  }
  let total = 0n;
  for (const [index, line] of draft.lines.entries()) {
    if (!Number.isSafeInteger(line.amountMinor) || line.amountMinor === 0) {
      problems.push(`line ${index} moves ${line.amountMinor}: an amount is a non-zero integer`);
      continue;
    }
    if (Math.abs(line.amountMinor) > MAX_LINE_MINOR) {
      problems.push(`line ${index} is beyond the largest amount a line carries`);
    }
    total += BigInt(line.amountMinor);
  }
  if (total !== 0n) {
    problems.push(`debits and credits differ by ${total}`);
  }
  if ((draft.kind === LedgerPostingKind.Reversal) !== Boolean(draft.reversesPostingId)) {
    problems.push('a reversal, and only a reversal, names the posting it reverses');
  }
  return problems;
}

/** A posting's lines with every amount negated: what a reversal posts (PAY-026). */
export function negated(lines: readonly LineDraft[]): LineDraft[] {
  return lines.map((line) => ({ account: line.account, amountMinor: -line.amountMinor }));
}
