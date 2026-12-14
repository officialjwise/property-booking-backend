import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  type CursorPage,
  type ListingFeeListQuery,
  type ListingIntent,
  type ScheduleListingFeeRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { feeInForce } from '../domain/fee-rules';
import { ListingFeeEntity } from '../infrastructure/fee.entities';
import { databaseRefusal } from './fee-support';

const PLATFORM_SETTING = { type: 'platform_setting' } as const;

/** A schedule entry, with the entries it stands among, to say where it stands. */
export interface ScheduledFeeRecord {
  readonly fee: ListingFeeEntity;
  readonly at: Date;
  readonly peers: readonly ListingFeeEntity[];
}

/** Reads the fee schedule. */
@Injectable()
export class FeeSchedule {
  /** Every entry for an intent: the schedule is short, one row per change (FEE-018). */
  entries(manager: EntityManager, intent: ListingIntent): Promise<ListingFeeEntity[]> {
    return manager.getRepository(ListingFeeEntity).find({ where: { intent } });
  }

  /** FEE-004, INV-B11: the entry an invoice issued at `at` carries, if any has taken effect. */
  async inForce(
    manager: EntityManager,
    intent: ListingIntent,
    at: Date,
  ): Promise<ListingFeeEntity | null> {
    return feeInForce(await this.entries(manager, intent), intent, at);
  }
}

/**
 * `POST /admin/listing-fees` (FEE-001, FEE-002, FEE-014, FEE-016, FEE-017,
 * FEE-018). A platform administrator, in person and freshly re-authenticated,
 * sets the monthly fee for one listing intent, in the platform's billing
 * currency, from an instant that is not in the past. The schedule only
 * grows: the fee it replaces stays, with every invoice that carries it.
 *
 * Refused while fee collection is switched off (ADR-0010, settled
 * 2026-12-13): a fee cannot be taken back once scheduled, and with nobody
 * able to pay it, it would stop publication of its intent at once and
 * withdraw every listing it covers a month later. The refusal is here, in
 * the use case, so no caller of it can schedule one.
 *
 * A change applies to invoices issued from `effectiveFrom` on, never to one
 * already issued, whichever way it goes. The database refuses a change that
 * would take effect at or before an invoice already issued for the intent
 * and currency (`LISTING_FEE_CHANGE_TOO_EARLY`), so no issued invoice can
 * ever find a different fee in force at its own instant.
 */
@Injectable()
export class ScheduleListingFeeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly schedule: FeeSchedule,
  ) {}

  async execute(
    subject: UserSubject,
    input: ScheduleListingFeeRequest,
  ): Promise<ScheduledFeeRecord> {
    this.authorization.ensure(subject, Action.ListingFeeSet, PLATFORM_SETTING);
    if (!this.config.features.payments) {
      throw new AppError(
        ErrorCode.LISTING_FEE_COLLECTION_OFF,
        'Listing fee collection is switched off, so a fee cannot be scheduled: nobody could pay it, and a scheduled fee cannot be withdrawn.',
      );
    }
    const now = this.clock.now();
    const effectiveFrom = input.effectiveFrom === undefined ? now : new Date(input.effectiveFrom);
    if (effectiveFrom.getTime() < now.getTime()) {
      throw validationFailed([
        {
          field: 'effectiveFrom',
          rule: 'not_in_the_past',
          message: 'A fee takes effect now or later; an earlier fee is never rewritten.',
        },
      ]);
    }
    const currency = input.fee.currency;
    if (currency !== this.config.fees.currency) {
      throw validationFailed([
        {
          field: 'fee.currency',
          rule: 'billing_currency',
          message: `Listing fees are scheduled in the platform's billing currency, ${this.config.fees.currency}.`,
        },
      ]);
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        const known = await manager.query<unknown[]>('SELECT 1 FROM currencies WHERE code = $1', [
          currency,
        ]);
        if (known.length === 0) {
          throw validationFailed([
            {
              field: 'fee.currency',
              rule: 'currency',
              message: 'not a currency the platform keeps',
            },
          ]);
        }
        const replaced = await this.schedule.inForce(manager, input.intent, effectiveFrom);
        const fee: ListingFeeEntity = {
          id: randomUUID(),
          intent: input.intent,
          currency,
          amountMinor: String(input.fee.amountMinor),
          taxTreatment: input.taxTreatment,
          effectiveFrom,
          reason: input.reason,
          createdBy: subject.userId,
          createdAt: now,
        };
        await manager.getRepository(ListingFeeEntity).insert(fee);
        await this.audit.record(
          {
            action: AuditAction.ListingFeeScheduled,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'listing_fee',
            targetId: fee.id,
            metadata: {
              intent: fee.intent,
              currency,
              amountMinor: input.fee.amountMinor,
              taxTreatment: fee.taxTreatment,
              effectiveFrom: effectiveFrom.toISOString(),
              replacesFeeId: replaced?.id ?? null,
              replacesAmountMinor: replaced === null ? null : Number(replaced.amountMinor),
            },
          },
          manager,
        );
        const peers = await this.schedule.entries(manager, fee.intent);
        return { fee, at: now, peers };
      });
    } catch (error) {
      const refusal = databaseRefusal(error);
      if (refusal === 'listing_fees_never_reach_publication') {
        throw new AppError(
          ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY,
          'A listing of that intent was published at or after that instant, before any fee applied to it. Choose a later effectiveFrom.',
        );
      }
      if (refusal === 'listing_fees_never_reach_issued_invoice') {
        throw new AppError(
          ErrorCode.LISTING_FEE_CHANGE_TOO_EARLY,
          'An invoice was already issued at or after that instant under the fee in force. Choose a later effectiveFrom.',
        );
      }
      if (refusal === 'listing_fees_one_per_instant') {
        throw new AppError(
          ErrorCode.CONFLICT,
          'A fee for that intent already takes effect at that instant.',
        );
      }
      throw error;
    }
  }
}

/**
 * `GET /listing-fees` (FEE-003). Public: organizations need the fees before
 * they list. What is in force now and what is scheduled, newest first; with
 * `history`, the superseded entries too.
 */
@Injectable()
export class ListListingFeesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: ListingFeeListQuery): Promise<CursorPage<ScheduledFeeRecord>> {
    const at = this.clock.now();
    const manager = this.dataSource.manager;
    const repository = manager.getRepository(ListingFeeEntity);
    const builder = repository.createQueryBuilder('fee');
    if (query.history !== true) {
      // Scheduled, or the latest at or before now for its intent.
      builder.andWhere(
        `(fee.effectiveFrom > :at OR fee.effectiveFrom = (
           SELECT max(other.effective_from) FROM listing_fees other
            WHERE other.intent = fee.intent AND other.effective_from <= :at))`,
        { at },
      );
    }
    const rows = await keysetPage(builder, 'fee', 'effectiveFrom', query).getMany();
    const peersOf = new Map<string, ListingFeeEntity[]>();
    for (const row of rows) {
      if (!peersOf.has(row.intent)) {
        peersOf.set(row.intent, await repository.find({ where: { intent: row.intent } }));
      }
    }
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.effectiveFrom, id: row.id }),
      (row) => ({ fee: row, at, peers: peersOf.get(row.intent) ?? [row] }),
    );
  }
}
