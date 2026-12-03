import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { RatePlanStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { ListingConditionProviders } from '@/modules/listings/public';
import { RateTables } from '../infrastructure/rate-tables';
import { StayUnits, stayScope } from './rate-support';

/**
 * PROP-018: a short stay publishes only when it can be booked. Its unit has
 * a property with a full address, an active rate plan pricing some night
 * between today and the horizon, and at least one open date in that window
 * with something left to sell. The listings module asks; this answers.
 */
@Injectable()
export class ShortStayBookability implements OnModuleInit {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly conditions: ListingConditionProviders,
    private readonly units: StayUnits,
  ) {}

  onModuleInit(): void {
    this.conditions.provideShortStayBookability((manager, listing) =>
      this.bookable(manager, listing.unitId),
    );
  }

  async bookable(manager: EntityManager, unitId: string | null): Promise<boolean> {
    if (unitId === null) {
      return false;
    }
    const unit = await this.units.find(manager, unitId);
    if (!unit || unit.archived || unit.timeZone === null || unit.country === null) {
      return false;
    }
    const sellable = this.units.sellable(unit);
    const now = this.clock.now();
    const today = this.units.today(sellable, now);
    const horizonEnd = this.units.horizonEnd(sellable, now);
    const scope = stayScope(unit.organizationId);
    const priced = await RateTables.ratePlans
      .createQueryBuilder(manager, scope, 'plan')
      .andWhere('plan.unitId = :unitId', { unitId })
      .andWhere('plan.status = :active', { active: RatePlanStatus.Active })
      .andWhere('plan.activeFrom <= :horizonEnd', { horizonEnd })
      .andWhere('(plan.activeUntil IS NULL OR plan.activeUntil > :today)', { today })
      .getCount();
    if (priced === 0) {
      return false;
    }
    const open = await RateTables.availability
      .createQueryBuilder(manager, scope, 'day')
      .andWhere('day.unitId = :unitId', { unitId })
      .andWhere('day.date BETWEEN :today AND :horizonEnd', { today, horizonEnd })
      .andWhere('NOT day.closed')
      .andWhere('day.availableCount > 0')
      .getCount();
    return open > 0;
  }
}
