import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 7: the fee lapse and billing jobs walk every page.
 *
 * `pmtp_listings_fee_lapsed(at, limit)` and `pmtp_listings_fee_uninvoiced(at,
 * limit)` returned the first `limit` listings by id, and each job read one
 * page a run. A listing the billing job could not invoice stayed at the
 * head of that page, so past 200 such listings nothing behind them was ever
 * invoiced, and its fee was never asked for. The lapse job reached only one
 * page a run, so a lapsed listing past it stayed out of standing, hidden by
 * every read yet `published` in its row, until later runs reached it.
 *
 * Each takes a keyset cursor now, the last listing id the caller saw, and
 * returns the page after it. A run walks from the start to the end. The
 * two-argument forms are dropped: nothing else calls them.
 */
export class ListingFeeJobCursors1796510000000 implements MigrationInterface {
  name = 'ListingFeeJobCursors1796510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP FUNCTION pmtp_listings_fee_lapsed(timestamptz, integer)`);
    await queryRunner.query(`DROP FUNCTION pmtp_listings_fee_uninvoiced(timestamptz, integer)`);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_lapsed(p_at timestamptz, p_after uuid, p_limit integer)
      RETURNS TABLE (listing_id uuid) LANGUAGE sql STABLE AS $$
        SELECT l.id FROM listings l
         WHERE l.status = 'published'
           AND (p_after IS NULL OR l.id > p_after)
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.effective_from <= p_at)
           AND pmtp_listing_fee_standing(l.id, p_at) = 'unpaid'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_uninvoiced(p_at timestamptz, p_after uuid, p_limit integer)
      RETURNS TABLE (listing_id uuid, fees_begin timestamptz) LANGUAGE sql STABLE AS $$
        SELECT l.id,
               (SELECT min(f.effective_from) FROM listing_fees f WHERE f.intent = l.intent)
          FROM listings l
         WHERE l.status = 'published'
           AND (p_after IS NULL OR l.id > p_after)
           AND EXISTS (SELECT 1 FROM listing_fees f
                        WHERE f.intent = l.intent AND f.effective_from <= p_at)
           AND NOT EXISTS (SELECT 1 FROM listing_fee_invoices i
                            WHERE i.listing_id = l.id AND i.status = 'issued')
           AND pmtp_listing_fee_standing(l.id, p_at) = 'response_window'
         ORDER BY l.id
         LIMIT p_limit
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only: the forms ListingFeeBillingCurrency1796480000000 left.
    await queryRunner.query(`DROP FUNCTION pmtp_listings_fee_lapsed(timestamptz, uuid, integer)`);
    await queryRunner.query(
      `DROP FUNCTION pmtp_listings_fee_uninvoiced(timestamptz, uuid, integer)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_fee_lapsed(p_at timestamptz, p_limit integer)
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
      CREATE FUNCTION pmtp_listings_fee_uninvoiced(p_at timestamptz, p_limit integer)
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
  }
}
