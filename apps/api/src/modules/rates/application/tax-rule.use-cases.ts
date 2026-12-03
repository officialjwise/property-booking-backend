import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  type CreateTaxRuleRequest,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import type { LocalDate, TaxRuleForPricing } from '../domain/stay-pricing';
import { TaxRuleEntity } from '../infrastructure/rate.entities';
import { invalid } from './rate-support';

const PLATFORM_SETTING = { type: 'platform_setting' } as const;

/** The taxes on a stay. RATE-011. */
@Injectable()
export class TaxRules {
  /**
   * Every rule of the property's country in force on the arrival date, in
   * the order they were made, so a price never depends on the order rows
   * come back in. The arrival date decides, for the whole stay.
   */
  async applicable(
    manager: EntityManager,
    countryCode: string,
    arrival: LocalDate,
  ): Promise<TaxRuleForPricing[]> {
    const rules = await manager
      .getRepository(TaxRuleEntity)
      .createQueryBuilder('rule')
      .where('rule.countryCode = :countryCode', { countryCode })
      .andWhere('rule.activeFrom <= :arrival', { arrival })
      .andWhere('(rule.activeUntil IS NULL OR rule.activeUntil > :arrival)', { arrival })
      .orderBy('rule.createdAt', 'ASC')
      .addOrderBy('rule.id', 'ASC')
      .getMany();
    return rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      basisPoints: rule.basisPoints,
      mode: rule.mode,
      base: rule.base,
    }));
  }
}

/** `POST /tax-rules`. RATE-011: by jurisdiction, inclusive or additive, from a date. */
@Injectable()
export class CreateTaxRuleUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, input: CreateTaxRuleRequest): Promise<TaxRuleEntity> {
    this.authorization.ensure(subject, Action.TaxRuleManage, PLATFORM_SETTING);
    if (input.activeUntil !== null && input.activeUntil <= input.activeFrom) {
      throw invalid('activeUntil', 'after', 'activeUntil must be after activeFrom');
    }
    return this.dataSource.transaction(async (manager) => {
      const rule: TaxRuleEntity = {
        id: randomUUID(),
        countryCode: input.countryCode,
        name: input.name,
        basisPoints: input.basisPoints,
        mode: input.mode,
        base: input.base,
        activeFrom: input.activeFrom,
        activeUntil: input.activeUntil,
        createdBy: subject.userId,
        createdAt: this.clock.now(),
        retiredBy: null,
        retiredAt: null,
      };
      await manager.getRepository(TaxRuleEntity).insert(rule);
      await this.audit.record(
        {
          action: AuditAction.TaxRuleChanged,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'tax_rule',
          targetId: rule.id,
          metadata: {
            countryCode: rule.countryCode,
            basisPoints: rule.basisPoints,
            mode: rule.mode,
          },
        },
        manager,
      );
      return rule;
    });
  }
}

/**
 * `POST /tax-rules/{taxRuleId}/retirements`: a rule gains an end date, once.
 * A rule is never edited: a new rate is a new rule from a date, so every
 * price already given still names the rule it used (RATE-031).
 */
@Injectable()
export class RetireTaxRuleUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    taxRuleId: string,
    input: { activeUntil: LocalDate },
  ): Promise<TaxRuleEntity> {
    this.authorization.ensure(subject, Action.TaxRuleManage, PLATFORM_SETTING);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TaxRuleEntity);
      const rule = await repository.findOne({ where: { id: taxRuleId } });
      if (!rule) {
        throw notFound('Tax rule');
      }
      if (input.activeUntil <= rule.activeFrom) {
        throw invalid('activeUntil', 'after', 'activeUntil must be after the rule’s activeFrom');
      }
      const now = this.clock.now();
      const result = await repository.update(
        { id: rule.id, activeUntil: IsNull() },
        { activeUntil: input.activeUntil, retiredBy: subject.userId, retiredAt: now },
      );
      if ((result.affected ?? 0) === 0) {
        throw new AppError(ErrorCode.CONFLICT, 'That tax rule already has an end date.');
      }
      await this.audit.record(
        {
          action: AuditAction.TaxRuleChanged,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'tax_rule',
          targetId: rule.id,
          metadata: { activeUntil: input.activeUntil },
        },
        manager,
      );
      return { ...rule, activeUntil: input.activeUntil, retiredBy: subject.userId, retiredAt: now };
    });
  }
}

/** `GET /tax-rules`, newest first, optionally for one country. */
@Injectable()
export class ListTaxRulesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery & { countryCode?: string },
  ): Promise<CursorPage<TaxRuleEntity>> {
    this.authorization.ensure(subject, Action.TaxRuleRead, PLATFORM_SETTING);
    const builder = this.dataSource.getRepository(TaxRuleEntity).createQueryBuilder('rule');
    if (query.countryCode !== undefined) {
      builder.andWhere('rule.countryCode = :countryCode', { countryCode: query.countryCode });
    }
    const rows = await keysetPage(builder, 'rule', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
