import type { MigrationInterface, QueryRunner } from 'typeorm';

/** As `SubscriptionEndingsAndPauses1797500000000` created it: what `down` restores. */
const SUBSCRIPTION_COVER_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_subscription_cover(p_subscription uuid, p_at timestamptz)
      RETURNS TABLE (
        covered_until       date,
        grace_days          integer,
        ends_at             timestamptz,
        now_kind            text,
        now_plan_version_id uuid
      )
      LANGUAGE sql STABLE AS $$
        WITH periods AS (
          SELECT * FROM pmtp_subscription_live_periods(p_subscription)
        ),
        cover AS (
          SELECT coalesce(pmtp_subscription_cover_end(p_subscription),
                          (s.started_at AT TIME ZONE 'UTC')::date) AS until,
                 s.cancel_at_period_end
            FROM organization_subscriptions s WHERE s.id = p_subscription
        ),
        graced AS (
          SELECT c.until,
                 CASE WHEN c.cancel_at_period_end
                        OR EXISTS (SELECT 1 FROM periods p
                                    WHERE p.charged_back_on < least(upper(p.granted), p.ended_on)
                                      AND greatest(p.charged_back_on, lower(p.granted)) = c.until)
                      THEN 0 ELSE 14 END AS grace_days
            FROM cover c
        )
        SELECT g.until, g.grace_days,
               pmtp_dunning_clock_reaches(g.until::timestamp AT TIME ZONE 'UTC', g.grace_days, p_at),
               n.kind, n.plan_version_id
          FROM graced g
          LEFT JOIN LATERAL (
            SELECT p.kind, p.plan_version_id FROM periods p
             WHERE p.live @> (p_at AT TIME ZONE 'UTC')::date
             LIMIT 1
          ) n ON true
      $$
