import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ListingIntent,
  type UpdateAvailabilityRequest,
} from '@officialjwise/property-booking-contracts';
import { Between, DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runWithConflictRetry } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { addDays, daysBetween, nightsOf, type LocalDate } from '../domain/stay-pricing';
import type { CalendarDay } from '../domain/stay-rules';
import type { AvailabilityDayEntity } from '../infrastructure/rate.entities';
import { RateTables } from '../infrastructure/rate-tables';
import {
  StayUnits,
  invalid,
  isLocalDate,
  refusing,
  stayScope,
  unitResource,
  type SellableUnit,
} from './rate-support';
import { unitsLeftShown } from '../domain/units-left';

/** The most dates one request reads or changes. */
const MAX_RANGE_DAYS = 366;

export interface AvailabilityDay extends CalendarDay {
  /** False for a date nobody has opened or closed: never offered (RATE-024). */
  readonly maintained: boolean;
}

export interface UnitAvailability {
  readonly unitId: string;
  readonly timeZone: string;
  readonly horizonEnd: LocalDate;
  readonly days: readonly AvailabilityDay[];
}

export interface PublicAvailability {
  readonly listingId: string;
  readonly timeZone: string;
  readonly days: ReadonlyArray<{
    readonly date: LocalDate;
    readonly available: boolean;
    /** Of a pool with few left that night; otherwise null, blocked or sold alike. */
    readonly unitsLeft: number | null;
  }>;
}

function dayOf(row: AvailabilityDayEntity): CalendarDay {
  return {
    date: row.date,
    capacity: row.capacity,
    availableCount: row.availableCount,
    closed: row.closed,
    minStay: row.minStay,
    maxStay: row.maxStay,
    closedToArrival: row.closedToArrival,
    closedToDeparture: row.closedToDeparture,
  };
}

/** A date range in a request: real dates, `until` after `from`, and not too long. */
export function checkRange(from: string, until: string): void {
  if (!isLocalDate(from)) {
    throw invalid('from', 'date', 'from must be a calendar date, YYYY-MM-DD');
  }
  if (!isLocalDate(until)) {
    throw invalid('until', 'date', 'until must be a calendar date, YYYY-MM-DD');
  }
  if (until <= from) {
    throw invalid('until', 'after', 'until is exclusive and must be after from');
  }
  if (daysBetween(from, until) > MAX_RANGE_DAYS) {
    throw invalid('until', 'range', `at most ${MAX_RANGE_DAYS} dates at once`);
  }
}

/**
 * A unit's calendar as it stands in the database. RATE-016: one row per
 * local date. A quote may read it as it is; a hold re-checks the counts
 * under serialization, by allocating (RATE-021). Never Redis (RATE-022).
 */
@Injectable()
export class StayCalendar {
  /** Every maintained date from `from` through `through`, both included. */
  async days(
    manager: EntityManager,
    unit: { readonly id: string; readonly organizationId: string },
    from: LocalDate,
    through: LocalDate,
  ): Promise<Map<LocalDate, CalendarDay>> {
    const rows = await RateTables.availability.find(manager, stayScope(unit.organizationId), {
      where: { unitId: unit.id, date: Between(from, through) },
    });
    return new Map(rows.map((row) => [row.date, dayOf(row)]));
  }

  /** Every date of `[from, until)`, maintained or not. */
  async range(
    manager: EntityManager,
    unit: SellableUnit,
    horizonEnd: LocalDate,
    from: LocalDate,
    until: LocalDate,
  ): Promise<UnitAvailability> {
    const days = await this.days(manager, unit, from, addDays(until, -1));
    return {
      unitId: unit.id,
      timeZone: unit.timeZone,
      horizonEnd,
      days: nightsOf(from, until).map((date) => {
        const day = days.get(date);
        return day
          ? { ...day, maintained: true }
          : {
              date,
              maintained: false,
              capacity: unit.capacity,
              availableCount: 0,
              closed: true,
              minStay: null,
              maxStay: null,
              closedToArrival: false,
              closedToDeparture: false,
            };
      }),
    };
  }
}

/**
 * `PUT /units/{unitId}/availability`: open or close every date of a range,
 * with its restrictions, all of them or none (RATE-019, RATE-026 to
 * RATE-028).
 *
 * The count is never set from outside: allocation rows move it, by trigger
 * (RATE-020). Opening only brings a date's capacity to the unit's,
 * shifting what is left by the same amount, so a date can never offer what
 * is already allocated; the check constraint refuses a capacity below it
 * (RATE-017). Closing keeps every allocation and sells nothing more.
 */
