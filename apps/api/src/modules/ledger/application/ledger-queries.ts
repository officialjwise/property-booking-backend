import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  LedgerAccountType,
  LedgerDetailValue,
  LedgerPostingKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { LedgerPostingEntity } from '../infrastructure/ledger.entities';

/** What the platform earns: the postings that credit its revenue (ANL-010). */
const REVENUE_KINDS: readonly LedgerPostingKind[] = [
  'listing_fee_paid',
  'subscription_paid',
  'advertising_billed',
];

export interface TrialBalanceLine {
  readonly accountType: LedgerAccountType;
  readonly debits: bigint;
  readonly credits: bigint;
}

export interface TrialBalanceCurrency {
  readonly currency: string;
  readonly lines: readonly TrialBalanceLine[];
  readonly totalDebits: bigint;
  readonly totalCredits: bigint;
}

export interface TrialBalance {
  readonly asOf: Date;
  readonly postingCount: number;
  readonly currencies: readonly TrialBalanceCurrency[];
}

export interface PostingLine {
  readonly accountType: LedgerAccountType;
  readonly organizationId: string | null;
  readonly currency: string;
  /** Positive for a debit, negative for a credit. */
  readonly amountMinor: number;
}

export interface PostingDetail {
  readonly posting: LedgerPostingEntity;
  readonly lines: readonly PostingLine[];
  readonly reversedByPostingId: string | null;
}

/** A posting the trial balance job found wanting. */
export interface PostingDefect {
  readonly postingId: string;
  readonly currency: string;
  readonly declaredLines: number;
  readonly foundLines: number;
  readonly total: bigint;
}

/**
 * What the ledger says of one booking's money, in its currency (PAY-056).
 * A reversal counts against the kind of posting it reverses.
 */
export interface BookingFigures {
  /** Verified captures for the booking. */
  readonly paidMinor: number;
  /** Every refund owed to the guest, settled or not. */
  readonly refundOwedMinor: number;
  /** Refunds the provider verified it returned. */
  readonly refundSettledMinor: number;
}

/**
 * PAY-056, PAY-034: a booking's paid, owed-back and given-back figures,
 * summed from its postings' lines. Captures are what the provider clearing
 * account was debited for the booking; refunds owed and settled are what
 * the refunds payable account was credited and debited.
 */
export async function bookingFigures(
  manager: EntityManager,
  bookingId: string,
  currency: string,
): Promise<BookingFigures> {
  const [row] = await manager.query<
    Array<{ paid: string; refund_owed: string; refund_settled: string }>
  >(
    `SELECT coalesce(sum(l.amount_minor) FILTER (
              WHERE a.type = 'provider_clearing' AND coalesce(o.kind, p.kind) = 'payment_captured'
            ), 0)::text AS paid,
            coalesce(-sum(l.amount_minor) FILTER (
              WHERE a.type = 'refunds_payable' AND coalesce(o.kind, p.kind) = 'refund_owed'
            ), 0)::text AS refund_owed,
            coalesce(sum(l.amount_minor) FILTER (
              WHERE a.type = 'refunds_payable' AND coalesce(o.kind, p.kind) = 'refund_settled'
            ), 0)::text AS refund_settled
       FROM ledger_postings p
       JOIN ledger_lines l ON l.posting_id = p.id
       JOIN ledger_accounts a ON a.id = l.account_id
       LEFT JOIN ledger_postings o ON o.id = p.reverses_posting_id
      WHERE p.booking_id = $1 AND l.currency = $2`,
    [bookingId, currency],
  );
  return {
    paidMinor: Number(row?.paid ?? '0'),
    refundOwedMinor: Number(row?.refund_owed ?? '0'),
    refundSettledMinor: Number(row?.refund_settled ?? '0'),
  };
}

/** A currency whose whole ledger does not sum to zero. */
export interface CurrencyDefect {
  readonly currency: string;
  readonly total: bigint;
}

/**
 * Reads the ledger. Every figure is summed from postings, never kept as a
 * running total anywhere, so a figure is always the ledger's own (PAY-056).
 */
