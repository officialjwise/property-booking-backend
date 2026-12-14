import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  LedgerAccountType,
  LedgerPostingKind,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { convertMinor, type ExactRate } from '../domain/conversion';
import {
  accountKey,
  consolidate,
  negated,
  postingProblems,
  type AccountRef,
  type LineDraft,
  type PostingDraft,
} from '../domain/posting';
import { LedgerConversionEntity, LedgerPostingEntity } from '../infrastructure/ledger.entities';

export interface PostingResult {
  readonly postingId: string;
  /** True when the idempotency key had posted already: nothing new was written. */
  readonly duplicate: boolean;
}

export interface ConversionDraft {
  readonly account: AccountRef;
  readonly fromCurrency: string;
  readonly fromAmountMinor: number;
  readonly toCurrency: string;
  readonly rate: ExactRate;
  readonly rateQuotedAt: Date;
  readonly rateSource: string;
  readonly reason: string;
  readonly recordedBy: string | null;
  /** Unique per conversion: the conversion's own id, or the event that caused it. */
  readonly idempotencyKey: string;
  readonly requestDigest: string;
}

export interface ConversionResult {
  readonly conversionId: string;
  readonly fromPostingId: string;
  readonly toPostingId: string;
  readonly toAmountMinor: number;
  readonly duplicate: boolean;
}

interface StoredLine {
  readonly type: LedgerAccountType;
  readonly organization_id: string | null;
  readonly amount_minor: string;
}

/**
 * Writes the ledger (ADR-0004). The only way anything in the platform moves
 * money in its books, and it only ever adds: a posting is never changed, and
 * a correction is a reversal that names what it corrects (PAY-024, PAY-026).
 *
 * The database is the guarantee. It refuses a posting whose lines do not
 * balance, an update or a delete, a line in another currency than its
 * posting, and a second posting under one idempotency key. This class
 * checks first so that a mistake reads as one, and makes a repeated posting
 * return the first rather than fail (PAY-028).
 *
 * Every method takes the caller's `EntityManager`: a posting commits with
 * the change that caused it, or not at all.
 */
