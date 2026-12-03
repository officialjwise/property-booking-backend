import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  RatePlanStatus,
  type CreateRatePlanRequest,
  type CursorPage,
  type CursorPageQuery,
  type UpdateRatePlanRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { planProblems } from '../domain/rate-plan-rules';
import {
  OVERRIDE_PRECEDENCE,
  resolveNight,
  type LocalDate,
  type NightResolution,
  type PlanForPricing,
} from '../domain/stay-pricing';
import type { RatePlanEntity } from '../infrastructure/rate.entities';
import { RateTables } from '../infrastructure/rate-tables';
import { CancellationPolicies } from './cancellation-policy.use-cases';
import {
  StayUnits,
  invalid,
  invalidAll,
  isLocalDate,
  refusing,
  stayScope,
  unitResource,
} from './rate-support';

const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** RATE-005, in words, for whoever asks why a night costs what it does. */
export const PRECEDENCE_RULE =
  `Most specific first: ${OVERRIDE_PRECEDENCE.join(', then ')}, then the plan's base amount. ` +
  'Between two overrides of the same kind the one covering fewer nights wins, and between two ' +
  'of the same kind and span, the one later in the plan’s list.';

/** The plan as the pricing rules read it. Overrides are named by their place in the list. */
export function planForPricing(plan: RatePlanEntity): PlanForPricing {
  return {
    id: plan.id,
    version: plan.version,
    currency: plan.currency,
    baseAmountMinor: Number(plan.baseAmountMinor),
    occupancyBasis: plan.occupancyBasis,
    overrides: plan.overrides.map((override, index) => ({
      id: String(index),
      kind: override.kind,
      startsOn: override.startsOn,
      endsBefore: override.endsBefore,
      weekdays: override.weekdays,
      amountMinor: override.amountMinor,
      position: index,
    })),
    charges: plan.charges.map((charge) => ({
      code: charge.code,
      label: charge.label,
      basis: charge.basis,
      amountMinor: charge.amountMinor,
      basisPoints: charge.basisPoints,
    })),
  };
}

function refusePlanProblems(plan: Parameters<typeof planProblems>[0]): void {
  const problems = planProblems(plan);
  if (problems.length > 0) {
    throw invalidAll(problems);
  }
}

const OVERLAP = () =>
  new AppError(
    ErrorCode.CONFLICT,
    'Another active rate plan already prices some of those nights: end it first (RATE-002).',
  );

/** Rate plans by id, and the one that prices a stay. */
@Injectable()
export class RatePlans {
  async find(manager: EntityManager, ratePlanId: string): Promise<RatePlanEntity | null> {
    return RateTables.ratePlans.findOne(manager, stayScope(), { id: ratePlanId });
  }

  /**
   * The active plan that prices every night of the stay, or null. One plan
   * prices a stay: a stay that would straddle two plans is not sold, so a
   * price never mixes two currencies, policies or versions (RATE-002).
   */
  async covering(
    manager: EntityManager,
    unit: { readonly id: string; readonly organizationId: string },
    stay: { readonly arrival: LocalDate; readonly departure: LocalDate },
  ): Promise<RatePlanEntity | null> {
    return RateTables.ratePlans
      .createQueryBuilder(manager, stayScope(unit.organizationId), 'plan')
      .andWhere('plan.unitId = :unitId', { unitId: unit.id })
      .andWhere('plan.status = :active', { active: RatePlanStatus.Active })
      .andWhere('plan.activeFrom <= :arrival', { arrival: stay.arrival })
      .andWhere('(plan.activeUntil IS NULL OR plan.activeUntil >= :departure)', {
        departure: stay.departure,
      })
      .getOne();
  }
}

/** `POST /units/{unitId}/rate-plans`. RATE-001 to RATE-010. */
@Injectable()
export class CreateRatePlanUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly units: StayUnits,
    private readonly policies: CancellationPolicies,
  ) {}

  async execute(
    subject: UserSubject,
    unitId: string,
    input: CreateRatePlanRequest,
  ): Promise<RatePlanEntity> {
    refusePlanProblems(input);
    return this.dataSource.transaction(async (manager) => {
      const unit = await this.units.get(manager, unitId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.RatePlanCreate, unitResource(unit));
      if (unit.archived) {
        throw new AppError(ErrorCode.CONFLICT, 'An archived unit sells no nights.');
      }
      const policy = await this.policies.latest(
        manager,
        input.cancellationPolicyId,
        unit.organizationId,
      );
      if (!policy) {
        throw invalid(
          'cancellationPolicyId',
          'exists',
          'No cancellation policy of the unit’s organization has that id.',
        );
      }
      const now = this.clock.now();
      const plan: RatePlanEntity = {
        id: randomUUID(),
        organizationId: unit.organizationId,
        unitId: unit.id,
        name: input.name,
        currency: input.currency,
        baseAmountMinor: String(input.baseAmountMinor),
        occupancyBasis: input.occupancyBasis,
        cancellationPolicyId: policy.policyId,
        activeFrom: input.activeFrom,
        activeUntil: input.activeUntil,
        status: RatePlanStatus.Active,
        overrides: input.overrides.map((override) => ({ ...override })),
        charges: input.charges.map((charge) => ({ ...charge })),
        version: 1,
        createdBy: actor.userId,
        createdAt: now,
        updatedBy: actor.userId,
        updatedAt: now,
      };
      await refusing('rate_plans_one_active_per_night', OVERLAP, () =>
        RateTables.ratePlans.insert(manager, stayScope(unit.organizationId), plan),
      );
      await this.audit.record(
        {
          action: AuditAction.RatePlanChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: unit.organizationId,
          targetType: 'rate_plan',
          targetId: plan.id,
          metadata: { version: 1, unitId: unit.id },
        },
        manager,
      );
      return plan;
    });
  }
}

