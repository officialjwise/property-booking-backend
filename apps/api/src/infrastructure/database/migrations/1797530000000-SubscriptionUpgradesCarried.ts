import type { MigrationInterface, QueryRunner } from 'typeorm';

/** As `SubscriptionEndingsAndPauses1797500000000` replaced it: what `down` restores. */
const ORGANIZATION_ENTITLEMENTS_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_organization_entitlements(p_organization uuid, p_at timestamptz)
      RETURNS TABLE (
        subscription_id      uuid,
        plan_version_id      uuid,
        standing             text,
        covered_until        date,
        entitled_until       timestamptz,
        promoted_placements  text[],
        analytics_depth      text,
        feed_access          boolean,
        staff_seats          integer
      )
      LANGUAGE sql STABLE AS $$
        SELECT s.id, v.id, coalesce(c.now_kind, 'dunning'), c.covered_until, c.ends_at,
               v.promoted_placements, v.analytics_depth, v.feed_access, v.staff_seats
          FROM organization_subscriptions s
          CROSS JOIN LATERAL pmtp_subscription_cover(s.id, p_at) c
          JOIN subscription_plan_versions v
            ON v.id = coalesce(c.now_plan_version_id, s.scheduled_plan_version_id, s.plan_version_id)
         WHERE s.organization_id = p_organization AND s.state = 'live'
           AND (c.now_kind IS NOT NULL
                OR (p_at >= (c.covered_until::timestamp AT TIME ZONE 'UTC') AND p_at < c.ends_at))
      $$
