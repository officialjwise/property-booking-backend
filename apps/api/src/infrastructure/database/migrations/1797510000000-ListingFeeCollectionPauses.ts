import type { MigrationInterface, QueryRunner } from 'typeorm';

/** As `SubscriptionEndingsAndPauses1797500000000` created it: what `down` restores. */
const DUNNING_CLOCK_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_dunning_clock_reaches(p_from timestamptz, p_days integer, p_at timestamptz)
      RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
      DECLARE
        clock_at   timestamptz := p_from;
        remaining  numeric := p_days * 86400;
        gap        numeric;
        pause      record;
      BEGIN
        FOR pause IN
          SELECT started_at, coalesce(ended_at, greatest(p_at, started_at)) AS ended_at
            FROM fee_collection_pauses
           WHERE coalesce(ended_at, greatest(p_at, started_at)) > p_from
           ORDER BY started_at
        LOOP
          CONTINUE WHEN pause.ended_at <= clock_at;
          gap := extract(epoch FROM greatest(pause.started_at, clock_at))
               - extract(epoch FROM clock_at);
          IF gap >= remaining THEN
            RETURN clock_at + make_interval(secs => remaining::double precision);
          END IF;
          remaining := remaining - gap;
          clock_at := pause.ended_at;
        END LOOP;
        RETURN clock_at + make_interval(secs => remaining::double precision);
      END;
      $$
`;

/** As `ListingFeeDisputes1796490000000` left it: what `down` restores. */
const STANDING_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_standing(p_listing uuid, p_at timestamptz)
      RETURNS text LANGUAGE plpgsql STABLE AS $$
      DECLARE
        listing record;
        begins  timestamptz;
        today   date;
      BEGIN
        SELECT l.intent, l.status, l.published_at, p.time_zone
          INTO listing
          FROM listings l JOIN properties p ON p.id = l.property_id
         WHERE l.id = p_listing;
        IF NOT FOUND THEN
          RETURN NULL;
        END IF;
        SELECT min(effective_from) INTO begins FROM listing_fees
         WHERE intent = listing.intent AND effective_from <= p_at;
        IF begins IS NULL THEN
          RETURN 'not_owed';
        END IF;
        IF listing.time_zone IS NULL THEN
          RETURN 'unpaid';
        END IF;
        today := (p_at AT TIME ZONE listing.time_zone)::date;
        IF EXISTS (
          SELECT 1 FROM listing_fee_periods fp
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
           WHERE fp.listing_id = p_listing
             AND pmtp_listing_fee_period_live(fp.period, c.ends_on) @> today
        ) THEN
          RETURN 'paid';
        END IF;
        IF listing.status = 'published' AND listing.published_at < begins
           AND today < ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date
           AND NOT EXISTS (SELECT 1 FROM listing_fee_chargebacks WHERE listing_id = p_listing) THEN
          RETURN 'response_window';
        END IF;
        RETURN 'unpaid';
      END;
      $$
`;

/** As `ListingFeeDisputes1796490000000` created it: what `down` restores. */
const PERIODS_ENDING_BEFORE = `
      CREATE FUNCTION pmtp_listing_fee_periods_ending(p_at timestamptz, p_days integer, p_limit integer)
      RETURNS TABLE (period_id uuid, listing_id uuid, organization_id uuid, invoice_id uuid,
                     ends_on date, time_zone text)
      LANGUAGE sql STABLE AS $$
        SELECT fp.id, fp.listing_id, i.organization_id, fp.invoice_id,
               upper(pmtp_listing_fee_period_live(fp.period, c.ends_on)), pr.time_zone
          FROM listing_fee_periods fp
          JOIN listing_fee_invoices i ON i.id = fp.invoice_id
          JOIN listings l ON l.id = fp.listing_id
          JOIN properties pr ON pr.id = l.property_id
          LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
         WHERE l.status = 'published' AND pr.time_zone IS NOT NULL
           AND pmtp_listing_fee_period_live(fp.period, c.ends_on) @> (p_at AT TIME ZONE pr.time_zone)::date
           AND upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
               <= (p_at AT TIME ZONE pr.time_zone)::date + p_days
           AND NOT EXISTS (
             SELECT 1 FROM listing_fee_periods later
               LEFT JOIN listing_fee_chargebacks lc ON lc.invoice_id = later.invoice_id
              WHERE later.listing_id = fp.listing_id AND later.id <> fp.id
                AND pmtp_listing_fee_period_live(later.period, lc.ends_on)
                    @> upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
           )
           AND NOT EXISTS (SELECT 1 FROM listing_fee_reminders r WHERE r.period_id = fp.id)
         ORDER BY fp.id
         LIMIT p_limit
      $$
`;

