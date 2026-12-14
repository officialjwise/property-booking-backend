import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  LedgerAccountType,
  type CursorPage,
  type CursorPageQuery,
  type LedgerPostingKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry, runWithConflictRetry } from '@/common/database/transaction';
import { canonicalDigest } from '@/common/idempotency/idempotency.service';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { parseRate } from '../domain/conversion';
import type { AccountRef } from '../domain/posting';
import {
  FinanceAlertEntity,
  LedgerConversionEntity,
  LedgerPostingEntity,
} from '../infrastructure/ledger.entities';
import { Ledger, toAccountRef, unknownCurrency } from './ledger';
import { LedgerQueries, type PostingDetail, type TrialBalance } from './ledger-queries';

const SETTING = { type: 'platform_setting' } as const;

/** `GET /admin/trial-balance` (PAY-031). */
@Injectable()
export class GetTrialBalanceUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly queries: LedgerQueries,
  ) {}

  async execute(subject: UserSubject, asOf: Date | undefined): Promise<TrialBalance> {
    this.authorization.ensure(subject, Action.LedgerRead, SETTING);
    return this.queries.trialBalance(asOf ?? this.clock.now());
  }
}

export interface PostingFilter {
  readonly bookingId?: string;
  readonly kind?: LedgerPostingKind;
  readonly externalReference?: string;
}

/** `GET /admin/ledger-postings`: newest recorded first. */
@Injectable()
export class ListLedgerPostingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly queries: LedgerQueries,
  ) {}

  async execute(
    subject: UserSubject,
    filter: PostingFilter,
    query: CursorPageQuery,
  ): Promise<CursorPage<PostingDetail>> {
    this.authorization.ensure(subject, Action.LedgerRead, SETTING);
    const builder = this.dataSource
      .getRepository(LedgerPostingEntity)
      .createQueryBuilder('posting')
      .where('TRUE');
    if (filter.bookingId !== undefined) {
      builder.andWhere('posting.bookingId = :bookingId', { bookingId: filter.bookingId });
    }
    if (filter.kind !== undefined) {
      builder.andWhere('posting.kind = :kind', { kind: filter.kind });
    }
    if (filter.externalReference !== undefined) {
      builder.andWhere('posting.externalReference = :reference', {
        reference: filter.externalReference,
      });
    }
    const rows = await keysetPage(builder, 'posting', 'recordedAt', query).getMany();
    const limit = pageLimit(query);
    const page = toCursorPage(
      rows,
      limit,
      (row) => ({ at: row.recordedAt, id: row.id }),
      (row) => row,
    );
    return { items: await this.queries.details(page.items), pageInfo: page.pageInfo };
  }
}

/** `GET /admin/ledger-postings/{postingId}`. */
@Injectable()
export class GetLedgerPostingUseCase {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly queries: LedgerQueries,
  ) {}

  async execute(subject: UserSubject, postingId: string): Promise<PostingDetail> {
    this.authorization.ensure(subject, Action.LedgerRead, SETTING);
    const detail = await this.queries.detail(postingId);
    if (!detail) {
      throw notFound('Ledger posting');
    }
    return detail;
  }
}

/**
 * `POST /admin/ledger-postings/{postingId}/reversals` (PAY-026): a finance
 * operator compensates a posting, with a reason, under a fresh
 * re-authentication. The original stays exactly as it was; the reversal
 * names it, moves every amount back, and is audited.
 */
@Injectable()
export class ReverseLedgerPostingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly ledger: Ledger,
    private readonly queries: LedgerQueries,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, postingId: string, reason: string): Promise<PostingDetail> {
    this.authorization.ensure(subject, Action.LedgerAdjust, SETTING);
    const reversalId = await runWithConflictRetry(this.dataSource, async (manager) => {
      const postings = manager.getRepository(LedgerPostingEntity);
      const original = await postings.findOne({ where: { id: postingId } });
      if (!original) {
        throw notFound('Ledger posting');
      }
      const already = await postings.findOne({ where: { reversesPostingId: postingId } });
      if (already) {
        throw alreadyReversed(already.id);
      }
      const result = await this.ledger.reverse(manager, postingId, reason, subject.userId);
      if (result.duplicate) {
        throw alreadyReversed(result.postingId);
      }
      await this.audit.record(
        {
          action: AuditAction.LedgerReversed,
          actorId: subject.userId,
          targetType: 'ledger_posting',
          targetId: postingId,
          reason,
          metadata: { reversalId: result.postingId, kind: original.kind },
        },
        manager,
      );
      return result.postingId;
    });
    const detail = await this.queries.detail(reversalId);
    return detail!;
  }
}

export interface ConversionInput {
  readonly accountType: LedgerAccountType;
  readonly organizationId?: string;
  readonly fromAmountMinor: number;
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly rate: string;
  readonly rateQuotedAt: Date;
  readonly rateSource: string;
  readonly reason: string;
}

/**
 * `POST /admin/currency-conversions` (PAY-029): a finance operator records
 * the provider converting money held in one currency into another, at the
 * rate it applied. Serializable, so two conversions of one account cannot
 * both spend the same balance.
 */
