import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 5, the publish gate and lapse (ADR-0010, settled
 * 2026-12-13). FEE-010, FEE-011, FEE-012, FEE-015, INV-D8.
 *
 * A listing's fee standing at an instant is one of four answers, computed in
 * one place, `pmtp_listing_fee_standing`, which the publish gate, the public
 * read, the lapse job and the triggers below all ask:
 *   - `not_owed`: no fee is in force for its intent and the currency it is
 *     priced in. Nothing is owed, and it publishes;
 *   - `paid`: a paid period covers the present, in its property's calendar;
 *   - `response_window`: it was already published when the first fee for its
 *     intent and currency took effect, and that fee's first period, one
 *     calendar month from its start, has not ended. It stays published while
 *     it is invoiced; the window is fixed by the fee, so no re-invoicing
 *     stretches it;
 *   - `unpaid`: none of these. It may not be published, and if it is, its
 *     fee has lapsed.
 *
 * INV-D8, a listing is visible only while it is in standing. The database
 * holds it three ways:
 *   - a listing becomes published only in standing `not_owed` or `paid` at
 *     its publication instant, under the same advisory lock per intent and
 *     currency a fee change takes, so a first fee and a publication racing
 *     each other are ordered (`listings_published_with_fee_paid`);
 *   - a first fee may not take effect at or before a publication already
 *     made, so no publication that saw no fee can find one in force at its
 *     own instant afterwards (`listing_fees_never_reach_publication`);
 *   - a listing is withdrawn for a lapsed fee only while it is `unpaid`, read
 *     afresh by the statement that withdraws it, so a lapse that read the
 *     periods before a renewal committed cannot take down a listing that
 *     renewal paid for (`listings_fee_lapse_only_when_unpaid`).
 *
 * The system now issues invoices too: the first invoice of a listing in its
 * response window. Such an invoice has no issuing person, so `issued_by` may
 * be null, and a new trigger keeps it fixed once set, which the slice 3
 * guard's `<>` comparison does not do for a null.
 */