/**
 * Listing fees pause while fee collection is off (ADR-0010, settled later on
 * 2026-12-15; FEE-010 to FEE-012, FEE-017, FEE-020, INV-D8). The product
 * owner: the clock that lapses a listing stops while collection is off and
 * resumes without resetting, and a listing already lapsed stays lapsed.
 * Switching payments off must never take down the catalogue.
 *
 * A listing fee has no grace after its cover: the listing lapses the day no
 * paid period covers. The time it has to pay runs before that day, so that
 * is the clock that stops:
 *
 * - **after a paid period**, the calendar month before the cover ends, in
 *   the property's calendar, in which its next period is invoiced; due when
 *   the cover ends;
 * - **in a response window**, the first fee's first month, from the fee's
 *   instant; due when the window ends, as before.
 *
 * Each counts no time while collection was off, so a listing lapses later by
 * exactly the time collection was off within its month. A pause still open
 * is taken to end at the instant asked about: the answer is when it lapses
 * if collection resumed then, so nothing lapses while collection is off. A
 * clock that ran out before collection stopped has lapsed, and a pause after
 * it moves nothing.
 *
 * Between the cover's end and the moved lapse the listing is `overdue`: in
 * standing, so it stays public and the lapse job and its guard leave it, but
 * it may not publish again without paying, as in a response window. A cover a
 * chargeback ended has no clock, paused or not: the money was taken back, and
 * collection being off did not cause that.
 *
 * `pmtp_dunning_clock_reaches` becomes the same clock counted in days, so the
 * subscriptions' dunning and the listing fees' lapse share one reading of
 * `fee_collection_pauses`. The reminder of a period's end falls due by the
 * clock too, and is written for a listing overdue after collection resumes.
 */
