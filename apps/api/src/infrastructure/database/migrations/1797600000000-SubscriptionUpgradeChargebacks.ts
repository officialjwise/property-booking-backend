import type { MigrationInterface, QueryRunner } from 'typeorm';

/** As `SubscriptionImmediateUpgrades1797540000000` created it: what `down` restores. */
const GUARD_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_subscription_immediate_upgrades_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an immediate upgrade is a record, and is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_immutable';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.carried_by_invoice_id IS NOT NULL OR NEW.carried_at IS NOT NULL
             OR NOT EXISTS (SELECT 1 FROM organization_subscriptions s
                             WHERE s.id = NEW.subscription_id
                               AND s.organization_id = NEW.organization_id) THEN
            RAISE EXCEPTION 'an immediate upgrade is recorded uncarried, on a subscription of its own organization'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_taken';
          END IF;
          RETURN NEW;
        END IF;
        IF OLD.carried_by_invoice_id IS NOT NULL OR NEW.carried_by_invoice_id IS NULL
           OR (NEW.id, NEW.organization_id, NEW.subscription_id, NEW.upgraded_to, NEW.taken_at,
               NEW.taken_by)
              IS DISTINCT FROM
              (OLD.id, OLD.organization_id, OLD.subscription_id, OLD.upgraded_to, OLD.taken_at,
               OLD.taken_by) THEN
          RAISE EXCEPTION 'an immediate upgrade is carried once, and nothing else about it changes'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_immutable';
        END IF;
        IF NOT pmtp_subscription_upgrade_carried_by(OLD.organization_id, OLD.upgraded_to,
                                                    OLD.taken_at, NEW.carried_by_invoice_id) THEN
          RAISE EXCEPTION 'an immediate upgrade is carried by an invoice of its organization, paid since and not charged back, at its price or dearer'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_carried_at_its_price';
        END IF;
        RETURN NEW;
      END;
      $$