`;

/**
 * ADR-0010, as the product owner revised it later on 2026-12-15: **an
 * upgrade keeps the month already paid for** (ADS-021, ADS-022, ADS-023,
 * ADS-025). It grants the new version at once, and the new price applies from
 * the next invoice. No fresh month starts, nothing is prorated, refunded or
 * forfeited: the month already paid for runs out on the better plan.
 *
 * The rule merged earlier that day ended the month in force and invoiced a
 * fresh one, the rule listing fees follow on withdrawal. There it penalises
 * leaving; on an upgrade it penalised spending more, and an upgrade on a
 * month's second day lost the 28 days already bought. The ADR records that
 * reasoning.
 *
 * A period's row is never edited, so the version a period runs on after an
 * upgrade is a row beside it, `subscription_period_upgrades`, in force from
 * the upgrade's instant. Under the subscription's row lock, it raises a
 * period of its own live subscription that still covers a date from the
 * upgrade on, to a version dearer per month, in the same currency, than every
 * version the period has run on. At commit, the subscription must stand at
 * that version (`_moved`). Every period running from that day on is raised:
 * the month in force, a month paid in advance, a trial.
 *
 * `pmtp_subscription_cover` keeps its signature and reads, for the period
 * covering an instant, the dearest upgrade in force by then, or the period's
 * own version. `pmtp_organization_entitlements` reads that, so the new
 * capability is held from the upgrade's instant, on every request, with
 * nothing cached (ADS-021).
 *
 * `subscription_period_endings` stays, with its guard: it holds the endings
 * that the earlier rule recorded, which every reader still honours. The
 * application no longer writes one.
 */
export class SubscriptionUpgradesInPlace1797520000000 implements MigrationInterface {
  name = 'SubscriptionUpgradesInPlace1797520000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE subscription_period_upgrades (
        id               uuid         PRIMARY KEY,
        period_id        uuid         NOT NULL REFERENCES subscription_periods (id),
        subscription_id  uuid         NOT NULL REFERENCES organization_subscriptions (id),
        upgraded_to      uuid         NOT NULL REFERENCES subscription_plan_versions (id),
        effective_at     timestamptz  NOT NULL,
        recorded_by      uuid         NOT NULL REFERENCES users (id),
        recorded_at      timestamptz  NOT NULL,
        CONSTRAINT subscription_period_upgrades_once UNIQUE (period_id, upgraded_to)
      )
    `);
    // period_id is the leading column of `_once`'s index.
    await queryRunner.query(
      `CREATE INDEX subscription_period_upgrades_subscription_idx ON subscription_period_upgrades (subscription_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_period_upgrades_upgraded_to_idx ON subscription_period_upgrades (upgraded_to)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_period_upgrades_recorded_by_idx ON subscription_period_upgrades (recorded_by)`,
    );
    // Under the subscription's row lock, the lock every writer of its periods,
    // invoices, endings and chargebacks takes. An upgrade raises a period
    // that still runs, of its own live subscription, and only ever upward:
    // dearer per month, in the same currency, than the period's own version
    // and every version an earlier upgrade raised it to. So the dearest
    // upgrade in force at an instant is also the latest.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_period_upgrades_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        period       record;
        raised_to    record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a period''s upgrade is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_upgrades_immutable';
        END IF;
        SELECT state INTO subscription
          FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
        SELECT plan_version_id, live INTO period
          FROM pmtp_subscription_live_periods(NEW.subscription_id) WHERE period_id = NEW.period_id;
        IF subscription.state IS DISTINCT FROM 'live' OR NOT FOUND OR isempty(period.live)
           OR upper(period.live) <= (NEW.effective_at AT TIME ZONE 'UTC')::date THEN
          RAISE EXCEPTION 'an upgrade raises a period of its own live subscription that still covers a date from the upgrade on'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_upgrades_in_force';
        END IF;
        SELECT price_minor, currency INTO raised_to
          FROM subscription_plan_versions WHERE id = NEW.upgraded_to;
        IF EXISTS (
          SELECT 1 FROM subscription_plan_versions v
           WHERE (v.id = period.plan_version_id
                  OR v.id IN (SELECT u.upgraded_to FROM subscription_period_upgrades u
                               WHERE u.period_id = NEW.period_id))
             AND (v.currency IS DISTINCT FROM raised_to.currency
                  OR v.price_minor >= raised_to.price_minor)
        ) THEN
          RAISE EXCEPTION 'an upgrade raises a period to a version dearer per month, in the same currency, than any it has run on'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_upgrades_dearer';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_period_upgrades_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_period_upgrades
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_period_upgrades_guard()
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_period_upgrade_moved() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM organization_subscriptions
           WHERE id = NEW.subscription_id AND plan_version_id = NEW.upgraded_to
        ) THEN
          RAISE EXCEPTION 'an upgrade leaves the subscription at the version it raised the period to'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_upgrades_moved';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_period_upgrades_moved
        AFTER INSERT ON subscription_period_upgrades DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_period_upgrade_moved()
    `);

    // ADS-021, ADS-024, ADS-025: as before, except the version of the period
    // covering the instant: the dearest upgrade in force by then, or the
    // period's own. Upgrades of one period only ever rise, so the dearest in
    // force is the latest.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_subscription_cover(p_subscription uuid, p_at timestamptz)
      RETURNS TABLE (
        covered_until       date,
        grace_days          integer,
        ends_at             timestamptz,
        now_kind            text,
        now_plan_version_id uuid
      )
      LANGUAGE sql STABLE AS $$
        WITH periods AS (
          SELECT * FROM pmtp_subscription_live_periods(p_subscription)
        ),
        cover AS (
          SELECT coalesce(pmtp_subscription_cover_end(p_subscription),
                          (s.started_at AT TIME ZONE 'UTC')::date) AS until,
                 s.cancel_at_period_end
            FROM organization_subscriptions s WHERE s.id = p_subscription
        ),
        graced AS (
          SELECT c.until,
                 CASE WHEN c.cancel_at_period_end
                        OR EXISTS (SELECT 1 FROM periods p
                                    WHERE p.charged_back_on < least(upper(p.granted), p.ended_on)
                                      AND greatest(p.charged_back_on, lower(p.granted)) = c.until)
                      THEN 0 ELSE 14 END AS grace_days
            FROM cover c
        )
        SELECT g.until, g.grace_days,
               pmtp_dunning_clock_reaches(g.until::timestamp AT TIME ZONE 'UTC', g.grace_days, p_at),
               n.kind, n.plan_version_id
          FROM graced g
          LEFT JOIN LATERAL (
            SELECT p.kind,
                   coalesce((SELECT u.upgraded_to FROM subscription_period_upgrades u
                               JOIN subscription_plan_versions v ON v.id = u.upgraded_to
                              WHERE u.period_id = p.period_id AND u.effective_at <= p_at
                              ORDER BY v.price_minor DESC LIMIT 1),
                            p.plan_version_id) AS plan_version_id
              FROM periods p
             WHERE p.live @> (p_at AT TIME ZONE 'UTC')::date
             LIMIT 1
          ) n ON true
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. An upgrade is a record: reverting would drop it, and
    // with it the version the organization paid to hold. Refused while any
    // exists, rather than lose one.
    await queryRunner.query(`
      DO $$
      DECLARE
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM subscription_period_upgrades;
        IF n > 0 THEN
          RAISE EXCEPTION 'Cannot revert SubscriptionUpgradesInPlace1797520000000 while it holds records the earlier schema cannot: % period upgrade(s). Records are never dropped or rewritten to revert a migration; revert on a database without them.',
            n
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(SUBSCRIPTION_COVER_BEFORE);
    await queryRunner.query(`
      DROP TABLE subscription_period_upgrades;
      DROP FUNCTION pmtp_subscription_period_upgrade_moved();
      DROP FUNCTION pmtp_subscription_period_upgrades_guard();
    `);
  }
}