@Injectable()
export class LedgerQueries {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * PAY-031: every posting effective at or before `asOf`, summed by currency
   * and account type. Supplier liability is one line, the control account
   * over every organization's statement.
   */
  async trialBalance(asOf: Date, manager?: EntityManager): Promise<TrialBalance> {
    const runner = manager ?? this.dataSource.manager;
    const rows = await runner.query<
      Array<{ currency: string; type: LedgerAccountType; debits: string; credits: string }>
    >(
      `SELECT l.currency, a.type,
              coalesce(sum(l.amount_minor) FILTER (WHERE l.amount_minor > 0), 0)::text AS debits,
              coalesce(-sum(l.amount_minor) FILTER (WHERE l.amount_minor < 0), 0)::text AS credits
         FROM ledger_lines l
         JOIN ledger_postings p ON p.id = l.posting_id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE p.effective_at <= $1
        GROUP BY l.currency, a.type
        ORDER BY l.currency, a.type`,
      [asOf],
    );
    const counted = await runner.query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM ledger_postings WHERE effective_at <= $1`,
      [asOf],
    );
    const byCurrency = new Map<string, TrialBalanceLine[]>();
    for (const row of rows) {
      const lines = byCurrency.get(row.currency) ?? [];
      lines.push({
        accountType: row.type,
        debits: BigInt(row.debits),
        credits: BigInt(row.credits),
      });
      byCurrency.set(row.currency, lines);
    }
    return {
      asOf,
      postingCount: Number(counted[0]?.count ?? '0'),
      currencies: [...byCurrency.entries()].map(([currency, lines]) => ({
        currency,
        lines,
        totalDebits: lines.reduce((sum, line) => sum + line.debits, 0n),
        totalCredits: lines.reduce((sum, line) => sum + line.credits, 0n),
      })),
    };
  }

  /**
   * Every posting whose lines do not sum to zero or are not the lines it
   * declared. The database refuses both at commit, so a row here means its
   * guard was removed or bypassed: the job that finds one raises an alert.
   */
  async postingDefects(limit = 100): Promise<PostingDefect[]> {
    const rows = await this.dataSource.query<
      Array<{ id: string; currency: string; line_count: number; found: string; total: string }>
    >(
      `SELECT p.id, p.currency, p.line_count, count(l.id)::text AS found,
              coalesce(sum(l.amount_minor), 0)::text AS total
         FROM ledger_postings p
         LEFT JOIN ledger_lines l ON l.posting_id = p.id
        GROUP BY p.id, p.currency, p.line_count
       HAVING count(l.id) <> p.line_count OR coalesce(sum(l.amount_minor), 0) <> 0
        ORDER BY p.id
        LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      postingId: row.id,
      currency: row.currency,
      declaredLines: Number(row.line_count),
      foundLines: Number(row.found),
      total: BigInt(row.total),
    }));
  }

  /** Every currency whose lines, all of them, do not sum to zero. */
  async currencyDefects(): Promise<CurrencyDefect[]> {
    const rows = await this.dataSource.query<Array<{ currency: string; total: string }>>(
      `SELECT currency, sum(amount_minor)::text AS total
         FROM ledger_lines
        GROUP BY currency
       HAVING sum(amount_minor) <> 0
        ORDER BY currency`,
    );
    return rows.map((row) => ({ currency: row.currency, total: BigInt(row.total) }));
  }

  /**
   * ANL-009, ANL-010: the platform's revenue from listing fees,
   * subscriptions and advertising in `[from, until)`, by currency and kind.
   * Net: what the platform revenue account was credited less what it was
   * debited, so a reversal counts against the kind of posting it reverses,
   * and a chargeback lowers the period it takes effect in. One row per
   * currency and kind; nothing is ever summed across currencies.
   */
  async platformRevenue(
    from: Date,
    until: Date,
    manager?: EntityManager,
  ): Promise<Array<{ currency: string; kind: LedgerPostingKind; amountMinor: bigint }>> {
    const runner = manager ?? this.dataSource.manager;
    const rows = await runner.query<
      Array<{ currency: string; kind: LedgerPostingKind; amount_minor: string }>
    >(
      `SELECT p.currency, coalesce(o.kind, p.kind) AS kind, (-sum(l.amount_minor))::text AS amount_minor
         FROM ledger_postings p
         JOIN ledger_lines l ON l.posting_id = p.id
         JOIN ledger_accounts a ON a.id = l.account_id AND a.type = 'platform_revenue'
         LEFT JOIN ledger_postings o ON o.id = p.reverses_posting_id
        WHERE p.effective_at >= $1 AND p.effective_at < $2
          AND coalesce(o.kind, p.kind) = ANY($3::text[])
        GROUP BY p.currency, coalesce(o.kind, p.kind)
        ORDER BY p.currency, coalesce(o.kind, p.kind)`,
      [from, until, REVENUE_KINDS],
    );
    return rows.map((row) => ({
      currency: row.currency,
      kind: row.kind,
      amountMinor: BigInt(row.amount_minor),
    }));
  }

  async postingCount(): Promise<number> {
    const rows = await this.dataSource.query<Array<{ count: string }>>(
      `SELECT count(*)::text AS count FROM ledger_postings`,
    );
    return Number(rows[0]?.count ?? '0');
  }

  /** Postings with their lines and what reversed them, in the order given. */
  async details(
    postings: readonly LedgerPostingEntity[],
    manager?: EntityManager,
  ): Promise<PostingDetail[]> {
    if (postings.length === 0) {
      return [];
    }
    const runner = manager ?? this.dataSource.manager;
    const ids = postings.map((posting) => posting.id);
    const lines = await runner.query<
      Array<{
        posting_id: string;
        type: LedgerAccountType;
        organization_id: string | null;
        currency: string;
        amount_minor: string;
      }>
    >(
      `SELECT l.posting_id, a.type, a.organization_id, l.currency, l.amount_minor
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.posting_id = ANY ($1::uuid[])
        ORDER BY l.posting_id, l.amount_minor DESC, a.type, a.organization_id`,
      [ids],
    );
    const reversals = await runner.query<Array<{ id: string; reverses_posting_id: string }>>(
      `SELECT id, reverses_posting_id FROM ledger_postings WHERE reverses_posting_id = ANY ($1::uuid[])`,
      [ids],
    );
    const reversedBy = new Map(reversals.map((row) => [row.reverses_posting_id, row.id]));
    const linesOf = new Map<string, PostingLine[]>();
    for (const line of lines) {
      const list = linesOf.get(line.posting_id) ?? [];
      list.push({
        accountType: line.type,
        organizationId: line.organization_id,
        currency: line.currency,
        amountMinor: Number(line.amount_minor),
      });
      linesOf.set(line.posting_id, list);
    }
    return postings.map((posting) => ({
      posting,
      lines: linesOf.get(posting.id) ?? [],
      reversedByPostingId: reversedBy.get(posting.id) ?? null,
    }));
  }

  /** The posting of `kind` that `source` caused, if it posted: at most one, by the ledger's key. */
  async bySource(
    source: { readonly type: string; readonly id: string },
    kind: LedgerPostingKind,
    manager?: EntityManager,
  ): Promise<PostingDetail | null> {
    const runner = manager ?? this.dataSource.manager;
    const posting = await runner
      .getRepository(LedgerPostingEntity)
      .findOne({ where: { sourceType: source.type, sourceId: source.id, kind } });
    if (!posting) {
      return null;
    }
    const [detail] = await this.details([posting], runner);
    return detail ?? null;
  }

  async detail(postingId: string, manager?: EntityManager): Promise<PostingDetail | null> {
    const runner = manager ?? this.dataSource.manager;
    const posting = await runner
      .getRepository(LedgerPostingEntity)
      .findOne({ where: { id: postingId } });
    if (!posting) {
      return null;
    }
    const [detail] = await this.details([posting], runner);
    return detail ?? null;
  }
}

/** A posting's details as the contract types them: flat values only. */
export function detailValues(details: Record<string, unknown>): Record<string, LedgerDetailValue> {
  const out: Record<string, LedgerDetailValue> = {};
  for (const [key, value] of Object.entries(details)) {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    } else {
      out[key] = JSON.stringify(value);
    }
  }
  return out;
}
