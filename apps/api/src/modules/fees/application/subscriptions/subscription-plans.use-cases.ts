import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  FeeTaxTreatment,
  type CreateSubscriptionPlanRequest,
  type CursorPage,
  type CursorPageQuery,
  type PublishSubscriptionPlanVersionRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { onOffer } from '../../domain/subscription-rules';
import {
  SubscriptionPlanEntity,
  SubscriptionPlanVersionEntity,
} from '../../infrastructure/subscription.entities';
import { databaseRefusal } from '../fee-support';

const PLATFORM_SETTING = { type: 'platform_setting' } as const;

/** A version with its plan: what every view of a version shows. */
export interface PlanVersionRecord {
  readonly plan: SubscriptionPlanEntity;
  readonly version: SubscriptionPlanVersionEntity;
}

export interface PlanRecord {
  readonly plan: SubscriptionPlanEntity;
  /** The versions on offer now, newest first. */
  readonly offers: readonly SubscriptionPlanVersionEntity[];
}

/** Reads the catalogue: plans and their versions, which never change. */
@Injectable()
export class SubscriptionCatalogue {
  async version(manager: EntityManager, id: string): Promise<PlanVersionRecord | null> {
    const version = await manager.getRepository(SubscriptionPlanVersionEntity).findOne({
      where: { id },
    });
    if (!version) return null;
    const plan = await manager
      .getRepository(SubscriptionPlanEntity)
      .findOneOrFail({ where: { id: version.planId } });
    return { plan, version };
  }

  /** Several versions with their plans, by id. */
  async versions(
    manager: EntityManager,
    ids: readonly string[],
  ): Promise<Map<string, PlanVersionRecord>> {
    const unique = [...new Set(ids)];
    const records = new Map<string, PlanVersionRecord>();
    if (unique.length === 0) return records;
    const versions = await manager
      .getRepository(SubscriptionPlanVersionEntity)
      .find({ where: { id: In(unique) } });
    const plans = await manager
      .getRepository(SubscriptionPlanEntity)
      .find({ where: { id: In([...new Set(versions.map((version) => version.planId))]) } });
    for (const version of versions) {
      records.set(version.id, {
        plan: plans.find((plan) => plan.id === version.planId)!,
        version,
      });
    }
    return records;
  }

  versionsOf(manager: EntityManager, planId: string): Promise<SubscriptionPlanVersionEntity[]> {
    return manager
      .getRepository(SubscriptionPlanVersionEntity)
      .find({ where: { planId }, order: { version: 'ASC' } });
  }
}

/**
 * `POST /admin/subscription-plans` (ADS-020). A platform administrator, in
 * person. A plan is a code and a name; what it costs and grants is its
 * versions'. Never changed or deleted.
 */
@Injectable()
export class CreateSubscriptionPlanUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    input: CreateSubscriptionPlanRequest,
  ): Promise<SubscriptionPlanEntity> {
    this.authorization.ensure(subject, Action.SubscriptionPlanManage, PLATFORM_SETTING);
    const plan: SubscriptionPlanEntity = {
      id: randomUUID(),
      code: input.code,
      name: input.name,
      createdBy: subject.userId,
      createdAt: this.clock.now(),
    };
    try {
      return await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(SubscriptionPlanEntity).insert(plan);
        await this.audit.record(
          {
            action: AuditAction.SubscriptionPlanCreated,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'subscription_plan',
            targetId: plan.id,
            metadata: { code: plan.code, name: plan.name },
          },
          manager,
        );
        return plan;
      });
    } catch (error) {
      if (databaseRefusal(error) === 'subscription_plans_code_once') {
        throw new AppError(
          ErrorCode.CONFLICT,
          'A plan with that code exists. Codes are never reused.',
        );
      }
      throw error;
    }
  }
}

/**
 * `POST /admin/subscription-plans/{planId}/versions` (ADS-020, ADS-025,
 * ADS-026). A platform administrator, in person.
 *
 * A version states a monthly price in the billing currency, the named
 * entitlements, a trial length, and the terms shown before purchase. With
 * `endsAt` it is a promotion: a subscriber's first month to start at or
 * after it is billed at the plan's standard version, with nobody acting.
 * The database numbers versions in order and refuses a promotion of a plan
 * with no standard version to end into. Publishing is allowed while fee
 * collection is off: the catalogue can be prepared, and nobody can
 * subscribe until collection is on.
 */
