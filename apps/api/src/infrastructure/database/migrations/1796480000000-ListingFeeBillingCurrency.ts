import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 6 (ADR-0010, settled 2026-12-13, FEE-018): a listing fee is
 * no longer tied to the listing's price currency.
 *
 * Fees are scheduled per intent, and quoted and invoiced in the platform's
 * billing currency, which is configured. A listing's price currency does not
 * change what its organization owes, so repricing avoids nothing. No
 * conversion and no exchange rate enters an invoice or the ledger: an
 * invoice carries its fee's own currency, through the composite foreign key
 * slice 3 already has.
 *
 * Everything slice 3 and slice 5 keyed by intent and currency is keyed by
 * intent alone:
 *   - one fee per intent per instant (`listing_fees_one_per_instant`);
 *   - the advisory lock a fee change, an invoice and a publication take;
 *   - the fee in force at an invoice's instant (`fee_in_force`);
 *   - a fee change never reaching back over an invoice already issued, or a
 *     first fee over a publication already made;
 *   - a listing's fee standing, and the two batch readers the fee jobs use.
 *
 * Nothing is live and no fee is scheduled anywhere deployed, so no stored
 * fee is reinterpreted. A development database that holds two fees for one
 * intent at one instant, in two currencies, cannot satisfy the new
 * uniqueness; the migration refuses it rather than choose between them.
 */
