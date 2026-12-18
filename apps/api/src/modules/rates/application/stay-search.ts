import { Inject, Injectable } from '@nestjs/common';
import { money, type Money } from '@officialjwise/property-booking-contracts';
import { In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { priceStay, type LocalDate } from '../domain/stay-pricing';
import { unitsLeftShown } from '../domain/units-left';
import { RateTables } from '../infrastructure/rate-tables';
import { planForPricing } from './rate-plan.use-cases';
import { stayScope } from './rate-support';
import type { StayRequest } from './stay-pricer';
import { TaxRules } from './tax-rule.use-cases';

/** A condition for another module's query, its parameters named so they cannot meet that query's own. */
export interface StayCondition {
  readonly sql: string;
  readonly parameters: Readonly<Record<string, string | number>>;
}

/** What a dated search shows of one listing: the stay's whole price, and how many are left. */
export interface StayOffer {
  readonly total: Money;
  readonly unitsLeft: number | null;
}

/**
 * SEA-005: which listings a dated search may return, and what it shows of
 * them. Both are `pmtp_stay_offers`'s answer, read from the calendar in the
 * database and never from a copy of it (RATE-022). It is what a guest could
 * be quoted at this moment, and no claim on the nights: only an allocation
 * is one (RATE-020).
 */
@Injectable()
export class StaySearch {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly taxes: TaxRules,
  ) {}

  /**
   * True of a listing a guest could have for every night of the stay.
   * `listingId` is a column of the caller's query, never a value.
   */
  condition(
    listingId: string,
    stay: { readonly arrival: LocalDate; readonly departure: LocalDate },
  ): StayCondition {
    return {
      sql: `EXISTS (SELECT 1 FROM pmtp_stay_offers(${listingId},
        CAST(:stayArrival AS date), CAST(:stayDeparture AS date),
        CAST(:stayAt AS timestamptz), CAST(:stayHorizon AS integer)))`,
      parameters: {
        stayArrival: stay.arrival,
        stayDeparture: stay.departure,
        stayAt: this.clock.now().toISOString(),
        stayHorizon: this.config.domain.bookingHorizonDays,
      },
    };
  }

  /**
   * The whole price of the stay and what is left, for a page of listings the
   * condition matched. The price is `StayPricer`'s own arithmetic over the
   * same plan and taxes, so it is the total a quote would show. A listing
   * that stopped having an offer since it matched is absent.
   */
  async offers(
    manager: EntityManager,
    listingIds: readonly string[],
    stay: StayRequest,
  ): Promise<ReadonlyMap<string, StayOffer>> {
    if (listingIds.length === 0) {
      return new Map();
    }
    const found = await manager.query<
      Array<{
        listing_id: string;
        rate_plan_id: string;
        country: string;
        capacity: number;
        units_left: number;
      }>
    >(
      `SELECT asked.id AS listing_id, offer.*
         FROM unnest($1::uuid[]) AS asked (id)
        CROSS JOIN LATERAL pmtp_stay_offers(asked.id, $2, $3, $4, $5) AS offer`,
      [
        listingIds,
        stay.arrival,
        stay.departure,
        this.clock.now().toISOString(),
        this.config.domain.bookingHorizonDays,
      ],
    );
    if (found.length === 0) {
      return new Map();
    }
    const plans = new Map(
      (
        await RateTables.ratePlans.find(manager, stayScope(), {
          where: { id: In(found.map((offer) => offer.rate_plan_id)) },
        })
      ).map((plan) => [plan.id, planForPricing(plan)]),
    );
    const offers = new Map<string, StayOffer>();
    for (const country of new Set(found.map((offer) => offer.country))) {
      const taxes = await this.taxes.applicable(manager, country, stay.arrival);
      for (const offer of found.filter((candidate) => candidate.country === country)) {
        const plan = plans.get(offer.rate_plan_id)!;
        offers.set(offer.listing_id, {
          total: money(priceStay(plan, stay, taxes).totalMinor, plan.currency),
          unitsLeft: unitsLeftShown(offer.capacity, offer.units_left),
        });
      }
    }
    return offers;
  }
}