@Injectable()
export class PublishSubscriptionPlanVersionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly catalogue: SubscriptionCatalogue,
  ) {}

  async execute(
    subject: UserSubject,
    planId: string,
    input: PublishSubscriptionPlanVersionRequest,
  ): Promise<PlanVersionRecord> {
    this.authorization.ensure(subject, Action.SubscriptionPlanManage, PLATFORM_SETTING);
    const now = this.clock.now();
    const availableFrom = input.availableFrom === undefined ? now : new Date(input.availableFrom);
    if (availableFrom.getTime() < now.getTime()) {
      throw validationFailed([
        {
          field: 'availableFrom',
          rule: 'not_in_the_past',
          message: 'a version becomes available now or later',
        },
      ]);
    }
    if (input.price.currency !== this.config.fees.currency) {
      throw validationFailed([
        {
          field: 'price.currency',
          rule: 'billing_currency',
          message: `Plans are priced in the platform's billing currency, ${this.config.fees.currency}.`,
        },
      ]);
    }
    const endsAt = input.endsAt === undefined ? null : new Date(input.endsAt);
    if (endsAt !== null && endsAt.getTime() <= availableFrom.getTime()) {
      throw validationFailed([
        { field: 'endsAt', rule: 'after', message: 'a promotion ends after it becomes available' },
      ]);
    }
    const placements = [...new Set(input.entitlements.promotedPlacements)];
    if (placements.length !== input.entitlements.promotedPlacements.length) {
      throw validationFailed([
        {
          field: 'entitlements.promotedPlacements',
          rule: 'unique',
          message: 'each placement is named once',
        },
      ]);
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction(async (manager) => {
          const plan = await manager
            .getRepository(SubscriptionPlanEntity)
            .findOne({ where: { id: planId } });
          if (!plan) throw notFound('Subscription plan');
          const earlier = await this.catalogue.versionsOf(manager, planId);
          const version: SubscriptionPlanVersionEntity = {
            id: randomUUID(),
            planId,
            version: (earlier[earlier.length - 1]?.version ?? 0) + 1,
            priceMinor: String(input.price.amountMinor),
            currency: this.config.fees.currency,
            taxTreatment: FeeTaxTreatment.None,
            promotedPlacements: placements,
            analyticsDepth: input.entitlements.analyticsDepth,
            feedAccess: input.entitlements.feedAccess,
            staffSeats: input.entitlements.staffSeats,
            trialDays: input.trialDays,
            terms: input.terms,
            availableFrom,
            endsAt,
            createdBy: subject.userId,
            createdAt: now,
          };
          await manager.getRepository(SubscriptionPlanVersionEntity).insert(version);
          await this.audit.record(
            {
              action: AuditAction.SubscriptionPlanVersionPublished,
              actorType: 'user',
              actorId: subject.userId,
              targetType: 'subscription_plan_version',
              targetId: version.id,
              metadata: {
                planId,
                version: version.version,
                priceMinor: input.price.amountMinor,
                currency: version.currency,
                promotedPlacements: placements,
                analyticsDepth: version.analyticsDepth,
                feedAccess: version.feedAccess,
                staffSeats: version.staffSeats,
                trialDays: version.trialDays,
                availableFrom: availableFrom.toISOString(),
                endsAt: endsAt?.toISOString() ?? null,
              },
            },
            manager,
          );
          return { plan, version };
        });
      } catch (error) {
        const refusal = databaseRefusal(error);
        if (refusal === 'subscription_plan_versions_promotion_follows_standard') {
          throw new AppError(
            ErrorCode.VALIDATION_FAILED,
            'A promotion ends into the plan’s standard price, so publish a standard version first.',
            {
              details: [
                {
                  field: 'endsAt',
                  rule: 'standardFirst',
                  message: 'the plan has no standard version in the billing currency to end into',
                },
              ],
            },
          );
        }
        // Another version of the plan was published at the same moment: number this one after it.
        const raced =
          refusal === 'subscription_plan_versions_in_order' ||
          refusal === 'subscription_plan_versions_version_once';
        if (!raced || attempt === 3) throw error;
      }
    }
  }
}

/**
 * `GET /subscription-plans` (ADS-020, ADS-025). Public: the terms are shown
 * before purchase. Each plan with a version on offer now, in the billing
 * currency, newest plan first, with those versions, newest first.
 */
@Injectable()
export class ListSubscriptionPlansUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async execute(query: CursorPageQuery): Promise<CursorPage<PlanRecord>> {
    const manager = this.dataSource.manager;
    const at = this.clock.now();
    const currency = this.config.fees.currency;
    const builder = manager
      .getRepository(SubscriptionPlanEntity)
      .createQueryBuilder('plan')
      .andWhere(
        `EXISTS (SELECT 1 FROM subscription_plan_versions offer
                  WHERE offer.plan_id = plan.id AND offer.currency = :currency
                    AND offer.available_from <= :at AND (offer.ends_at IS NULL OR offer.ends_at > :at))`,
        { currency, at },
      );
    const rows = await keysetPage(builder, 'plan', 'createdAt', query).getMany();
    const versions =
      rows.length === 0
        ? []
        : await manager.getRepository(SubscriptionPlanVersionEntity).find({
            where: { planId: In(rows.map((plan) => plan.id)), currency },
            order: { version: 'DESC' },
          });
    const offered = versions.filter((version) => onOffer(version, at));
    return toCursorPage(
      rows,
      pageLimit(query),
      (plan) => ({ at: plan.createdAt, id: plan.id }),
      (plan) => ({ plan, offers: offered.filter((version) => version.planId === plan.id) }),
    );
  }
}