@Injectable()
export class Ledger {
  private readonly logger = new Logger(Ledger.name);

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async post(manager: EntityManager, draft: PostingDraft): Promise<PostingResult> {
    const lines = consolidate(draft.lines);
    const problems = postingProblems({ ...draft, lines });
    if (problems.length > 0) {
      this.logger.error(`Refused a ${draft.kind} posting: ${problems.join('; ')}`);
      throw new AppError(ErrorCode.LEDGER_IMBALANCE, 'The ledger refused a posting.', {
        context: { kind: draft.kind, problems },
      });
    }
    const earlier = await this.postingIdForKey(manager, draft.idempotencyKey);
    if (earlier !== null) {
      return this.repeated(manager, earlier, draft, lines);
    }
    await this.ensureCurrency(manager, draft.currency);
    const accountIds = await this.accountIds(
      manager,
      draft.currency,
      lines.map((line) => line.account),
    );
    const id = randomUUID();
    const inserted = await manager.query<Array<{ id: string }>>(
      `INSERT INTO ledger_postings
         (id, kind, currency, idempotency_key, source_type, source_id, booking_id,
          external_reference, reverses_posting_id, reason, details, line_count,
          effective_at, recorded_at, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        id,
        draft.kind,
        draft.currency,
        draft.idempotencyKey,
        draft.source.type,
        draft.source.id,
        draft.bookingId ?? null,
        draft.externalReference ?? null,
        draft.reversesPostingId ?? null,
        draft.reason,
        JSON.stringify(draft.details ?? {}),
        lines.length,
        draft.effectiveAt,
        this.clock.now(),
        draft.recordedBy ?? null,
      ],
    );
    if (inserted.length === 0) {
      // Another transaction posted this key first and has committed.
      const winner = await this.postingIdForKey(manager, draft.idempotencyKey);
      if (winner === null) {
        throw new AppError(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'This movement of money was already recorded under another key.',
        );
      }
      return this.repeated(manager, winner, draft, lines);
    }
    await manager.query(
      `INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
       SELECT line.id, $1, line.account_id, $2, line.amount_minor
         FROM unnest($3::uuid[], $4::uuid[], $5::bigint[]) AS line (id, account_id, amount_minor)`,
      [
        id,
        draft.currency,
        lines.map(() => randomUUID()),
        lines.map((line) => accountIds.get(accountKey(line.account))),
        lines.map((line) => String(line.amountMinor)),
      ],
    );
    return { postingId: id, duplicate: false };
  }

  /**
   * PAY-026: compensates a posting with one that moves every amount back,
   * effective now, naming the original and saying why. A posting is reversed
   * at most once; reversing it again returns the first reversal.
   */
  async reverse(
    manager: EntityManager,
    postingId: string,
    reason: string,
    recordedBy: string | null,
  ): Promise<PostingResult> {
    const original = await manager
      .getRepository(LedgerPostingEntity)
      .findOneOrFail({ where: { id: postingId } });
    const lines = await this.linesOf(manager, postingId);
    return this.post(manager, {
      kind: LedgerPostingKind.Reversal,
      currency: original.currency,
      idempotencyKey: `reversal:${postingId}`,
      source: { type: 'ledger_posting', id: postingId },
      bookingId: original.bookingId,
      externalReference: original.externalReference,
      reason,
      effectiveAt: this.clock.now(),
      recordedBy,
      reversesPostingId: postingId,
      details: { reversedKind: original.kind },
      lines: negated(lines),
    });
  }

  /**
   * PAY-029: moves an amount held in one account from one currency into
   * another. Two postings, each balanced in its own currency through the
   * conversion account, and a row tying them to the rate and when it was
   * quoted. The amount moves toward zero in the old currency, whichever side
   * the account's balance is on, and no further than the balance.
   */
  async convert(manager: EntityManager, draft: ConversionDraft): Promise<ConversionResult> {
    const earlierOut = await this.postingIdForKey(manager, `${draft.idempotencyKey}:from`);
    const earlier =
      earlierOut === null
        ? null
        : await manager
            .getRepository(LedgerConversionEntity)
            .findOne({ where: { fromPostingId: earlierOut } });
    if (earlier) {
      if (earlier.requestDigest !== draft.requestDigest) {
        throw new AppError(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'The conversion key was used for a different request.',
        );
      }
      return {
        conversionId: earlier.id,
        fromPostingId: earlier.fromPostingId,
        toPostingId: earlier.toPostingId,
        toAmountMinor: Number(earlier.toAmountMinor),
        duplicate: true,
      };
    }
    const from = await this.exponent(manager, draft.fromCurrency);
    const to = await this.exponent(manager, draft.toCurrency);
    const balance = await this.balanceOf(manager, draft.account, draft.fromCurrency);
    if (balance === 0n || BigInt(draft.fromAmountMinor) > (balance < 0n ? -balance : balance)) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'The account does not hold that much in that currency.',
        {
          details: [
            {
              field: 'from.amountMinor',
              rule: 'withinBalance',
              message: 'from.amountMinor is more than the account holds in that currency',
            },
          ],
        },
      );
    }
    const toAmountMinor = convertMinor(draft.fromAmountMinor, draft.rate, from, to);
    if (toAmountMinor <= 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The conversion comes to nothing.', {
        details: [
          { field: 'rate', rule: 'positiveResult', message: 'the converted amount rounds to zero' },
        ],
      });
    }
    // +1 when the account carries a debit balance, -1 for a credit one.
    const sign = balance > 0n ? 1 : -1;
    const conversion = { type: LedgerAccountType.CurrencyConversion } as const;
    const common = {
      kind: LedgerPostingKind.CurrencyConversion,
      reason: draft.reason,
      effectiveAt: this.clock.now(),
      recordedBy: draft.recordedBy,
      details: {
        rate: draft.rate.text,
        rateQuotedAt: draft.rateQuotedAt.toISOString(),
        rateSource: draft.rateSource,
      },
    };
    const conversionId = randomUUID();
    const out = await this.post(manager, {
      ...common,
      currency: draft.fromCurrency,
      idempotencyKey: `${draft.idempotencyKey}:from`,
      source: { type: 'currency_conversion_from', id: conversionId },
      lines: [
        { account: draft.account, amountMinor: -sign * draft.fromAmountMinor },
        { account: conversion, amountMinor: sign * draft.fromAmountMinor },
      ],
    });
    const into = await this.post(manager, {
      ...common,
      currency: draft.toCurrency,
      idempotencyKey: `${draft.idempotencyKey}:to`,
      source: { type: 'currency_conversion_to', id: conversionId },
      lines: [
        { account: draft.account, amountMinor: sign * toAmountMinor },
        { account: conversion, amountMinor: -sign * toAmountMinor },
      ],
    });
    await manager.getRepository(LedgerConversionEntity).insert({
      id: conversionId,
      fromPostingId: out.postingId,
      toPostingId: into.postingId,
      requestDigest: draft.requestDigest,
      fromCurrency: draft.fromCurrency,
      toCurrency: draft.toCurrency,
      fromAmountMinor: String(draft.fromAmountMinor),
      toAmountMinor: String(toAmountMinor),
      rate: draft.rate.text,
      rateQuotedAt: draft.rateQuotedAt,
      rateSource: draft.rateSource,
      recordedAt: this.clock.now(),
    });
    return {
      conversionId,
      fromPostingId: out.postingId,
      toPostingId: into.postingId,
      toAmountMinor,
      duplicate: false,
    };
  }

  /** A posting's lines, as the drafts that made them. */
  async linesOf(manager: EntityManager, postingId: string): Promise<LineDraft[]> {
    const rows = await manager.query<StoredLine[]>(
      `SELECT a.type, a.organization_id, l.amount_minor
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.posting_id = $1
        ORDER BY l.amount_minor DESC, a.type, a.organization_id`,
      [postingId],
    );
    return rows.map((row) => ({
      account: toAccountRef(row.type, row.organization_id),
      amountMinor: Number(row.amount_minor),
    }));
  }

  /** The currency's minor-unit exponent, from the ledger's own table (PAY-030). */
  async exponent(manager: EntityManager, currency: string): Promise<number> {
    const rows = await manager.query<Array<{ minor_unit_exponent: number }>>(
      `SELECT minor_unit_exponent FROM currencies WHERE code = $1`,
      [currency],
    );
    const row = rows[0];
    if (!row) {
      throw unknownCurrency(currency);
    }
    return Number(row.minor_unit_exponent);
  }

  private async ensureCurrency(manager: EntityManager, currency: string): Promise<void> {
    await this.exponent(manager, currency);
  }

  /** Debits less credits on one account, in one currency, over everything posted. */
  private async balanceOf(
    manager: EntityManager,
    account: AccountRef,
    currency: string,
  ): Promise<bigint> {
    const organizationId = 'organizationId' in account ? account.organizationId : null;
    const rows = await manager.query<Array<{ balance: string }>>(
      `SELECT coalesce(sum(l.amount_minor), 0)::text AS balance
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id AND a.currency = l.currency
        WHERE a.type = $1 AND a.currency = $2 AND a.organization_id IS NOT DISTINCT FROM $3`,
      [account.type, currency, organizationId],
    );
    return BigInt(rows[0]?.balance ?? '0');
  }

  private async postingIdForKey(manager: EntityManager, key: string): Promise<string | null> {
    const rows = await manager.query<Array<{ id: string }>>(
      `SELECT id FROM ledger_postings WHERE idempotency_key = $1`,
      [key],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * The same key, posted before: the earlier posting stands. A key that
   * comes back with different amounts is a defect, never a second posting,
   * and is refused loudly rather than ignored.
   */
  private async repeated(
    manager: EntityManager,
    postingId: string,
    draft: PostingDraft,
    lines: readonly LineDraft[],
  ): Promise<PostingResult> {
    const stored = await manager
      .getRepository(LedgerPostingEntity)
      .findOneOrFail({ where: { id: postingId } });
    const storedLines = await this.linesOf(manager, postingId);
    if (
      stored.kind !== draft.kind ||
      stored.currency !== draft.currency ||
      stored.sourceType !== draft.source.type ||
      stored.sourceId !== draft.source.id ||
      stored.bookingId !== (draft.bookingId ?? null) ||
      fingerprint(storedLines) !== fingerprint(lines)
    ) {
      this.logger.error('A ledger replay conflicted with the recorded movement.');
      throw new AppError(
        ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
        'The posting key was already used for a different movement of money.',
        { context: { postingId, kind: draft.kind } },
      );
    }
    return { postingId, duplicate: true };
  }

  /** The id of each account, made the first time it is used. */
  private async accountIds(
    manager: EntityManager,
    currency: string,
    accounts: readonly AccountRef[],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const account of accounts) {
      const key = accountKey(account);
      if (!ids.has(key)) {
        ids.set(key, await this.accountId(manager, currency, account));
      }
    }
    return ids;
  }

  private async accountId(
    manager: EntityManager,
    currency: string,
    account: AccountRef,
  ): Promise<string> {
    const organizationId = 'organizationId' in account ? account.organizationId : null;
    const find = async (): Promise<string | null> => {
      const rows = await manager.query<Array<{ id: string }>>(
        organizationId === null
          ? `SELECT id FROM ledger_accounts
              WHERE type = $1 AND currency = $2 AND organization_id IS NULL`
          : `SELECT id FROM ledger_accounts
              WHERE type = $1 AND currency = $2 AND organization_id = $3`,
        organizationId === null
          ? [account.type, currency]
          : [account.type, currency, organizationId],
      );
      return rows[0]?.id ?? null;
    };
    const existing = await find();
    if (existing !== null) {
      return existing;
    }
    const inserted = await manager.query<Array<{ id: string }>>(
      `INSERT INTO ledger_accounts (id, type, currency, organization_id, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [randomUUID(), account.type, currency, organizationId, this.clock.now()],
    );
    const made = inserted[0]?.id ?? (await find());
    if (made === null || made === undefined) {
      throw new Error(`Ledger account ${accountKey(account)} ${currency} could not be made`);
    }
    return made;
  }
}

export function toAccountRef(type: LedgerAccountType, organizationId: string | null): AccountRef {
  if (
    type === LedgerAccountType.SupplierLiability ||
    type === LedgerAccountType.OrganizationReceivable
  ) {
    if (organizationId === null) {
      throw new Error(`A ${type} account names its organization`);
    }
    return { type, organizationId };
  }
  return { type };
}

export function unknownCurrency(currency: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
    details: [
      {
        field: 'currency',
        rule: 'knownCurrency',
        message: `${currency} is not a currency the ledger keeps`,
      },
    ],
  });
}

function fingerprint(lines: readonly LineDraft[]): string {
  return [...consolidate(lines)]
    .map((line) => `${accountKey(line.account)}=${line.amountMinor}`)
    .sort()
    .join('|');
}