`;

/**
 * The product owner, 2026-12-18: **a chargeback gives back the courtesy the
 * payment bought** (ADS-021, ADS-023, ADS-025, FEE-019).
 *
 * An immediate upgrade is the organization's flag until an invoice at its
 * price is paid (ADR-0010, 2026-12-16). If that invoice is then charged back,
 * the money came back, so the courtesy it bought goes back too. FEE-019's
 * shape: a record beside the payment, never an edit. The row the invoice
 * carried stays as it was; the chargeback records the upgrade again, beside
 * it, and the carry rule reads the new row as it read the first.
 *
 * - `reinstates_id`, `reinstated_by_chargeback_id`, `reinstated_at`: a row
 *   recorded again names the row whose carry a chargeback undid, and that
 *   chargeback. It keeps the row's organization, subscription, version,
 *   instant and person, so it is carried, as the first was, by an invoice of
 *   the organization paid since the upgrade was taken, not charged back, at
 *   its price or dearer.
 * - If such an invoice is paid already, and carries no other upgrade, the
 *   row is born carried by the earliest. Otherwise it is born uncarried: the
 *   flag again. So a payment at the upgraded price and the chargeback end the
 *   same way in either order.
 * - `_one_per_invoice`: one month at the upgraded price pays for one
 *   courtesy. Until now only one row could ever wait to be carried, so no
 *   invoice carries two.
 * - `_reinstated_once` and `_reinstated_by_one`: a carry is undone once, by
 *   one chargeback.
 * - `subscription_chargebacks_upgrade_reinstated`, checked at commit: a
 *   chargeback of an invoice that carried an upgrade has recorded it again,
 *   unless the organization's flag is set already. The flag is one per
 *   organization (`_one_uncarried`): set, it stays set, and courtesies are
 *   not counted.
 *
 * Whoever reads the flag to carry it, record it or spend it takes the
 * organization's flag lock first (`lockUpgradeFlag`), so a payment and a
 * chargeback on two subscriptions of one organization cannot each miss the
 * other.
 *
 * The migration records again every upgrade whose carry a chargeback had
 * already undone. Production has none: nobody can subscribe while fee
 * collection is off.
 */
export class SubscriptionUpgradeChargebacks1797600000000 implements MigrationInterface {
  name = 'SubscriptionUpgradeChargebacks1797600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE subscription_immediate_upgrades
        ADD COLUMN reinstates_id                uuid REFERENCES subscription_immediate_upgrades (id),
        ADD COLUMN reinstated_by_chargeback_id  uuid REFERENCES subscription_chargebacks (id),
        ADD COLUMN reinstated_at                timestamptz,
        ADD CONSTRAINT subscription_immediate_upgrades_reinstated_whole
          CHECK ((reinstates_id IS NULL) = (reinstated_by_chargeback_id IS NULL)
                 AND (reinstates_id IS NULL) = (reinstated_at IS NULL)),
        ADD CONSTRAINT subscription_immediate_upgrades_reinstated_once UNIQUE (reinstates_id),
        ADD CONSTRAINT subscription_immediate_upgrades_reinstated_by_one
          UNIQUE (reinstated_by_chargeback_id)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX subscription_immediate_upgrades_one_per_invoice
        ON subscription_immediate_upgrades (carried_by_invoice_id)
        WHERE carried_by_invoice_id IS NOT NULL
    `);

    // An upgrade taken is born uncarried, as before. An upgrade recorded
    // again names the carry its chargeback undid, keeps that row's every
    // fact, and is born uncarried or carried by an invoice the rule accepts.
    // Nothing else about any row changes but its carry, once.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_subscription_immediate_upgrades_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        undone record;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an immediate upgrade is a record, and is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_immutable';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NOT EXISTS (SELECT 1 FROM organization_subscriptions s
                          WHERE s.id = NEW.subscription_id
                            AND s.organization_id = NEW.organization_id)
             OR (NEW.reinstates_id IS NULL
                 AND (NEW.carried_by_invoice_id IS NOT NULL OR NEW.carried_at IS NOT NULL)) THEN
            RAISE EXCEPTION 'an immediate upgrade is recorded uncarried, on a subscription of its own organization'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_taken';
          END IF;
          IF NEW.reinstates_id IS NULL THEN
            RETURN NEW;
          END IF;
          SELECT u.organization_id, u.subscription_id, u.upgraded_to, u.taken_at, u.taken_by
            INTO undone
            FROM subscription_immediate_upgrades u
            JOIN subscription_chargebacks c ON c.invoice_id = u.carried_by_invoice_id
           WHERE u.id = NEW.reinstates_id AND c.id = NEW.reinstated_by_chargeback_id;
          IF NOT FOUND
             OR (NEW.organization_id, NEW.subscription_id, NEW.upgraded_to, NEW.taken_at,
                 NEW.taken_by)
                IS DISTINCT FROM
                (undone.organization_id, undone.subscription_id, undone.upgraded_to,
                 undone.taken_at, undone.taken_by) THEN
            RAISE EXCEPTION 'an upgrade is recorded again only beside the chargeback of the invoice that carried it, and exactly as it was taken'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_reinstated_by_its_chargeback';
          END IF;
          IF NEW.carried_by_invoice_id IS NOT NULL
             AND NOT pmtp_subscription_upgrade_carried_by(NEW.organization_id, NEW.upgraded_to,
                                                         NEW.taken_at, NEW.carried_by_invoice_id) THEN
            RAISE EXCEPTION 'an immediate upgrade is carried by an invoice of its organization, paid since and not charged back, at its price or dearer'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_carried_at_its_price';
          END IF;
          RETURN NEW;
        END IF;
        IF OLD.carried_by_invoice_id IS NOT NULL OR NEW.carried_by_invoice_id IS NULL
           OR (NEW.id, NEW.organization_id, NEW.subscription_id, NEW.upgraded_to, NEW.taken_at,
               NEW.taken_by, NEW.reinstates_id, NEW.reinstated_by_chargeback_id, NEW.reinstated_at)
              IS DISTINCT FROM
              (OLD.id, OLD.organization_id, OLD.subscription_id, OLD.upgraded_to, OLD.taken_at,
               OLD.taken_by, OLD.reinstates_id, OLD.reinstated_by_chargeback_id, OLD.reinstated_at) THEN
          RAISE EXCEPTION 'an immediate upgrade is carried once, and nothing else about it changes'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_immutable';
        END IF;
        IF NOT pmtp_subscription_upgrade_carried_by(OLD.organization_id, OLD.upgraded_to,
                                                    OLD.taken_at, NEW.carried_by_invoice_id) THEN
          RAISE EXCEPTION 'an immediate upgrade is carried by an invoice of its organization, paid since and not charged back, at its price or dearer'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_immediate_upgrades_carried_at_its_price';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    // Checked at commit: the courtesy goes back with the money.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_chargeback_upgrade_reinstated() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        undone record;
      BEGIN
        FOR undone IN
          SELECT u.id, u.organization_id
            FROM subscription_immediate_upgrades u
           WHERE u.carried_by_invoice_id = NEW.invoice_id
        LOOP
          IF NOT EXISTS (SELECT 1 FROM subscription_immediate_upgrades r
                          WHERE r.reinstates_id = undone.id
                            AND r.reinstated_by_chargeback_id = NEW.id)
             AND NOT EXISTS (SELECT 1 FROM subscription_immediate_upgrades f
                              WHERE f.organization_id = undone.organization_id
                                AND f.carried_at IS NULL) THEN
            RAISE EXCEPTION 'a chargeback of the invoice that carried an immediate upgrade records the upgrade again, unless the organization''s flag is set already'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_chargebacks_upgrade_reinstated';
          END IF;
        END LOOP;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_chargebacks_upgrade_reinstated
        AFTER INSERT ON subscription_chargebacks DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_chargeback_upgrade_reinstated()
    `);

    // Every carry a chargeback has undone already, in the order they were
    // recorded, read exactly as the application reads one now.
    await queryRunner.query(`
      DO $$
      DECLARE
        undone record;
        carrier uuid;
      BEGIN
        FOR undone IN
          SELECT u.id, u.organization_id, u.subscription_id, u.upgraded_to, u.taken_at,
                 u.taken_by, c.id AS chargeback_id, c.recorded_at AS charged_back
            FROM subscription_immediate_upgrades u
            JOIN subscription_chargebacks c ON c.invoice_id = u.carried_by_invoice_id
           WHERE NOT EXISTS (SELECT 1 FROM subscription_immediate_upgrades r
                              WHERE r.reinstates_id = u.id)
           ORDER BY c.recorded_at, c.id
        LOOP
          SELECT i.id INTO carrier
            FROM subscription_invoices i
           WHERE i.organization_id = undone.organization_id AND i.status = 'paid'
             AND NOT EXISTS (SELECT 1 FROM subscription_immediate_upgrades x
                              WHERE x.carried_by_invoice_id = i.id)
             AND pmtp_subscription_upgrade_carried_by(undone.organization_id, undone.upgraded_to,
                                                     undone.taken_at, i.id)
           ORDER BY i.paid_at, i.id
           LIMIT 1;
          IF carrier IS NULL AND EXISTS (SELECT 1 FROM subscription_immediate_upgrades f
                                          WHERE f.organization_id = undone.organization_id
                                            AND f.carried_at IS NULL) THEN
            CONTINUE;
          END IF;
          INSERT INTO subscription_immediate_upgrades
            (id, organization_id, subscription_id, upgraded_to, taken_at, taken_by,
             carried_by_invoice_id, carried_at, reinstates_id, reinstated_by_chargeback_id,
             reinstated_at)
          VALUES (gen_random_uuid(), undone.organization_id, undone.subscription_id,
                  undone.upgraded_to, undone.taken_at, undone.taken_by,
                  carrier, CASE WHEN carrier IS NULL THEN NULL ELSE now() END,
                  undone.id, undone.chargeback_id, undone.charged_back);
        END LOOP;
      END $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. An upgrade recorded again is the record that a
    // chargeback gave a courtesy back: reverting would drop it, and the flag
    // with it. Refused while any exists, rather than lose one.
    await queryRunner.query(`
      DO $$
      DECLARE
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM subscription_immediate_upgrades WHERE reinstates_id IS NOT NULL;
        IF n > 0 THEN
          RAISE EXCEPTION 'Cannot revert SubscriptionUpgradeChargebacks1797600000000 while it holds records the earlier schema cannot: % upgrade(s) recorded again after a chargeback. Records are never dropped or rewritten to revert a migration; revert on a database without them.',
            n
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(`
      DROP TRIGGER subscription_chargebacks_upgrade_reinstated ON subscription_chargebacks;
      DROP FUNCTION pmtp_subscription_chargeback_upgrade_reinstated();
    `);
    await queryRunner.query(GUARD_BEFORE);
    await queryRunner.query(`
      DROP INDEX subscription_immediate_upgrades_one_per_invoice;
      ALTER TABLE subscription_immediate_upgrades
        DROP CONSTRAINT subscription_immediate_upgrades_reinstated_by_one,
        DROP CONSTRAINT subscription_immediate_upgrades_reinstated_once,
        DROP CONSTRAINT subscription_immediate_upgrades_reinstated_whole,
        DROP COLUMN reinstated_at,
        DROP COLUMN reinstated_by_chargeback_id,
        DROP COLUMN reinstates_id;
    `);
  }
}
