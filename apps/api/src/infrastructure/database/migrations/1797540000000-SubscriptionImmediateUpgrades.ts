import type { MigrationInterface, QueryRunner } from 'typeorm';

/** As `SubscriptionUpgradesCarried1797530000000` replaced it: what `down` restores. */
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
            ON v.id = coalesce(c.now_plan_version_id,
                               CASE WHEN s.scheduled_from IS NULL OR s.scheduled_from <= c.covered_until
                                    THEN s.scheduled_plan_version_id END,
                               s.plan_version_id)
         WHERE s.organization_id = p_organization AND s.state = 'live'
           AND (c.now_kind IS NOT NULL
                OR (p_at >= (c.covered_until::timestamp AT TIME ZONE 'UTC') AND p_at < c.ends_at))
      $$
`;

/**
 * ADR-0010, as the product owner settled it on 2026-12-16: **an immediate
 * upgrade belongs to the organization, once until it is paid for**
 * (ADS-021, ADS-022, ADS-023, ADS-025).
 *
 * The window the product owner accepted was "upgrade and cancel, once".
 * Cancelling and subscribing again repeated it every month at the full
 * difference, which is the unbounded loophole by another door. So the grace
 * belongs to the organization, not the subscription: an organization that has
 * taken an immediate upgrade, and has not paid an invoice at the upgraded
 * price since, does not get its next upgrade at once. That upgrade waits for
 * its invoice, as a change from the next month, and is in force once that
 * invoice is paid. One flag, checked once.
 *
 * - `subscription_immediate_upgrades`: one row for each upgrade an
 *   organization took at once, with the version, the subscription, who and
 *   when. It is carried, once, by an invoice of the organization paid since,
 *   not charged back, at that version's price or dearer in its currency, or
 *   at its plan's standard version once it was a promotion that has ended
 *   (ADS-026, as the carry rule reads it). The flag is a row not yet carried:
 *   `_one_uncarried` holds one per organization, whatever its subscriptions.
 *   A subscription's end changes nothing here, so cancelling and subscribing
 *   again does not reset it.
 * - `organization_subscriptions_upgrade_recorded`, checked at commit: a live
 *   subscription stands at a version dearer, in the same currency, than its
 *   latest month or trial was granted at (an upgrade no invoice has carried
 *   yet, as the carry rule reads it) only as its organization's uncarried
 *   immediate upgrade, which names it and that version. So no path grants an
 *   upgrade at once without spending the flag.
 * - `pmtp_organization_entitlements` keeps its signature. In the dunning
 *   sequence of an unpaid month, an upgrade waiting for its invoice is not
 *   held: the month grants the subscription's own version until it is paid.
 *
 * The migration records the upgrade each live subscription holds uncarried
 * now, so the check holds from the start. Production has none: nobody can
 * subscribe while fee collection is off.
 */
export class SubscriptionImmediateUpgrades1797540000000 implements MigrationInterface {
  name = 'SubscriptionImmediateUpgrades1797540000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE subscription_immediate_upgrades (
        id                     uuid         PRIMARY KEY,
        organization_id        uuid         NOT NULL REFERENCES organizations (id),
        subscription_id        uuid         NOT NULL REFERENCES organization_subscriptions (id),
        upgraded_to            uuid         NOT NULL REFERENCES subscription_plan_versions (id),
        taken_at               timestamptz  NOT NULL,
        taken_by               uuid         NOT NULL REFERENCES users (id),
        carried_by_invoice_id  uuid         REFERENCES subscription_invoices (id),
        carried_at             timestamptz,
        CONSTRAINT subscription_immediate_upgrades_carried_whole
          CHECK ((carried_by_invoice_id IS NULL) = (carried_at IS NULL))
      )
    `);
    // The flag: one immediate upgrade not yet carried, per organization.
    await queryRunner.query(`
      CREATE UNIQUE INDEX subscription_immediate_upgrades_one_uncarried
        ON subscription_immediate_upgrades (organization_id) WHERE carried_at IS NULL
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_immediate_upgrades_organization_idx ON subscription_immediate_upgrades (organization_id, taken_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_immediate_upgrades_subscription_idx ON subscription_immediate_upgrades (subscription_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_immediate_upgrades_upgraded_to_idx ON subscription_immediate_upgrades (upgraded_to)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_immediate_upgrades_taken_by_idx ON subscription_immediate_upgrades (taken_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_immediate_upgrades_carried_by_idx ON subscription_immediate_upgrades (carried_by_invoice_id)`,
    );

    // Whether an invoice carries an immediate upgrade: the organization's,
    // paid since the upgrade, and not charged back, at the upgraded version's
    // price or dearer in its currency. A promotion that has ended by the
    // invoice's month is billed at its plan's standard version (ADS-026),
    // whatever that costs, and that invoice carries it, as the carry rule's
    // guard lets it through. Amounts in two currencies are not compared.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_upgrade_carried_by(
        p_organization uuid, p_upgraded_to uuid, p_taken_at timestamptz, p_invoice uuid)
      RETURNS boolean
      LANGUAGE sql STABLE AS $$
        SELECT EXISTS (
          SELECT 1
            FROM subscription_invoices i
            JOIN subscription_plan_versions billed ON billed.id = i.plan_version_id
            JOIN subscription_plan_versions taken ON taken.id = p_upgraded_to
           WHERE i.id = p_invoice
             AND i.organization_id = p_organization
             AND i.status = 'paid' AND i.paid_at >= p_taken_at
             AND NOT EXISTS (SELECT 1 FROM subscription_chargebacks c WHERE c.invoice_id = i.id)
             AND billed.currency = taken.currency
             AND (billed.price_minor >= taken.price_minor
                  OR (billed.plan_id = taken.plan_id AND billed.ends_at IS NULL
                      AND taken.ends_at IS NOT NULL
                      AND taken.ends_at <= (i.period_start::timestamp AT TIME ZONE 'UTC'))))
      $$
    `);

    // A record, born uncarried on a subscription of its own organization,
    // carried once by an invoice that carries it, and otherwise never
    // changed or deleted.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_immediate_upgrades_guard() RETURNS trigger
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
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_immediate_upgrades_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_immediate_upgrades
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_immediate_upgrades_guard()
    `);

    // Checked at commit, on the subscription as it then stands. An upgrade no
    // invoice has carried yet is the carry rule's: the subscription stands at
    // a version dearer, in the same currency, than its latest month or trial
    // was granted at.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_organization_subscription_upgrade_recorded() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        standing record;
      BEGIN
        SELECT s.id, s.organization_id, s.plan_version_id, s.state, v.price_minor, v.currency
          INTO standing
          FROM organization_subscriptions s
          JOIN subscription_plan_versions v ON v.id = s.plan_version_id
         WHERE s.id = NEW.id;
        IF standing.state IS DISTINCT FROM 'live' THEN
          RETURN NULL;
        END IF;
        IF EXISTS (
             SELECT 1
               FROM (SELECT v.price_minor, v.currency
                       FROM subscription_periods p
                       JOIN subscription_plan_versions v ON v.id = p.plan_version_id
                      WHERE p.subscription_id = standing.id
                      ORDER BY lower(p.period) DESC, p.granted_at DESC
                      LIMIT 1) granted
              WHERE granted.currency = standing.currency
                AND granted.price_minor < standing.price_minor)
           AND NOT EXISTS (
             SELECT 1 FROM subscription_immediate_upgrades u
              WHERE u.organization_id = standing.organization_id
                AND u.subscription_id = standing.id
                AND u.upgraded_to = standing.plan_version_id
                AND u.carried_at IS NULL) THEN
          RAISE EXCEPTION 'a subscription stands at an upgrade no invoice has carried only as its organization''s one immediate upgrade'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_upgrade_recorded';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER organization_subscriptions_upgrade_recorded
        AFTER INSERT OR UPDATE ON organization_subscriptions DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_organization_subscription_upgrade_recorded()
    `);

    // The upgrade each live subscription holds uncarried now: when and by
    // whom, from its latest raise, or an ending the first rule of 2026-12-15
    // recorded; failing both, the migration's instant and whoever subscribed.
    await queryRunner.query(`
      INSERT INTO subscription_immediate_upgrades
        (id, organization_id, subscription_id, upgraded_to, taken_at, taken_by)
      SELECT gen_random_uuid(), s.organization_id, s.id, s.plan_version_id,
             coalesce(taken.at, now()), coalesce(taken.by, s.started_by)
        FROM organization_subscriptions s
        JOIN subscription_plan_versions standing ON standing.id = s.plan_version_id
        CROSS JOIN LATERAL (
          SELECT v.price_minor, v.currency
            FROM subscription_periods p
            JOIN subscription_plan_versions v ON v.id = p.plan_version_id
           WHERE p.subscription_id = s.id
           ORDER BY lower(p.period) DESC, p.granted_at DESC
           LIMIT 1) granted
        LEFT JOIN LATERAL (
          SELECT r.at, r.by FROM (
            SELECT u.effective_at AS at, u.recorded_by AS by
              FROM subscription_period_upgrades u
             WHERE u.subscription_id = s.id AND u.upgraded_to = s.plan_version_id
            UNION ALL
            SELECT e.recorded_at, e.recorded_by
              FROM subscription_period_endings e
             WHERE e.subscription_id = s.id AND e.upgraded_to = s.plan_version_id) r
           ORDER BY r.at DESC
           LIMIT 1) taken ON true
       WHERE s.state = 'live'
         AND granted.currency = standing.currency
         AND granted.price_minor < standing.price_minor
    `);

    // Same signature and columns as before. In the dunning sequence of an
    // unpaid month, a change waiting for that month is its version, unless it
    // is dearer than the subscription's own: an upgrade waiting for its
    // invoice is in force only once that invoice is paid.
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
          JOIN subscription_plan_versions own ON own.id = s.plan_version_id
          LEFT JOIN subscription_plan_versions waiting ON waiting.id = s.scheduled_plan_version_id
          JOIN subscription_plan_versions v
            ON v.id = coalesce(c.now_plan_version_id,
                               CASE WHEN (s.scheduled_from IS NULL OR s.scheduled_from <= c.covered_until)
                                         AND NOT (waiting.currency = own.currency
                                                  AND waiting.price_minor > own.price_minor)
                                    THEN s.scheduled_plan_version_id END,
                               s.plan_version_id)
         WHERE s.organization_id = p_organization AND s.state = 'live'
           AND (c.now_kind IS NOT NULL
                OR (p_at >= (c.covered_until::timestamp AT TIME ZONE 'UTC') AND p_at < c.ends_at))
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. An immediate upgrade is a record of capability given
    // before it was paid for, and the flag that stops a second: reverting
    // would drop both. Refused while any exists, rather than lose one.
    await queryRunner.query(`
      DO $$
      DECLARE
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM subscription_immediate_upgrades;
        IF n > 0 THEN
          RAISE EXCEPTION 'Cannot revert SubscriptionImmediateUpgrades1797540000000 while it holds records the earlier schema cannot: % immediate upgrade(s). Records are never dropped or rewritten to revert a migration; revert on a database without them.',
            n
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(ORGANIZATION_ENTITLEMENTS_BEFORE);
    await queryRunner.query(`
      DROP TRIGGER organization_subscriptions_upgrade_recorded ON organization_subscriptions;
      DROP FUNCTION pmtp_organization_subscription_upgrade_recorded();
      DROP TABLE subscription_immediate_upgrades;
      DROP FUNCTION pmtp_subscription_immediate_upgrades_guard();
      DROP FUNCTION pmtp_subscription_upgrade_carried_by(uuid, uuid, timestamptz, uuid);
    `);
  }
}
