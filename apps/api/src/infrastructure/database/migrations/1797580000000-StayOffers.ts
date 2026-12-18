import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SEA-005: whether a listing's unit can be had for a whole stay, and how
 * many of it are left.
 *
 * One function, so the search filter, the map's count and the figures shown
 * on a result cannot disagree. It says in SQL what `stayProblems` says of one
 * unit's calendar, what `RatePlans.covering` says of its plan, and that the
 * arrival is not past. `stay-search.spec.ts` holds it to them.
 *
 * It returns one row for a stay that can be had and none otherwise, and it
 * claims nothing: only an allocation takes a night (RATE-020). The clock and
 * the horizon are arguments, because both belong to the application.
 *
 * `LANGUAGE sql STABLE` and not strict, so that the planner opens it inside
 * the calling query instead of calling it once for every row. It reads
 * tables and changes none.
 */
export class StayOffers1797580000000 implements MigrationInterface {
  name = 'StayOffers1797580000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION pmtp_stay_offers(
        p_listing_id    uuid,
        p_arrival       date,
        p_departure     date,
        p_at            timestamptz,
        p_horizon_days  integer
      ) RETURNS TABLE (
        rate_plan_id  uuid,
        country       text,
        capacity      integer,
        units_left    integer
      )
      LANGUAGE sql STABLE PARALLEL SAFE AS $$
        SELECT plan.id, property.country, unit.capacity::integer, nights.fewest::integer
          FROM listings listing
          JOIN units unit ON unit.id = listing.unit_id
          JOIN properties property ON property.id = unit.property_id
          -- The plan that prices every night of it. Two active plans of one
          -- unit never overlap (RATE-002), so there is at most one.
          JOIN rate_plans plan
            ON plan.unit_id = unit.id
           AND plan.status = 'active'
           AND plan.active_from <= p_arrival
           AND (plan.active_until IS NULL OR plan.active_until >= p_departure)
          CROSS JOIN LATERAL (
            SELECT count(*) AS open, min(day.available_count) AS fewest
              FROM availability_days day
             WHERE day.unit_id = unit.id
               AND day.date >= p_arrival AND day.date < p_departure
               AND NOT day.closed AND day.available_count > 0
          ) nights
         WHERE listing.id = p_listing_id
           AND listing.intent = 'short_stay'
           AND unit.archived_at IS NULL
           AND property.country IS NOT NULL
           -- Dates are the property's, so today is today on its clock.
           AND p_arrival >= (p_at AT TIME ZONE property.time_zone)::date
           AND p_departure - 1 <= (p_at AT TIME ZONE property.time_zone)::date + p_horizon_days
           -- A night nobody maintains has no row, and is not offered (RATE-024).
           AND nights.open = p_departure - p_arrival
           AND NOT EXISTS (
             SELECT 1 FROM availability_days first
              WHERE first.unit_id = unit.id AND first.date = p_arrival
                AND (first.closed_to_arrival
                     OR first.min_stay > p_departure - p_arrival
                     OR first.max_stay < p_departure - p_arrival)
           )
           AND NOT EXISTS (
             SELECT 1 FROM availability_days last
              WHERE last.unit_id = unit.id AND last.date = p_departure
                AND last.closed_to_departure
           )
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP FUNCTION pmtp_stay_offers(uuid, date, date, timestamptz, integer)`,
    );
  }
}