export class ListingFeeBillingCurrency1796480000000 implements MigrationInterface {
  name = 'ListingFeeBillingCurrency1796480000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM listing_fees GROUP BY intent, effective_from HAVING count(*) > 1
        ) THEN
          RAISE EXCEPTION 'listing_fees holds two fees for one intent at one instant in different currencies; a fee is now per intent alone. Resolve them by hand before migrating.';
        END IF;
      END $$
    `);

    await queryRunner.query(`
      ALTER TABLE listing_fees
        DROP CONSTRAINT listing_fees_one_per_instant,
        ADD CONSTRAINT listing_fees_one_per_instant UNIQUE (intent, effective_from)
    `);
    await queryRunner.query(`DROP INDEX listing_fee_invoices_schedule_idx`);
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_schedule_idx ON listing_fee_invoices (intent, issued_at)`,
    );

    // One lock per intent: what a fee change, an invoice and a publication of
    // that intent take before any of them checks the others.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_lock(p_intent text) RETURNS void
      LANGUAGE sql AS $$
        SELECT pg_advisory_xact_lock(hashtextextended('listing_fee:' || p_intent, 0))
      $$
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fees_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a listing fee is never changed or deleted: schedule a new one'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_immutable';
        END IF;
        PERFORM pmtp_listing_fee_lock(NEW.intent);
        IF EXISTS (
          SELECT 1 FROM listing_fee_invoices
           WHERE intent = NEW.intent AND issued_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a fee may not take effect at or before an invoice already issued under another'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_issued_invoice';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM listing_fees
           WHERE intent = NEW.intent AND effective_from <= NEW.effective_from
        ) AND EXISTS (
          SELECT 1 FROM listings
           WHERE intent = NEW.intent AND status = 'published'
             AND published_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a first fee may not take effect at or before a publication already made'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_publication';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_invoices_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        in_force uuid;
        listing  record;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an invoice is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'issued' THEN
            RAISE EXCEPTION 'an invoice is issued before it is paid or voided'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
          END IF;
          SELECT organization_id, intent INTO listing FROM listings WHERE id = NEW.listing_id;
          IF listing.organization_id IS DISTINCT FROM NEW.organization_id
             OR listing.intent IS DISTINCT FROM NEW.intent THEN
            RAISE EXCEPTION 'an invoice is the listing organization''s, for the listing''s intent'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_listing_matches';
          END IF;
          PERFORM pmtp_listing_fee_lock(NEW.intent);
          SELECT id INTO in_force FROM listing_fees
           WHERE intent = NEW.intent AND effective_from <= NEW.issued_at
           ORDER BY effective_from DESC LIMIT 1;
          IF in_force IS DISTINCT FROM NEW.listing_fee_id THEN
            RAISE EXCEPTION 'an invoice carries the fee in force at the instant it is issued'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_fee_in_force';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.intent <> OLD.intent
           OR NEW.listing_fee_id <> OLD.listing_fee_id OR NEW.currency <> OLD.currency
           OR NEW.fee_amount_minor <> OLD.fee_amount_minor OR NEW.tax_treatment <> OLD.tax_treatment
           OR NEW.tax_amount_minor <> OLD.tax_amount_minor
           OR NEW.total_amount_minor <> OLD.total_amount_minor
           OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
           OR NEW.time_zone <> OLD.time_zone OR NEW.provider <> OLD.provider
           OR NEW.provider_reference <> OLD.provider_reference OR NEW.issue_key <> OLD.issue_key
           OR NEW.issued_by <> OLD.issued_by OR NEW.issued_at <> OLD.issued_at THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF OLD.status <> 'issued' OR NEW.status NOT IN ('paid', 'void') THEN
          RAISE EXCEPTION 'an invoice is settled once: issued to paid, or issued to void'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listings_publish_needs_fee() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published' THEN
          PERFORM pmtp_listing_fee_lock(NEW.intent);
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
        -- Fees only ever grow and are never removed, so the first one marks
        -- when this intent began to owe. The listing's price currency plays
        -- no part (FEE-018).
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
          SELECT 1 FROM listing_fee_periods WHERE listing_id = p_listing AND period @> today
        ) THEN
          RETURN 'paid';
        END IF;
        IF listing.status = 'published' AND listing.published_at < begins
           AND today < ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date THEN
          RETURN 'response_window';
        END IF;
        RETURN 'unpaid';
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listings_fee_lapsed(p_at timestamptz, p_limit integer)
      RETURNS TABLE (listing_id uuid) LANGUAGE sql STABLE AS $$
        SELECT l.id FROM listings l
         WHERE l.status = 'published'
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.effective_from <= p_at)
           AND pmtp_listing_fee_standing(l.id, p_at) = 'unpaid'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listings_fee_uninvoiced(p_at timestamptz, p_limit integer)
      RETURNS TABLE (listing_id uuid, fees_begin timestamptz) LANGUAGE sql STABLE AS $$
        SELECT l.id,
               (SELECT min(f.effective_from) FROM listing_fees f WHERE f.intent = l.intent)
          FROM listings l
         WHERE l.status = 'published'
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.effective_from <= p_at)
           AND NOT EXISTS (SELECT 1 FROM listing_fee_invoices i
                            WHERE i.listing_id = l.id AND i.status = 'issued')
           AND pmtp_listing_fee_standing(l.id, p_at) = 'response_window'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);

    // Nothing calls the per-currency lock any longer.
    await queryRunner.query(`DROP FUNCTION pmtp_listing_fee_lock(text, text)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. The slice 5 functions are restored as they were.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_lock(p_intent text, p_currency text) RETURNS void
      LANGUAGE sql AS $$
        SELECT pg_advisory_xact_lock(hashtextextended('listing_fee:' || p_intent || ':' || p_currency, 0))
      $$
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
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_invoices_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        in_force uuid;
        listing  record;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an invoice is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'issued' THEN
            RAISE EXCEPTION 'an invoice is issued before it is paid or voided'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
          END IF;
          SELECT organization_id, intent INTO listing FROM listings WHERE id = NEW.listing_id;
          IF listing.organization_id IS DISTINCT FROM NEW.organization_id
             OR listing.intent IS DISTINCT FROM NEW.intent THEN
            RAISE EXCEPTION 'an invoice is the listing organization''s, for the listing''s intent'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_listing_matches';
          END IF;
          PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.currency);
          SELECT id INTO in_force FROM listing_fees
           WHERE intent = NEW.intent AND currency = NEW.currency AND effective_from <= NEW.issued_at
           ORDER BY effective_from DESC LIMIT 1;
          IF in_force IS DISTINCT FROM NEW.listing_fee_id THEN
            RAISE EXCEPTION 'an invoice carries the fee in force at the instant it is issued'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_fee_in_force';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.intent <> OLD.intent
           OR NEW.listing_fee_id <> OLD.listing_fee_id OR NEW.currency <> OLD.currency
           OR NEW.fee_amount_minor <> OLD.fee_amount_minor OR NEW.tax_treatment <> OLD.tax_treatment
           OR NEW.tax_amount_minor <> OLD.tax_amount_minor
           OR NEW.total_amount_minor <> OLD.total_amount_minor
           OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
           OR NEW.time_zone <> OLD.time_zone OR NEW.provider <> OLD.provider
           OR NEW.provider_reference <> OLD.provider_reference OR NEW.issue_key <> OLD.issue_key
           OR NEW.issued_by <> OLD.issued_by OR NEW.issued_at <> OLD.issued_at THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF OLD.status <> 'issued' OR NEW.status NOT IN ('paid', 'void') THEN
          RAISE EXCEPTION 'an invoice is settled once: issued to paid, or issued to void'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listings_publish_needs_fee() RETURNS trigger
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
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_standing(p_listing uuid, p_at timestamptz)
      RETURNS text LANGUAGE plpgsql STABLE AS $$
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
        IF listing.price_currency IS NULL THEN
          RETURN 'not_owed';
        END IF;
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
        IF listing.status = 'published' AND listing.published_at < begins
           AND today < ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date THEN
          RETURN 'response_window';
        END IF;
        RETURN 'unpaid';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listings_fee_lapsed(p_at timestamptz, p_limit integer)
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
      CREATE OR REPLACE FUNCTION pmtp_listings_fee_uninvoiced(p_at timestamptz, p_limit integer)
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
    await queryRunner.query(`DROP FUNCTION pmtp_listing_fee_lock(text)`);
    await queryRunner.query(`DROP INDEX listing_fee_invoices_schedule_idx`);
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_schedule_idx ON listing_fee_invoices (intent, currency, issued_at)`,
    );
    await queryRunner.query(`
      ALTER TABLE listing_fees
        DROP CONSTRAINT listing_fees_one_per_instant,
        ADD CONSTRAINT listing_fees_one_per_instant UNIQUE (intent, currency, effective_from)
    `);
  }
}