/**
 * `PATCH /rate-plans/{ratePlanId}`. RATE-007, RATE-008: a change is the next
 * version, made only against the version the editor saw. Nothing already
 * quoted, held or booked moves: each carries its own snapshot.
 */
@Injectable()
export class UpdateRatePlanUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly plans: RatePlans,
    private readonly policies: CancellationPolicies,
  ) {}

  async execute(
    subject: UserSubject,
    ratePlanId: string,
    input: UpdateRatePlanRequest,
  ): Promise<RatePlanEntity> {
    return this.dataSource.transaction(async (manager) => {
      const plan = await this.plans.find(manager, ratePlanId);
      if (!plan) {
        throw notFound('Rate plan');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.RatePlanUpdate, unitResource(plan));
      if (plan.version !== input.expectedVersion) {
        throw new AppError(ErrorCode.STALE_VERSION, 'The rate plan has changed since you read it.');
      }
      if (plan.status === RatePlanStatus.Retired) {
        throw new AppError(ErrorCode.CONFLICT, 'A retired rate plan does not change.');
      }
      const next: RatePlanEntity = {
        ...plan,
        name: input.name ?? plan.name,
        baseAmountMinor:
          input.baseAmountMinor === undefined
            ? plan.baseAmountMinor
            : String(input.baseAmountMinor),
        activeUntil: input.activeUntil === undefined ? plan.activeUntil : input.activeUntil,
        overrides: input.overrides ? input.overrides.map((item) => ({ ...item })) : plan.overrides,
        charges: input.charges ? input.charges.map((item) => ({ ...item })) : plan.charges,
        status: input.status ?? plan.status,
        version: plan.version + 1,
        updatedBy: actor.userId,
        updatedAt: this.clock.now(),
      };
      refusePlanProblems(next);
      if (input.cancellationPolicyId !== undefined) {
        const policy = await this.policies.latest(
          manager,
          input.cancellationPolicyId,
          plan.organizationId,
        );
        if (!policy) {
          throw invalid(
            'cancellationPolicyId',
            'exists',
            'No cancellation policy of the unit’s organization has that id.',
          );
        }
        next.cancellationPolicyId = policy.policyId;
      }
      const changed = await refusing('rate_plans_one_active_per_night', OVERLAP, () =>
        RateTables.ratePlans.update(
          manager,
          stayScope(plan.organizationId),
          { id: plan.id, version: plan.version },
          {
            name: next.name,
            baseAmountMinor: next.baseAmountMinor,
            activeUntil: next.activeUntil,
            overrides: next.overrides,
            charges: next.charges,
            cancellationPolicyId: next.cancellationPolicyId,
            status: next.status,
            version: next.version,
            updatedBy: next.updatedBy,
            updatedAt: next.updatedAt,
          },
        ),
      );
      if (changed === 0) {
        throw new AppError(ErrorCode.STALE_VERSION, 'The rate plan has changed since you read it.');
      }
      await this.audit.record(
        {
          action: AuditAction.RatePlanChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: plan.organizationId,
          targetType: 'rate_plan',
          targetId: plan.id,
          metadata: { version: next.version, status: next.status },
        },
        manager,
      );
      return next;
    });
  }
}

/** `GET /rate-plans/{ratePlanId}`. */
@Injectable()
export class GetRatePlanUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly plans: RatePlans,
  ) {}

  async execute(subject: UserSubject, ratePlanId: string): Promise<RatePlanEntity> {
    return this.dataSource.transaction(async (manager) => {
      const plan = await this.plans.find(manager, ratePlanId);
      if (!plan) {
        throw notFound('Rate plan');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.RatePlanRead, unitResource(plan));
      return plan;
    });
  }
}

/** `GET /units/{unitId}/rate-plans`, newest first. */
@Injectable()
export class ListRatePlansUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly units: StayUnits,
  ) {}

  async execute(
    subject: UserSubject,
    unitId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<RatePlanEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const unit = await this.units.get(manager, unitId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.RatePlanRead, unitResource(unit));
      const builder = RateTables.ratePlans
        .createQueryBuilder(
          manager,
          scopeOf(actor, STAFF_READERS).narrowTo(unit.organizationId),
          'plan',
        )
        .andWhere('plan.unitId = :unitId', { unitId: unit.id });
      const rows = await keysetPage(builder, 'plan', 'createdAt', query).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => row,
      );
    });
  }
}

/**
 * `GET /rate-plans/{ratePlanId}/nights/{date}`: how one night's amount was
 * decided, override by override (RATE-006). For the host and support, to
 * answer "why does Friday cost that".
 */
@Injectable()
export class ExplainNightUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly plans: RatePlans,
  ) {}

  async execute(
    subject: UserSubject,
    ratePlanId: string,
    date: string,
  ): Promise<{ plan: RatePlanEntity; night: NightResolution }> {
    if (!isLocalDate(date)) {
      throw invalid('date', 'date', 'date must be a calendar date, YYYY-MM-DD');
    }
    return this.dataSource.transaction(async (manager) => {
      const plan = await this.plans.find(manager, ratePlanId);
      if (!plan) {
        throw notFound('Rate plan');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.RatePlanRead, unitResource(plan));
      return { plan, night: resolveNight(planForPricing(plan), date) };
    });
  }
}