@Injectable()
export class ConvertCurrencyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly ledger: Ledger,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    input: ConversionInput,
    requestKey: string,
  ): Promise<LedgerConversionEntity> {
    this.authorization.ensure(subject, Action.LedgerAdjust, SETTING);
    const rate = parseRate(input.rate);
    const problems = conversionProblems(input, rate !== null, this.clock.now());
    if (problems.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: problems,
      });
    }
    const account: AccountRef = toAccountRef(input.accountType, input.organizationId ?? null);
    const conversionId = await runSerializableWithRetry(this.dataSource, async (manager) => {
      for (const currency of [input.fromCurrency, input.toCurrency]) {
        const known = await manager.query<unknown[]>(`SELECT 1 FROM currencies WHERE code = $1`, [
          currency,
        ]);
        if (known.length === 0) {
          throw unknownCurrency(currency);
        }
      }
      const result = await this.ledger.convert(manager, {
        account,
        fromCurrency: input.fromCurrency,
        fromAmountMinor: input.fromAmountMinor,
        toCurrency: input.toCurrency,
        rate: rate!,
        rateQuotedAt: input.rateQuotedAt,
        rateSource: input.rateSource,
        reason: input.reason,
        recordedBy: subject.userId,
        idempotencyKey: `conversion:${canonicalDigest([subject.userId, requestKey])}`,
        requestDigest: canonicalDigest({
          ...input,
          rateQuotedAt: input.rateQuotedAt.toISOString(),
        }),
      });
      if (result.duplicate) return result.conversionId;
      await this.audit.record(
        {
          action: AuditAction.LedgerConverted,
          actorId: subject.userId,
          targetType: 'ledger_conversion',
          targetId: result.conversionId,
          reason: input.reason,
          metadata: {
            accountType: input.accountType,
            from: `${input.fromAmountMinor} ${input.fromCurrency}`,
            to: `${result.toAmountMinor} ${input.toCurrency}`,
            rate: input.rate,
          },
        },
        manager,
      );
      return result.conversionId;
    });
    return this.dataSource
      .getRepository(LedgerConversionEntity)
      .findOneOrFail({ where: { id: conversionId } });
  }
}

function conversionProblems(
  input: ConversionInput,
  rateValid: boolean,
  now: Date,
): Array<{ field: string; rule: string; message: string }> {
  const problems: Array<{ field: string; rule: string; message: string }> = [];
  const owned =
    input.accountType === LedgerAccountType.SupplierLiability ||
    input.accountType === LedgerAccountType.OrganizationReceivable;
  if (owned !== (input.organizationId !== undefined)) {
    problems.push({
      field: 'organizationId',
      rule: 'supplierOnly',
      message:
        'organizationId names the organization of a supplier_liability or organization_receivable account, and only one',
    });
  }
  if (input.fromCurrency === input.toCurrency) {
    problems.push({
      field: 'toCurrency',
      rule: 'differentCurrency',
      message: 'toCurrency is another currency than from.currency',
    });
  }
  if (!rateValid) {
    problems.push({
      field: 'rate',
      rule: 'decimalRate',
      message: 'rate is a positive decimal with up to twelve digits either side of the point',
    });
  }
  if (input.rateQuotedAt.getTime() > now.getTime()) {
    problems.push({
      field: 'rateQuotedAt',
      rule: 'notFuture',
      message: 'rateQuotedAt is when the rate was quoted, not a time still to come',
    });
  }
  return problems;
}

function alreadyReversed(reversalId: string): AppError {
  return new AppError(
    ErrorCode.POSTING_ALREADY_REVERSED,
    'This posting has already been reversed. To undo the reversal, reverse it in turn.',
    { context: { reversalId } },
  );
}

/** `GET /admin/finance-alerts`: newest first, open ones only unless asked. */
@Injectable()
export class ListFinanceAlertsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    includeAcknowledged: boolean,
    query: CursorPageQuery,
  ): Promise<CursorPage<FinanceAlertEntity>> {
    this.authorization.ensure(subject, Action.FinanceAlertRead, SETTING);
    const builder = this.dataSource
      .getRepository(FinanceAlertEntity)
      .createQueryBuilder('alert')
      .where('TRUE');
    if (!includeAcknowledged) {
      builder.andWhere('alert.acknowledgedAt IS NULL');
    }
    const rows = await keysetPage(builder, 'alert', 'raisedAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.raisedAt, id: row.id }),
      (row) => row,
    );
  }
}

/** `POST /admin/finance-alerts/{alertId}/acknowledgements`: once, by a person, audited. */
@Injectable()
export class AcknowledgeFinanceAlertUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, alertId: string): Promise<FinanceAlertEntity> {
    this.authorization.ensure(subject, Action.FinanceAlertAcknowledge, SETTING);
    return runWithConflictRetry(this.dataSource, async (manager) => {
      const alerts = manager.getRepository(FinanceAlertEntity);
      const alert = await alerts.findOne({
        where: { id: alertId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!alert) {
        throw notFound('Finance alert');
      }
      if (alert.acknowledgedAt !== null) {
        throw new AppError(ErrorCode.CONFLICT, 'This alert has already been acknowledged.');
      }
      const now = this.clock.now();
      await alerts.update(
        { id: alertId, acknowledgedAt: IsNull() },
        { acknowledgedAt: now, acknowledgedBy: subject.userId },
      );
      await this.audit.record(
        {
          action: AuditAction.FinanceAlertAcknowledged,
          actorId: subject.userId,
          targetType: 'finance_alert',
          targetId: alertId,
          metadata: { kind: alert.kind },
        },
        manager,
      );
      return { ...alert, acknowledgedAt: now, acknowledgedBy: subject.userId };
    });
  }
}