@Injectable()
export class UpdateAvailabilityUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly units: StayUnits,
    private readonly calendar: StayCalendar,
  ) {}

  async execute(
    subject: UserSubject,
    unitId: string,
    input: UpdateAvailabilityRequest,
  ): Promise<UnitAvailability> {
    checkRange(input.from, input.until);
    if (input.minStay !== null && input.maxStay !== null && input.maxStay < input.minStay) {
      throw invalid('maxStay', 'at_least_min', 'maxStay cannot be shorter than minStay');
    }
    return runWithConflictRetry(
      this.dataSource,
      async (manager) => {
        const unit = await this.units.get(manager, unitId);
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.AvailabilityUpdate, unitResource(unit));
        const sellable = this.units.sellable(unit);
        if (unit.archived && input.open) {
          throw new AppError(ErrorCode.CONFLICT, 'An archived unit sells no nights.');
        }
        const now = this.clock.now();
        if (input.from < this.units.today(sellable, now)) {
          throw invalid('from', 'not_past', 'from is before today on the property’s clock');
        }
        const horizonEnd = this.units.horizonEnd(sellable, now);
        if (addDays(input.until, -1) > horizonEnd) {
          throw new AppError(
            ErrorCode.OUTSIDE_BOOKABLE_HORIZON,
            `Dates after ${horizonEnd} are beyond the booking horizon and are never offered.`,
          );
        }

        // One editor of a unit's calendar at a time, so two editors cannot
        // both create the same date. Holds and bookings never take this
        // lock: they meet an editor only on the rows both change.
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `availability:${unit.id}`,
        ]);

        const scope = stayScope(unit.organizationId);
        const dates = nightsOf(input.from, input.until);
        const existing = await this.calendar.days(manager, unit, input.from, dates.at(-1)!);
        const restrictions = {
          closed: !input.open,
          minStay: input.minStay,
          maxStay: input.maxStay,
          closedToArrival: input.closedToArrival,
          closedToDeparture: input.closedToDeparture,
          updatedBy: actor.userId,
          updatedAt: now,
        };
        await RateTables.availability.insertMany(
          manager,
          scope,
          dates
            .filter((date) => !existing.has(date))
            .map((date) => ({
              unitId: unit.id,
              date,
              organizationId: unit.organizationId,
              capacity: unit.capacity,
              availableCount: unit.capacity,
              ...restrictions,
            })),
        );
        if (existing.size > 0) {
          const capacity = unit.capacity;
          await refusing(
            'availability_days_count_within_capacity',
            () =>
              new AppError(
                ErrorCode.CAPACITY_EXCEEDED,
                'Some of those dates have more allocated than the unit now holds.',
              ),
            () =>
              RateTables.availability.update(
                manager,
                scope,
                { unitId: unit.id, date: In([...existing.keys()]) },
                input.open
                  ? {
                      ...restrictions,
                      capacity,
                      // Relative, under the row lock: a hold committed a
                      // moment ago is counted, never overwritten.
                      availableCount: () => `available_count + (${capacity} - capacity)`,
                    }
                  : restrictions,
              ),
          );
        }
        await this.audit.record(
          {
            action: AuditAction.AvailabilityChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: unit.organizationId,
            targetType: 'unit',
            targetId: unit.id,
            metadata: {
              from: input.from,
              until: input.until,
              open: input.open,
              minStay: input.minStay,
              maxStay: input.maxStay,
              closedToArrival: input.closedToArrival,
              closedToDeparture: input.closedToDeparture,
            },
          },
          manager,
        );
        return this.calendar.range(manager, sellable, horizonEnd, input.from, input.until);
      },
      { maxAttempts: 5 },
    );
  }
}

/** `GET /units/{unitId}/availability?from&until`: the host's calendar. */
@Injectable()
export class GetUnitAvailabilityUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly units: StayUnits,
    private readonly calendar: StayCalendar,
  ) {}

  async execute(
    subject: UserSubject,
    unitId: string,
    range: { from: string; until: string },
  ): Promise<UnitAvailability> {
    checkRange(range.from, range.until);
    return this.dataSource.transaction(async (manager) => {
      const unit = await this.units.get(manager, unitId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.AvailabilityRead, unitResource(unit));
      const sellable = this.units.sellable(unit);
      const horizonEnd = this.units.horizonEnd(sellable, this.clock.now());
      return this.calendar.range(manager, sellable, horizonEnd, range.from, range.until);
    });
  }
}

/**
 * `GET /listings/{listingId}/availability?from&until`: what anyone may see.
 * Available or not, and never why: a host's block and a sold night read the
 * same (RATE-018). Where a pool has few left, how many. A date before today, past the horizon or never opened
 * is not available (RATE-024).
 */
@Injectable()
export class GetPublicAvailabilityUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly listings: ListingDirectory,
    private readonly units: StayUnits,
    private readonly calendar: StayCalendar,
  ) {}

  async execute(
    listingId: string,
    range: { from: string; until: string },
  ): Promise<PublicAvailability> {
    checkRange(range.from, range.until);
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.listings.facts(manager, listingId);
      if (
        !listing ||
        listing.intent !== ListingIntent.ShortStay ||
        listing.unitId === null ||
        !(await this.listings.isPublic(manager, listingId))
      ) {
        throw notFound('Listing');
      }
      const unit = await this.units.find(manager, listing.unitId);
      if (!unit || unit.timeZone === null || unit.country === null) {
        throw notFound('Listing');
      }
      const sellable = this.units.sellable(unit);
      const now = this.clock.now();
      const today = this.units.today(sellable, now);
      const horizonEnd = this.units.horizonEnd(sellable, now);
      const calendar = await this.calendar.range(
        manager,
        sellable,
        horizonEnd,
        range.from,
        range.until,
      );
      return {
        listingId,
        timeZone: sellable.timeZone,
        days: calendar.days.map((day) => {
          const available =
            !unit.archived &&
            day.maintained &&
            !day.closed &&
            day.availableCount > 0 &&
            day.date >= today &&
            day.date <= horizonEnd;
          return {
            date: day.date,
            available,
            unitsLeft: available ? unitsLeftShown(unit.capacity, day.availableCount) : null,
          };
        }),
      };
    });
  }
}