`;

/**
 * ADR-0010, as the product owner settled it later still on 2026-12-15: **an
 * upgrade is carried by one invoice at its price before a downgrade takes
 * effect** (ADS-021, ADS-022, ADS-023, ADS-025). A downgrade asked for before
 * an invoice has charged the upgraded price applies from the invoice after the
 * one that first charges it, not from the next one. An upgrade therefore
 * always costs at least one month at the dearer rate.
 *
 * The window the product owner accepted, one partial month of the difference
 * once, by upgrading and cancelling before the next invoice, is unchanged.
 * Upgrading and changing back, repeated monthly, was never accepted: each
 * repeat bought another partial month of the difference, with no bound.
 *
 * - `organization_subscriptions.scheduled_from`: the first month a scheduled
 *   change applies to, when that is not the next month invoiced. Null means
 *   the next month, as every change scheduled before this migration does, so
 *   no row needs a value.
 * - `subscription_invoices_upgrade_carried`: while a subscription stands at a
 *   version dearer per month than the one its latest month or trial was
 *   granted at, no invoice for it is at a cheaper version. An upgrade raises a
 *   month already granted, and a paid invoice grants the next at its own
 *   version, so that is exactly the time between an upgrade and the payment of
 *   the first invoice at its price. A promotion that has ended by the month's
 *   first day is billed at its plan's standard version (ADS-026), whatever its
 *   price; that is not a downgrade, and is let through.
 * - `pmtp_organization_entitlements` keeps its signature. In the dunning
 *   sequence of an unpaid month, nothing covers the present and the month's
 *   version is the one it is invoiced at: the scheduled change only from the
 *   month it applies to, and otherwise the subscription's own.
 */
export class SubscriptionUpgradesCarried1797530000000 implements MigrationInterface {
  name = 'SubscriptionUpgradesCarried1797530000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organization_subscriptions
        ADD COLUMN scheduled_from date,
        ADD CONSTRAINT organization_subscriptions_scheduled_from_names_a_change
          CHECK (scheduled_from IS NULL OR scheduled_plan_version_id IS NOT NULL)
    `);

    // Under the subscription's row lock, which `subscription_invoices_guarded`
    // takes before this runs, as every writer of its invoices and periods does.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_invoices_upgrade_carried() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        standing record;
        granted  record;
        billed   record;
      BEGIN
        SELECT v.plan_id, v.price_minor, v.currency, v.ends_at INTO standing
          FROM organization_subscriptions s
          JOIN subscription_plan_versions v ON v.id = s.plan_version_id
         WHERE s.id = NEW.subscription_id;
        -- The version the latest month, or the trial, was granted at: what an
        -- upgrade since has not yet been charged for.
        SELECT v.price_minor, v.currency INTO granted
          FROM subscription_periods p
          JOIN subscription_plan_versions v ON v.id = p.plan_version_id
         WHERE p.subscription_id = NEW.subscription_id
         ORDER BY lower(p.period) DESC, p.granted_at DESC
         LIMIT 1;
        IF NOT FOUND OR granted.currency IS DISTINCT FROM standing.currency
           OR granted.price_minor >= standing.price_minor THEN
          RETURN NEW;
        END IF;
        SELECT v.plan_id, v.price_minor, v.currency, v.ends_at INTO billed
          FROM subscription_plan_versions v WHERE v.id = NEW.plan_version_id;
        IF billed.currency = standing.currency AND billed.price_minor < standing.price_minor
           AND NOT (billed.plan_id = standing.plan_id AND billed.ends_at IS NULL
                    AND standing.ends_at IS NOT NULL
                    AND standing.ends_at <= (NEW.period_start::timestamp AT TIME ZONE 'UTC')) THEN
          RAISE EXCEPTION 'an upgrade is carried by one invoice at its price before a cheaper version is invoiced'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_upgrade_carried';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_invoices_upgrade_carried
        BEFORE INSERT ON subscription_invoices
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_invoices_upgrade_carried()
    `);

    // Same signature and columns as before. Covered by a period now: its
    // version, raised by any upgrade in force. Past the cover and within its
    // days: the version the unpaid month is invoiced at, which is the
    // scheduled change only from the month it applies to. In a gap a
    // chargeback left before a later period: nothing.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_organization_entitlements(p_organization uuid, p_at timestamptz)
      RETURNS TABLE (
        subscription_id      uuid,
        plan_version_id      uuid,
        standing             text,
        covered_until        date,
        entitled_until       timestamptz,
        promoted_placements  text[],
        analytics_depth      text,
        feed_access          boolean,
        staff_seats          integer
      )
      LANGUAGE sql STABLE AS $$
        SELECT s.id, v.id, coalesce(c.now_kind, 'dunning'), c.covered_until, c.ends_at,
               v.promoted_placements, v.analytics_depth, v.feed_access, v.staff_seats
          FROM organization_subscriptions s
          CROSS JOIN LATERAL pmtp_subscription_cover(s.id, p_at) c
          JOIN subscription_plan_versions v
            ON v.id = coalesce(c.now_plan_version_id,
                               CASE WHEN s.scheduled_from IS NULL OR s.scheduled_from <= c.covered_until
                                    THEN s.scheduled_plan_version_id END,
                               s.plan_version_id)
         WHERE s.organization_id = p_organization AND s.state = 'live'
           AND (c.now_kind IS NOT NULL
                OR (p_at >= (c.covered_until::timestamp AT TIME ZONE 'UTC') AND p_at < c.ends_at))
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. A downgrade waiting for its month is a decision the
    // earlier schema cannot hold: reverting would apply it a month early, to
    // an invoice the organization has not yet been charged the upgrade by.
    // Refused while any waits, rather than move it.
    await queryRunner.query(`
      DO $$
      DECLARE
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM organization_subscriptions WHERE scheduled_from IS NOT NULL;
        IF n > 0 THEN
          RAISE EXCEPTION 'Cannot revert SubscriptionUpgradesCarried1797530000000 while it holds records the earlier schema cannot: % downgrade(s) waiting for an upgrade to be carried. Records are never dropped or rewritten to revert a migration; revert on a database without them.',
            n
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(ORGANIZATION_ENTITLEMENTS_BEFORE);
    await queryRunner.query(`
      DROP TRIGGER subscription_invoices_upgrade_carried ON subscription_invoices;
      DROP FUNCTION pmtp_subscription_invoices_upgrade_carried();
      ALTER TABLE organization_subscriptions
        DROP CONSTRAINT organization_subscriptions_scheduled_from_names_a_change,
        DROP COLUMN scheduled_from;
    `);
  }
}