export class ListingFeePublication1796470000000 implements MigrationInterface {
  name = 'ListingFeePublication1796470000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE listings
        DROP CONSTRAINT listings_withdrawal_cause_valid,
        ADD CONSTRAINT listings_withdrawal_cause_valid CHECK (
          withdrawal_cause IS NULL
          OR withdrawal_cause IN ('owner', 'gate_failure', 'moderation', 'property_archived',
                                  'fee_lapsed')
        )
    `);

    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_standing(p_listing uuid, p_at timestamptz) RETURNS text
      LANGUAGE plpgsql STABLE AS $$
      DECLARE
        listing record;
        begins  timestamptz;
        today   date;
      BEGIN
        SELECT l.intent, l.price_currency, l.status, l.published_at, p.time_zone
          INTO listing
          FROM listings l JOIN properties p ON p.id = l.property_id
         WHERE l.id = p_listing;
        IF NOT FOUND THEN
          RETURN NULL;
        END IF;
        -- A listing is invoiced in the currency it is priced in: unpriced, no fee applies.
        IF listing.price_currency IS NULL THEN
          RETURN 'not_owed';
        END IF;
        -- Fees only ever grow and are never removed, so the first one marks
        -- when this intent and currency began to owe.
        SELECT min(effective_from) INTO begins FROM listing_fees
         WHERE intent = listing.intent AND currency = listing.price_currency
           AND effective_from <= p_at;
        IF begins IS NULL THEN
          RETURN 'not_owed';
        END IF;
        IF listing.time_zone IS NULL THEN
          RETURN 'unpaid';
        END IF;
        today := (p_at AT TIME ZONE listing.time_zone)::date;
        IF EXISTS (
          SELECT 1 FROM listing_fee_periods WHERE listing_id = p_listing AND period @> today
        ) THEN
          RETURN 'paid';
        END IF;
        -- One calendar month from the fee's start, clamped at a month's end,
        -- as an invoice's period is.
        IF listing.status = 'published' AND listing.published_at < begins
           AND today < ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date THEN
          RETURN 'response_window';
        END IF;
        RETURN 'unpaid';
      END;
      $$
    `);

    // What the fee jobs work through, a batch at a time: published listings
    // owing a fee whose standing has lapsed, and those in their response
    // window with no unpaid invoice yet. Each batch moves on, because what
    // it handles leaves the set.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_lapsed(p_at timestamptz, p_limit integer)
      RETURNS TABLE (listing_id uuid) LANGUAGE sql STABLE AS $$
        SELECT l.id FROM listings l
         WHERE l.status = 'published' AND l.price_currency IS NOT NULL
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.currency = l.price_currency
                          AND f.effective_from <= p_at)
           AND pmtp_listing_fee_standing(l.id, p_at) = 'unpaid'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_uninvoiced(p_at timestamptz, p_limit integer)
      RETURNS TABLE (listing_id uuid, fees_begin timestamptz) LANGUAGE sql STABLE AS $$
        SELECT l.id,
               (SELECT min(f.effective_from) FROM listing_fees f
                 WHERE f.intent = l.intent AND f.currency = l.price_currency)
          FROM listings l
         WHERE l.status = 'published' AND l.price_currency IS NOT NULL
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.currency = l.price_currency
                          AND f.effective_from <= p_at)
           AND NOT EXISTS (SELECT 1 FROM listing_fee_invoices i
                            WHERE i.listing_id = l.id AND i.status = 'issued')
           AND pmtp_listing_fee_standing(l.id, p_at) = 'response_window'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);

    // FEE-010, INV-D8: publication in standing, ordered against a first fee.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_publish_needs_fee() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published' THEN
          IF NEW.price_currency IS NOT NULL THEN
            PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.price_currency);
          END IF;
          IF pmtp_listing_fee_standing(NEW.id, coalesce(NEW.published_at, now()))
               NOT IN ('not_owed', 'paid') THEN
            RAISE EXCEPTION 'a listing publishes only with nothing owed or a paid period covering the present'
              USING ERRCODE = '23514', CONSTRAINT = 'listings_published_with_fee_paid';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listings_published_with_fee_paid BEFORE UPDATE OF status ON listings
        FOR EACH ROW EXECUTE FUNCTION pmtp_listings_publish_needs_fee()
    `);

    // FEE-011, FEE-012, INV-D8: a lapse never outruns a renewal that committed first.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_lapse_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'withdrawn' AND NEW.withdrawal_cause = 'fee_lapsed'
           AND OLD.status IS DISTINCT FROM 'withdrawn'
           AND pmtp_listing_fee_standing(NEW.id, coalesce(NEW.withdrawn_at, now()))
                 IS DISTINCT FROM 'unpaid' THEN
          RAISE EXCEPTION 'a listing is withdrawn for its fee only while it owes one and no paid period covers the present'
            USING ERRCODE = '23514', CONSTRAINT = 'listings_fee_lapse_only_when_unpaid';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listings_fee_lapse_only_when_unpaid
        BEFORE UPDATE OF status, withdrawal_cause ON listings
        FOR EACH ROW EXECUTE FUNCTION pmtp_listings_fee_lapse_guard()
    `);

    // The slice 3 guard, and one more refusal: a first fee reaching back over a publication.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fees_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a listing fee is never changed or deleted: schedule a new one'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_immutable';
        END IF;
        PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.currency);
        IF EXISTS (
          SELECT 1 FROM listing_fee_invoices
           WHERE intent = NEW.intent AND currency = NEW.currency
             AND issued_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a fee may not take effect at or before an invoice already issued under another'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_issued_invoice';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM listing_fees
           WHERE intent = NEW.intent AND currency = NEW.currency
             AND effective_from <= NEW.effective_from
        ) AND EXISTS (
          SELECT 1 FROM listings
           WHERE intent = NEW.intent AND price_currency = NEW.currency
             AND status = 'published' AND published_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a first fee may not take effect at or before a publication already made'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_publication';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    // An invoice the system issued has no issuing person.
    await queryRunner.query(
      `ALTER TABLE listing_fee_invoices ALTER COLUMN issued_by DROP NOT NULL`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_invoices_issuer_fixed() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.issued_by IS DISTINCT FROM OLD.issued_by THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_invoices_issuer_fixed BEFORE UPDATE ON listing_fee_invoices
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_invoices_issuer_fixed()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only: fails while a system-issued invoice exists, which is
    // the point, since the slice 3 schema has no way to record one.
    await queryRunner.query(`
      DROP TRIGGER listing_fee_invoices_issuer_fixed ON listing_fee_invoices;
      DROP FUNCTION pmtp_listing_fee_invoices_issuer_fixed();
      ALTER TABLE listing_fee_invoices ALTER COLUMN issued_by SET NOT NULL;
      DROP TRIGGER listings_fee_lapse_only_when_unpaid ON listings;
      DROP FUNCTION pmtp_listings_fee_lapse_guard();
      DROP TRIGGER listings_published_with_fee_paid ON listings;
      DROP FUNCTION pmtp_listings_publish_needs_fee();
      DROP FUNCTION pmtp_listings_fee_uninvoiced(timestamptz, integer);
      DROP FUNCTION pmtp_listings_fee_lapsed(timestamptz, integer);
      DROP FUNCTION pmtp_listing_fee_standing(uuid, timestamptz);
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fees_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a listing fee is never changed or deleted: schedule a new one'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_immutable';
        END IF;
        PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.currency);
        IF EXISTS (
          SELECT 1 FROM listing_fee_invoices
           WHERE intent = NEW.intent AND currency = NEW.currency
             AND issued_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a fee may not take effect at or before an invoice already issued under another'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_issued_invoice';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      ALTER TABLE listings
        DROP CONSTRAINT listings_withdrawal_cause_valid,
        ADD CONSTRAINT listings_withdrawal_cause_valid CHECK (
          withdrawal_cause IS NULL
          OR withdrawal_cause IN ('owner', 'gate_failure', 'moderation', 'property_archived')
        )
    `);
  }
}
