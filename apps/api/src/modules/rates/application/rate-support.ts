import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type ApiErrorDetail } from '@officialjwise/property-booking-contracts';
import { QueryFailedError, type EntityManager } from 'typeorm';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { PropertyDirectory } from '@/modules/properties/public';
import { addDays, localDateAt, type LocalDate } from '../domain/stay-pricing';
import type { StayProblem } from '../domain/stay-rules';

/**
 * A unit as short stays see it. Its rates, calendar and cancellation
 * policies are its own organization's: the property's owner. An agency that
 * lists the unit under a mandate sells that calendar at those rates.
 */
export interface StayUnit {
  readonly id: string;
  readonly organizationId: string;
  readonly propertyId: string;
  /** How many identical units the row pools: 1 is a single unit. */
  readonly capacity: number;
  readonly maxOccupancy: number | null;
  readonly archived: boolean;
  /** The property's IANA zone: every stay date is a date on this clock. Null until it has an address. */
  readonly timeZone: string | null;
  /** ISO 3166-1 alpha-2: the tax jurisdiction. Null until it has an address. */
  readonly country: string | null;
}

/** A unit whose nights can be dated and taxed. */
export interface SellableUnit extends StayUnit {
  readonly timeZone: string;
  readonly country: string;
}

@Injectable()
export class StayUnits {
  constructor(
    private readonly properties: PropertyDirectory,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The unit, or null. */
  async find(manager: EntityManager, unitId: string): Promise<StayUnit | null> {
    const unit = await this.properties.unitFacts(manager, unitId);
    if (!unit) {
      return null;
    }
    const property = await this.properties.describe(manager, unit.propertyId);
    return {
      id: unit.id,
      organizationId: unit.organizationId,
      propertyId: unit.propertyId,
      capacity: unit.capacity,
      maxOccupancy: unit.maxOccupancy,
      archived: unit.archived,
      timeZone: property?.timeZone ?? null,
      country: property?.country ?? null,
    };
  }

  async get(manager: EntityManager, unitId: string): Promise<StayUnit> {
    const unit = await this.find(manager, unitId);
    if (!unit) {
      throw notFound('Unit');
    }
    return unit;
  }

  /**
   * The unit, if its nights can be sold: a property without its full
   * address has no clock to date a night on and no jurisdiction to tax it.
   * Called after authorization, so the refusal says nothing to a stranger.
   */
  sellable(unit: StayUnit): SellableUnit {
    if (unit.timeZone === null || unit.country === null) {
      throw new AppError(
        ErrorCode.CONFLICT,
        'The property needs its full address, with its time zone, before its nights can be sold.',
      );
    }
    return { ...unit, timeZone: unit.timeZone, country: unit.country };
  }

  /** Today on the unit's clock. */
  today(unit: Pick<SellableUnit, 'timeZone'>, now: Date): LocalDate {
    return localDateAt(now, unit.timeZone);
  }

  /**
   * The last night anyone may stay (RATE-023): the horizon is counted from
   * today on the property's clock, never the server's.
   */
  horizonEnd(unit: Pick<SellableUnit, 'timeZone'>, now: Date): LocalDate {
    return addDays(this.today(unit, now), this.config.domain.bookingHorizonDays);
  }
}

export function unitResource(unit: Pick<StayUnit, 'organizationId'>) {
  return { type: 'unit' as const, organizationId: unit.organizationId };
}

/**
 * Reaching a short stay's rows by id before the policy decides, and a
 * guest's quote, hold or booking reading and consuming a unit's calendar.
 * The organization comes from the row, never the request.
 */
export function stayScope(organizationId?: string): OrganizationScope {
  return organizationId === undefined
    ? OrganizationScope.forSystem('stay-inventory')
    : OrganizationScope.forSystem('stay-inventory', [organizationId]);
}

/** The constraint a database refusal names, when it names one. */
export function constraintOf(error: unknown): { code: string; constraint: string } | null {
  if (!(error instanceof QueryFailedError)) {
    return null;
  }
  const driverError: unknown = error.driverError;
  if (
    typeof driverError === 'object' &&
    driverError !== null &&
    'code' in driverError &&
    'constraint' in driverError &&
    typeof driverError.code === 'string' &&
    typeof driverError.constraint === 'string'
  ) {
    return { code: driverError.code, constraint: driverError.constraint };
  }
  return null;
}

/** Runs `work`, turning the named constraint's refusal into `error`. */
export async function refusing<T>(
  constraint: string,
  error: () => AppError,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (caught) {
    if (constraintOf(caught)?.constraint === constraint) {
      throw error();
    }
    throw caught;
  }
}

/** A local calendar date, `YYYY-MM-DD`, that exists. */
export function isLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function invalid(field: string, rule: string, message: string): AppError {
  return validationFailed([{ field, rule, message }]);
}

export function invalidAll(details: readonly ApiErrorDetail[]): AppError {
  return validationFailed(details);
}

/**
 * Why a stay cannot be had, as one error. Nothing says whether a night is
 * blocked by its host or sold: both are unavailable (RATE-018).
 */
export function stayRefusal(problems: readonly StayProblem[]): AppError | null {
  if (problems.length === 0) {
    return null;
  }
  if (problems.some((problem) => problem.code === 'beyond_horizon')) {
    return new AppError(
      ErrorCode.OUTSIDE_BOOKABLE_HORIZON,
      'Those dates are further ahead than this property takes bookings.',
    );
  }
  if (
    problems.some((problem) => problem.code === 'not_offered' || problem.code === 'unavailable')
  ) {
    return new AppError(ErrorCode.UNIT_UNAVAILABLE, 'Those dates are not available.');
  }
  return new AppError(ErrorCode.RESTRICTION_VIOLATED, 'That stay breaks this property’s rules.', {
    details: problems.map((problem) => ({
      field: problem.code === 'closed_to_departure' ? 'departure' : 'arrival',
      rule: problem.code,
      message: RESTRICTION_MESSAGES[problem.code] ?? problem.code,
    })),
  });
}

const RESTRICTION_MESSAGES: Partial<Record<StayProblem['code'], string>> = {
  minimum_stay: 'The stay is shorter than the shortest stay allowed from that arrival date.',
  maximum_stay: 'The stay is longer than the longest stay allowed from that arrival date.',
  closed_to_arrival: 'Nobody may arrive on that date.',
  closed_to_departure: 'Nobody may leave on that date.',
};
