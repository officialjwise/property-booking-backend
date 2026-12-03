import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  asCurrencyCode,
  asIsoDate,
  asIsoDateTime,
  asTimeZoneId,
  asUuid,
  money,
  type StayPriceLine,
  type StayPriceSnapshot,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AppError } from '@/common/errors/app-error';
import {
  ROUNDING_RULE,
  daysBetween,
  priceStay,
  type LocalDate,
  type PricedLine,
} from '../domain/stay-pricing';
import { stayProblems, type StayProblem } from '../domain/stay-rules';
import type { CancellationPolicyEntity, RatePlanEntity } from '../infrastructure/rate.entities';
import { StayCalendar } from './availability.use-cases';
import { CancellationPolicies } from './cancellation-policy.use-cases';
import { RatePlans, planForPricing } from './rate-plan.use-cases';
import { StayUnits, invalid, isLocalDate, stayRefusal, type SellableUnit } from './rate-support';
import { TaxRules } from './tax-rule.use-cases';

export interface StayRequest {
  readonly arrival: LocalDate;
  readonly departure: LocalDate;
  readonly guests: number;
}

/** The longest stay one booking covers. */
export const MAX_STAY_NIGHTS = 365;

/** A stay's dates as given: real dates, at least one night, and not before today on the property's clock. */
export function checkStayDates(
  stay: { readonly arrival: string; readonly departure: string },
  today: LocalDate,
): void {
  if (!isLocalDate(stay.arrival)) {
    throw invalid('arrival', 'date', 'arrival must be a calendar date, YYYY-MM-DD');
  }
  if (!isLocalDate(stay.departure)) {
    throw invalid('departure', 'date', 'departure must be a calendar date, YYYY-MM-DD');
  }
  if (stay.departure <= stay.arrival) {
    throw invalid('departure', 'after', 'departure must be after arrival');
  }
  if (daysBetween(stay.arrival, stay.departure) > MAX_STAY_NIGHTS) {
    throw invalid('departure', 'range', `a stay is at most ${MAX_STAY_NIGHTS} nights`);
  }
  if (stay.arrival < today) {
    throw invalid('arrival', 'not_past', 'arrival is before today on the property’s clock');
  }
}

/** A priced stay and everything it was priced from. */
export interface PricedQuote {
  readonly plan: RatePlanEntity;
  readonly policy: CancellationPolicyEntity;
  readonly snapshot: StayPriceSnapshot;
}

function lineOf(line: PricedLine, currency: string): StayPriceLine {
  return {
    kind: line.kind,
    code: line.code,
    label: line.label,
    amount: money(line.amountMinor, currency),
  };
}

/** A policy version as a snapshot carries it: its words in full, by version (BOOK-007). */
export function policySnapshot(
  policy: CancellationPolicyEntity,
): StayPriceSnapshot['cancellationPolicy'] {
  return {
    id: asUuid(policy.policyId),
    organizationId: asUuid(policy.organizationId),
    version: policy.version,
    name: policy.name,
    text: policy.wording,
    tiers: policy.tiers.map((tier) => ({ ...tier })),
    createdAt: asIsoDateTime(policy.createdAt),
  };
}

/**
 * Prices stays on the server, and nowhere else (BOOK-005). The result is a
 * snapshot that never changes: every night's amount, every charge and tax
 * line, the plan's version and the policy's words (RATE-031), from which a
 * receipt is rebuilt without reading anything else (RATE-033).
 */
@Injectable()
export class StayPricer {
  constructor(
    private readonly plans: RatePlans,
    private readonly policies: CancellationPolicies,
    private readonly taxes: TaxRules,
  ) {}

  async price(manager: EntityManager, unit: SellableUnit, stay: StayRequest): Promise<PricedQuote> {
    const plan = await this.plans.covering(manager, unit, stay);
    if (!plan) {
      throw new AppError(
        ErrorCode.NO_ACTIVE_RATE_PLAN,
        'No active rate plan prices every night of that stay.',
      );
    }
    const policy = await this.policies.latest(
      manager,
      plan.cancellationPolicyId,
      unit.organizationId,
    );
    if (!policy) {
      throw new AppError(
        ErrorCode.NO_ACTIVE_RATE_PLAN,
        'The rate plan names a cancellation policy that does not exist.',
      );
    }
    const taxes = await this.taxes.applicable(manager, unit.country, stay.arrival);
    const priced = priceStay(planForPricing(plan), stay, taxes);
    const currency = plan.currency;
    const snapshot: StayPriceSnapshot = {
      currency: asCurrencyCode(currency),
      arrival: asIsoDate(stay.arrival),
      departure: asIsoDate(stay.departure),
      guests: stay.guests,
      timeZone: asTimeZoneId(unit.timeZone),
      nights: priced.nights.map((night) => ({
        date: asIsoDate(night.date),
        amount: money(night.amountMinor, currency),
        source: night.source,
      })),
      lines: priced.lines.map((line) => lineOf(line, currency)),
      includedTaxes: priced.includedTaxes.map((line) => lineOf(line, currency)),
      total: money(priced.totalMinor, currency),
      ratePlan: { id: asUuid(plan.id), version: plan.version, name: plan.name },
      cancellationPolicy: policySnapshot(policy),
      rounding: ROUNDING_RULE,
    };
    return { plan, policy, snapshot };
  }
}

/**
 * Whether a stay can be had, from the calendar in the database: maintained
 * dates, the horizon, and the restrictions on the arrival and departure
 * dates. `counted` false leaves the counts to the allocation that follows,
 * under serialization (RATE-021, RATE-030).
 */
@Injectable()
export class StayCheck {
  constructor(
    private readonly units: StayUnits,
    private readonly calendar: StayCalendar,
  ) {}

  async problems(
    manager: EntityManager,
    unit: SellableUnit,
    stay: { readonly arrival: LocalDate; readonly departure: LocalDate },
    now: Date,
    counted: boolean,
  ): Promise<StayProblem[]> {
    const calendar = await this.calendar.days(manager, unit, stay.arrival, stay.departure);
    return stayProblems(calendar, stay, this.units.horizonEnd(unit, now), counted);
  }

  /** Throws the one error that says why the stay cannot be had, if it cannot. */
  async ensure(
    manager: EntityManager,
    unit: SellableUnit,
    stay: { readonly arrival: LocalDate; readonly departure: LocalDate },
    now: Date,
    counted: boolean,
  ): Promise<void> {
    const refusal = stayRefusal(await this.problems(manager, unit, stay, now, counted));
    if (refusal) {
      throw refusal;
    }
  }
}