export class ListingFeeCollectionPauses1797510000000 implements MigrationInterface {
  name = 'ListingFeeCollectionPauses1797510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ---------------------------------------------------------- the one clock */
    // The instant a clock started at p_from, due at p_due had collection
    // stayed on, falls due, counting no time while fee collection was off. A
    // pause still open is taken to end at p_at. Seconds, so no time zone and
    // no daylight saving moves it; the caller sets the dates.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_fee_clock_reaches(p_from timestamptz, p_due timestamptz, p_at timestamptz)
      RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
      DECLARE
        clock_at   timestamptz := p_from;
        remaining  numeric := greatest(0, extract(epoch FROM p_due) - extract(epoch FROM p_from));
        gap        numeric;
        pause      record;
      BEGIN
        FOR pause IN
          SELECT started_at, coalesce(ended_at, greatest(p_at, started_at)) AS ended_at
            FROM fee_collection_pauses
           WHERE coalesce(ended_at, greatest(p_at, started_at)) > p_from
           ORDER BY started_at
        LOOP
          CONTINUE WHEN pause.ended_at <= clock_at;
          gap := extract(epoch FROM greatest(pause.started_at, clock_at))
               - extract(epoch FROM clock_at);
          IF gap >= remaining THEN
            RETURN clock_at + make_interval(secs => remaining::double precision);
          END IF;
          remaining := remaining - gap;
          clock_at := pause.ended_at;
        END LOOP;
        RETURN clock_at + make_interval(secs => remaining::double precision);
      END;
      $$
    `);
    // ADS-024: the dunning clock is the same clock, p_days of seconds long.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_dunning_clock_reaches(p_from timestamptz, p_days integer, p_at timestamptz)
      RETURNS timestamptz LANGUAGE sql STABLE AS $$
        SELECT pmtp_fee_clock_reaches(p_from, p_from + make_interval(secs => p_days * 86400), p_at)
      $$
    `);

    /* ------------------------------------------------- a cover's own clock */
    // When a listing whose cover ends on p_ends_on, in p_time_zone, lapses:
    // the month before that day, counting no time while collection was off.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_cover_lapses_at(p_ends_on date, p_time_zone text, p_at timestamptz)
      RETURNS timestamptz LANGUAGE sql STABLE AS $$
        SELECT pmtp_fee_clock_reaches(
                 ((p_ends_on - interval '1 month')::date)::timestamp AT TIME ZONE p_time_zone,
                 p_ends_on::timestamp AT TIME ZONE p_time_zone,
                 p_at)
      $$
    `);

    /* -------------------------------------------------------- the position */
    // FEE-010, FEE-020, INV-D8: where a listing stands for its fee at p_at,
    // and, in a response window or overdue, the instant it lapses unless it
    // pays. `cover_ended_on` is the first date no paid period covered, while
    // overdue.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_position(p_listing uuid, p_at timestamptz)
      RETURNS TABLE (standing text, lapses_at timestamptz, cover_ended_on date)
      LANGUAGE plpgsql STABLE AS $$
      DECLARE
        listing   record;
        begins    timestamptz;
        today     date;
        ends      timestamptz;
        ended_on  date;
      BEGIN
        SELECT l.intent, l.status, l.published_at, p.time_zone
          INTO listing
          FROM listings l JOIN properties p ON p.id = l.property_id
         WHERE l.id = p_listing;
        IF NOT FOUND THEN
          RETURN;
        END IF;
        SELECT min(effective_from) INTO begins FROM listing_fees
         WHERE intent = listing.intent AND effective_from <= p_at;
        IF begins IS NULL THEN
          RETURN QUERY SELECT 'not_owed'::text, NULL::timestamptz, NULL::date;
          RETURN;
        END IF;
        IF listing.time_zone IS NULL THEN
          RETURN QUERY SELECT 'unpaid'::text, NULL::timestamptz, NULL::date;
          RETURN;
        END IF;
        today := (p_at AT TIME ZONE listing.time_zone)::date;
        IF EXISTS (
          SELECT 1 FROM listing_fee_periods fp
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
           WHERE fp.listing_id = p_listing
             AND pmtp_listing_fee_period_live(fp.period, c.ends_on) @> today
        ) THEN
          RETURN QUERY SELECT 'paid'::text, NULL::timestamptz, NULL::date;
          RETURN;
        END IF;
        IF listing.status = 'published' AND listing.published_at < begins
           AND NOT EXISTS (SELECT 1 FROM listing_fee_chargebacks WHERE listing_id = p_listing) THEN
          ends := pmtp_fee_clock_reaches(
            begins,
            ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date::timestamp
              AT TIME ZONE listing.time_zone,
            p_at);
          IF p_at < ends THEN
            RETURN QUERY SELECT 'response_window'::text, ends, NULL::date;
            RETURN;
          END IF;
        END IF;
        IF listing.status = 'published' THEN
          SELECT max(upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))) INTO ended_on
            FROM listing_fee_periods fp
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
           WHERE fp.listing_id = p_listing
             AND NOT isempty(pmtp_listing_fee_period_live(fp.period, c.ends_on))
             AND upper(pmtp_listing_fee_period_live(fp.period, c.ends_on)) <= today;
          IF ended_on IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM listing_fee_chargebacks cc
              JOIN listing_fee_periods cp ON cp.invoice_id = cc.invoice_id
             WHERE cc.listing_id = p_listing
               AND cc.ends_on = ended_on AND cc.ends_on < upper(cp.period)
          ) THEN
            ends := pmtp_listing_fee_cover_lapses_at(ended_on, listing.time_zone, p_at);
            IF p_at < ends THEN
              RETURN QUERY SELECT 'overdue'::text, ends, ended_on;
              RETURN;
            END IF;
          END IF;
        END IF;
        RETURN QUERY SELECT 'unpaid'::text, NULL::timestamptz, NULL::date;
      END;
      $$
    `);
    // The gate, the public read, search, the jobs and the triggers keep
    // asking this, and now get the position's answer.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_standing(p_listing uuid, p_at timestamptz)
      RETURNS text LANGUAGE sql STABLE AS $$
        SELECT standing FROM pmtp_listing_fee_position(p_listing, p_at)
      $$
    `);

    /* ---------------------------------------------------------- reminders */
    // MSG-012 to MSG-020 for fees: a published listing's last period is
    // reminded once, when its lapse is within p_days, by the clock. That is
    // while the period still covers today, as before; or, once it has ended
    // and the listing is overdue, after collection resumes. A cover a
    // chargeback ended has no clock: it is reminded before that end, as
    // before, and not after it. The clock never makes a lapse earlier than
    // the cover's end, so periods ending later than p_days on are passed
    // over before it is read.
    await queryRunner.query(
      `DROP FUNCTION pmtp_listing_fee_periods_ending(timestamptz, integer, integer)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_periods_ending(p_at timestamptz, p_days integer, p_limit integer)
      RETURNS TABLE (period_id uuid, listing_id uuid, organization_id uuid, invoice_id uuid,
                     ends_on date, time_zone text, lapses_at timestamptz, ended boolean)
      LANGUAGE sql STABLE AS $$
        WITH candidate AS MATERIALIZED (
          SELECT fp.id, fp.listing_id, i.organization_id, fp.invoice_id, pr.time_zone,
                 upper(pmtp_listing_fee_period_live(fp.period, c.ends_on)) AS ends_on,
                 (p_at AT TIME ZONE pr.time_zone)::date AS today,
                 EXISTS (
                   SELECT 1 FROM listing_fee_chargebacks cc
                     JOIN listing_fee_periods cp ON cp.invoice_id = cc.invoice_id
                    WHERE cc.listing_id = fp.listing_id
                      AND cc.ends_on = upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
                      AND cc.ends_on < upper(cp.period)
                 ) AS charged_back
            FROM listing_fee_periods fp
            JOIN listing_fee_invoices i ON i.id = fp.invoice_id
            JOIN listings l ON l.id = fp.listing_id
            JOIN properties pr ON pr.id = l.property_id
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
           WHERE l.status = 'published' AND pr.time_zone IS NOT NULL
             AND NOT isempty(pmtp_listing_fee_period_live(fp.period, c.ends_on))
             AND upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
                 <= (p_at AT TIME ZONE pr.time_zone)::date + p_days
             AND NOT EXISTS (
               SELECT 1 FROM listing_fee_periods later
                 LEFT JOIN listing_fee_chargebacks lc ON lc.invoice_id = later.invoice_id
                WHERE later.listing_id = fp.listing_id AND later.id <> fp.id
                  AND pmtp_listing_fee_period_live(later.period, lc.ends_on)
                      @> upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
             )
             AND NOT EXISTS (SELECT 1 FROM listing_fee_reminders r WHERE r.period_id = fp.id)
        )
        SELECT k.id, k.listing_id, k.organization_id, k.invoice_id, k.ends_on, k.time_zone,
               x.lapses_at, k.ends_on <= k.today
          FROM candidate k
          CROSS JOIN LATERAL (
            SELECT CASE WHEN k.charged_back
                        THEN k.ends_on::timestamp AT TIME ZONE k.time_zone
                        ELSE pmtp_listing_fee_cover_lapses_at(k.ends_on, k.time_zone, p_at)
                   END AS lapses_at
          ) x
         WHERE p_at < x.lapses_at
           AND (x.lapses_at AT TIME ZONE k.time_zone)::date <= k.today + p_days
         ORDER BY k.id
         LIMIT p_limit
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. This migration holds no records: it restores the
    // functions it replaced, and the earlier rule with them.
    await queryRunner.query(
      `DROP FUNCTION pmtp_listing_fee_periods_ending(timestamptz, integer, integer)`,
    );
    await queryRunner.query(PERIODS_ENDING_BEFORE);
    await queryRunner.query(STANDING_BEFORE);
    await queryRunner.query(`DROP FUNCTION pmtp_listing_fee_position(uuid, timestamptz)`);
    await queryRunner.query(
      `DROP FUNCTION pmtp_listing_fee_cover_lapses_at(date, text, timestamptz)`,
    );
    await queryRunner.query(DUNNING_CLOCK_BEFORE);
    await queryRunner.query(
      `DROP FUNCTION pmtp_fee_clock_reaches(timestamptz, timestamptz, timestamptz)`,
    );
  }
}
