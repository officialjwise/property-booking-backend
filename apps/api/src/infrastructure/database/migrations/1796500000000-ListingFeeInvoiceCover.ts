import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 7 (ADR-0010, settled 2026-12-14, FEE-021): a listing is
 * invoiced for the earliest dates it does not cover, so an invoice may now
 * start on a date an earlier, charged-back invoice also started on.
 *
 * `listing_fee_invoices_one_per_period` was a unique index on
 * (listing_id, period_start) over invoices not void. It cannot see a
 * chargeback, so it refused two cases the product owner's answer requires:
 *   - a period charged back on its own first day, invoiced again from that
 *     day;
 *   - a renewal charged back before it began, invoiced again from the day it
 *     would have begun.
 * And it let through what it was there to stop: an invoice for dates a paid
 * period still covers, if only it started on another day.
 *
 * It becomes a check with the same name, refusing with SQLSTATE 23P01 an
 * invoice not void whose dates another invoice of the listing still covers:
 *   - an issued invoice covers its whole period;
 *   - a paid one covers what its period still covers after any chargeback
 *     (`pmtp_listing_fee_period_live`, FEE-019);
 *   - a void one covers nothing.
 *
 * **It takes no lock, and is safe only because of
 * `listing_fee_invoices_one_open`.** One issued invoice per listing at a
 * time means two inserts for one listing never both pass this check: the
 * second waits on the first's entry in that unique index. A payment only
 * turns an invoice this check already counts as covering into a paid one,
 * and a chargeback only narrows what is covered, so neither can make a
 * stale read let an overlap through. The same coupling holds
 * `listing_fee_periods_no_overlap`; `docs/architecture/invariants.md`,
 * INV-B, records both. Relax `one_open` and this check stops being safe.
 */
export class ListingFeeInvoiceCover1796500000000 implements MigrationInterface {
  name = 'ListingFeeInvoiceCover1796500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX listing_fee_invoices_one_per_period`);
    // A lookup by listing and start, which the unique index served.
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_listing_period_idx ON listing_fee_invoices (listing_id, period_start)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_invoices_cover_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status <> 'void' AND EXISTS (
          SELECT 1
            FROM listing_fee_invoices i
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = i.id
           WHERE i.listing_id = NEW.listing_id
             AND i.id <> NEW.id
             AND i.status <> 'void'
             AND CASE i.status
                   WHEN 'paid' THEN pmtp_listing_fee_period_live(
                                      daterange(i.period_start, i.period_end, '[)'), c.ends_on)
                   ELSE daterange(i.period_start, i.period_end, '[)')
                 END && daterange(NEW.period_start, NEW.period_end, '[)')
        ) THEN
          RAISE EXCEPTION 'an invoice is never issued for dates another invoice of the listing still covers'
            USING ERRCODE = '23P01', CONSTRAINT = 'listing_fee_invoices_one_per_period';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    // Insert only: an invoice's dates never change (listing_fee_invoices_figures_fixed).
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_invoices_one_per_period
        BEFORE INSERT ON listing_fee_invoices
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_invoices_cover_guard()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. The unique index cannot hold two invoices not void
    // that start on one day, which this migration allows after a chargeback.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM listing_fee_invoices WHERE status <> 'void'
           GROUP BY listing_id, period_start HAVING count(*) > 1
        ) THEN
          RAISE EXCEPTION 'Cannot revert ListingFeeInvoiceCover1796500000000: a listing holds two invoices, not void, for periods starting on one day, after a chargeback. The unique index this restores cannot hold them.';
        END IF;
      END $$
    `);
    await queryRunner.query(
      `DROP TRIGGER listing_fee_invoices_one_per_period ON listing_fee_invoices`,
    );
    await queryRunner.query(`DROP FUNCTION pmtp_listing_fee_invoices_cover_guard()`);
    await queryRunner.query(`DROP INDEX listing_fee_invoices_listing_period_idx`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX listing_fee_invoices_one_per_period
        ON listing_fee_invoices (listing_id, period_start) WHERE status <> 'void'
    `);
  }
}
