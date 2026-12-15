import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTICE_KINDS_BEFORE = `'organization_status_changed', 'mandate_revoked', 'mandate_expired',
  'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
  'listing_withdrawn', 'listing_expiring', 'listing_expired',
  'listing_review_decided', 'lead_first_response_overdue',
  'listing_fee_invoice_issued', 'listing_fee_invoice_paid',
  'listing_fee_period_ending', 'listing_fee_charged_back',
  'subscription_invoice_issued', 'subscription_invoice_paid',
  'subscription_payment_overdue', 'subscription_lapsed', 'subscription_ended'`;

/** As `Subscriptions1797200000000` created them: what `down` restores. */
const SUBSCRIPTION_INVOICES_GUARD_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_subscription_invoices_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        covered      date;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an invoice is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_figures_fixed';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'issued' THEN
            RAISE EXCEPTION 'an invoice is issued before it is paid or voided'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_settled_once';
          END IF;
          SELECT organization_id, state, started_at, cancel_at_period_end INTO subscription
            FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
          IF subscription.organization_id IS DISTINCT FROM NEW.organization_id THEN
            RAISE EXCEPTION 'an invoice is the subscribing organization''s'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_subscription_matches';
          END IF;
          IF subscription.state NOT IN ('pending', 'live') OR subscription.cancel_at_period_end THEN
            RAISE EXCEPTION 'only a subscription that renews is invoiced'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_subscription_renews';
          END IF;
          SELECT max(upper(period)) INTO covered
            FROM subscription_periods WHERE subscription_id = NEW.subscription_id;
          IF NEW.period_start <> coalesce(covered, (subscription.started_at AT TIME ZONE 'UTC')::date) THEN
            RAISE EXCEPTION 'an invoice is for the month that starts where the subscription''s cover ends'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_next_period';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.subscription_id <> OLD.subscription_id
           OR NEW.organization_id <> OLD.organization_id OR NEW.plan_version_id <> OLD.plan_version_id
           OR NEW.currency <> OLD.currency OR NEW.fee_amount_minor <> OLD.fee_amount_minor
           OR NEW.tax_treatment <> OLD.tax_treatment OR NEW.tax_amount_minor <> OLD.tax_amount_minor
           OR NEW.total_amount_minor <> OLD.total_amount_minor
           OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
           OR NEW.provider <> OLD.provider OR NEW.provider_reference <> OLD.provider_reference
           OR NEW.issued_at <> OLD.issued_at THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_figures_fixed';
        END IF;
        IF OLD.status <> 'issued' OR NEW.status NOT IN ('paid', 'void') THEN
          RAISE EXCEPTION 'an invoice is settled once: issued to paid, or issued to void'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_settled_once';
        END IF;
        RETURN NEW;
      END;
      $$`;

const SUBSCRIPTION_PERIODS_GUARD_BEFORE = `
      CREATE OR REPLACE FUNCTION pmtp_subscription_periods_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        invoice      record;
        trial        record;
        covered      date;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a granted period is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_immutable';
        END IF;
        SELECT state, started_at, trial_plan_id INTO subscription
          FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
        SELECT max(upper(period)) INTO covered
          FROM subscription_periods WHERE subscription_id = NEW.subscription_id;
        IF covered IS NOT NULL AND lower(NEW.period) <> covered THEN
          RAISE EXCEPTION 'a subscription''s periods follow one another without a gap'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_contiguous';
        END IF;
        IF NEW.kind = 'paid' THEN
          SELECT status, subscription_id, plan_version_id, period_start, period_end INTO invoice
            FROM subscription_invoices WHERE id = NEW.invoice_id;
          IF invoice.status IS DISTINCT FROM 'paid'
             OR invoice.subscription_id <> NEW.subscription_id
             OR invoice.plan_version_id <> NEW.plan_version_id
             OR NEW.period <> daterange(invoice.period_start, invoice.period_end, '[)') THEN
            RAISE EXCEPTION 'a period is granted by a paid invoice, for exactly its month and version'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_from_paid_invoice';
          END IF;
        ELSE
          SELECT v.plan_id, v.trial_days INTO trial
            FROM subscription_plan_versions v WHERE v.id = NEW.plan_version_id;
          IF covered IS NOT NULL OR subscription.trial_plan_id IS DISTINCT FROM trial.plan_id
             OR trial.trial_days < 1
             OR NEW.period <> daterange((subscription.started_at AT TIME ZONE 'UTC')::date,
                                        (subscription.started_at AT TIME ZONE 'UTC')::date + trial.trial_days,
                                        '[)') THEN
            RAISE EXCEPTION 'a trial is a subscription''s first period, of its version''s length, from the day it began'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_trial_valid';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$`;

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
        WITH covered AS (
          SELECT s.id, s.plan_version_id, s.scheduled_plan_version_id,
                 (SELECT max(upper(p.period)) FROM subscription_periods p WHERE p.subscription_id = s.id) AS until,
                 CASE WHEN s.cancel_at_period_end THEN 0 ELSE 14 END AS grace_days
            FROM organization_subscriptions s
           WHERE s.organization_id = p_organization AND s.state = 'live'
        )
        SELECT c.id, v.id,
               CASE WHEN p_at < (c.until::timestamp AT TIME ZONE 'UTC')
                    THEN coalesce(now_period.kind, 'paid') ELSE 'dunning' END,
               c.until,
               ((c.until + c.grace_days)::timestamp AT TIME ZONE 'UTC'),
               v.promoted_placements, v.analytics_depth, v.feed_access, v.staff_seats
          FROM covered c
          LEFT JOIN LATERAL (
            SELECT p.plan_version_id, p.kind FROM subscription_periods p
             WHERE p.subscription_id = c.id AND p.period @> (p_at AT TIME ZONE 'UTC')::date
          ) now_period ON true
          JOIN subscription_plan_versions v
            ON v.id = coalesce(now_period.plan_version_id, c.scheduled_plan_version_id, c.plan_version_id)
         WHERE c.until IS NOT NULL
           AND p_at < ((c.until + c.grace_days)::timestamp AT TIME ZONE 'UTC')
      $$`;

/**
 * Phase 8's close: three subscription rules the product owner set on
 * 2026-12-15 (ADR-0010, "Settled after acceptance").
 *
 * **An upgrade takes effect at once** (ADS-021, ADS-023, ADS-025). A plan
 * change to a version dearer per month starts a fresh month today, invoiced
 * at the new price, with no proration and no refund of the old period's
 * remainder: the rule listing fees already follow. The periods it cuts short
 * are never edited. Each one's ending is a row of its own,
 * `subscription_period_endings`, written only for an upgrade to a dearer
 * version, and only to shorten a period. The fresh month starts on the
 * upgrade's day, so that day is where the cover ends, even when the month it
 * emptied had begun that day after a gap a chargeback left.
 *
 * **A lost dispute ends the period it paid for** (FEE-019's shape, for
 * subscriptions). In one transaction, the platform:
 *   - posts a reversal of the invoice's `subscription_paid`;
 *   - records `subscription_chargebacks`, which ends the period the payment
 *     bought on the day it is recorded, or before it began.
 * A chargeback is the `dispute.lost` event's, for its invoice's exact
 * amount, once per invoice and once per event, and never changed. At
 * commit, a paid invoice with a chargeback must have its payment reversed
 * (`subscription_chargebacks_reversed`, deferred), whichever of the payment
 * and the chargeback committed first. The entitlements end with the period:
 * a cover a chargeback cut short has no dunning sequence after it, because
 * no charge failed; one succeeded and was taken back (ADS-024 is for a failed
 * charge).
 *
 * **What a period still covers** is its dates up to the earlier of its
 * ending and its chargeback. A period's row never changes, so every rule
 * that read the periods' dates now reads what they still cover:
 *   - `subscription_periods_no_overlap` and `_contiguous` compare what each
 *     period still covers. An exclusion constraint cannot look at another
 *     table, so `no_overlap` moves into the period guard, with its name and
 *     its error code, as FEE-019 did for listing fees;
 *   - an invoice starts where the cover still reaches, or on the day of
 *     the latest upgrade if later (`subscription_invoices_next_period`);
 *   - `subscription_invoices_one_per_period` counts an invoice alive while
 *     it is unpaid or its period still covers a date, as FEE-021 did for
 *     listing fees. An upgrade on the first day of a paid month frees that
 *     month for the fresh invoice. It moves from a partial unique index into
 *     the invoice guard, with its name and its error code, under the
 *     subscription's row lock the guard already takes.
 *
 * **Dunning pauses while fee collection is off** (ADS-024, FEE-017).
 * `fee_collection_pauses` records each stretch of time `FEATURE_PAYMENTS`
 * was off, as the subscription billing job observed it. The dunning
 * sequence's days are counted on a clock that stops during a pause and
 * resumes after it, without resetting (`pmtp_dunning_clock_reaches`). A
 * sequence that completed before a pause began stays complete: the clock
 * never runs backwards, so a lapsed subscription is never revived.
 *
 * `pmtp_organization_entitlements` keeps its signature and reads all of it
 * through `pmtp_subscription_cover`, which the application reads too, so the
 * job, a request and the database decide from one rule.
 */
export class SubscriptionEndingsAndPauses1797500000000 implements MigrationInterface {
  name = 'SubscriptionEndingsAndPauses1797500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------- provider events */
    await queryRunner.query(`
      ALTER TABLE subscription_payment_events
        DROP CONSTRAINT subscription_payment_events_outcome_valid,
        ADD CONSTRAINT subscription_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation', 'charged_back'))
    `);

    /* ---------------------------------------------------------- chargebacks */
    await queryRunner.query(`
      CREATE TABLE subscription_chargebacks (
        id               uuid         PRIMARY KEY,
        event_id         uuid         NOT NULL REFERENCES subscription_payment_events (id),
        invoice_id       uuid         NOT NULL REFERENCES subscription_invoices (id),
        subscription_id  uuid         NOT NULL REFERENCES organization_subscriptions (id),
        amount_minor     bigint       NOT NULL,
        currency         text         NOT NULL REFERENCES currencies (code),
        ends_on          date         NOT NULL,
        charged_back_at  timestamptz  NOT NULL,
        recorded_at      timestamptz  NOT NULL,
        CONSTRAINT subscription_chargebacks_once_per_event UNIQUE (event_id),
        CONSTRAINT subscription_chargebacks_once_per_invoice UNIQUE (invoice_id),
        CONSTRAINT subscription_chargebacks_amount_positive CHECK (amount_minor > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_chargebacks_subscription_idx ON subscription_chargebacks (subscription_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_chargebacks_currency_idx ON subscription_chargebacks (currency)`,
    );
    // A chargeback is the lost dispute's, recorded first, for its invoice and
    // the invoice's exact total; it is never changed or deleted.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_chargebacks_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        lost    record;
        invoice record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a chargeback is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_chargebacks_immutable';
        END IF;
        SELECT type, outcome, invoice_id, amount_minor, currency INTO lost
          FROM subscription_payment_events WHERE id = NEW.event_id;
        SELECT subscription_id, total_amount_minor, currency INTO invoice
          FROM subscription_invoices WHERE id = NEW.invoice_id;
        IF lost.type IS DISTINCT FROM 'dispute.lost' OR lost.outcome IS DISTINCT FROM 'charged_back'
           OR lost.invoice_id <> NEW.invoice_id
           OR lost.amount_minor <> NEW.amount_minor OR lost.currency <> NEW.currency
           OR invoice.total_amount_minor <> NEW.amount_minor OR invoice.currency <> NEW.currency
           OR invoice.subscription_id <> NEW.subscription_id THEN
          RAISE EXCEPTION 'a chargeback is a lost dispute''s, for its invoice and its amount'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_chargebacks_from_lost_dispute';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_chargebacks_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_chargebacks
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_chargebacks_guard()
    `);
    // FEE-019, INV-B6: a paid invoice with a chargeback has its payment
    // reversed by commit. The invoice's row lock orders this against the
    // payment, so whichever checks second waits for the other and sees it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_chargeback_reversed(p_invoice uuid) RETURNS void
      LANGUAGE plpgsql AS $$
      DECLARE
        current_status text;
      BEGIN
        -- NO KEY UPDATE, the lock a payment's own UPDATE of the invoice holds:
        -- it waits for that payment, and not for the key-share locks the
        -- event's and the chargeback's foreign keys take on the same row.
        SELECT status INTO current_status FROM subscription_invoices WHERE id = p_invoice
          FOR NO KEY UPDATE;
        IF current_status = 'paid'
           AND EXISTS (SELECT 1 FROM subscription_chargebacks WHERE invoice_id = p_invoice)
           AND NOT EXISTS (
             SELECT 1 FROM ledger_postings paid
               JOIN ledger_postings reversal ON reversal.reverses_posting_id = paid.id
              WHERE paid.kind = 'subscription_paid' AND paid.source_type = 'subscription_invoice'
                AND paid.source_id = p_invoice::text
           ) THEN
          RAISE EXCEPTION 'a charged-back payment of a paid invoice is reversed in the ledger in the same commit'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_chargebacks_reversed';
        END IF;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_chargebacks_reversed() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'subscription_chargebacks' THEN
          PERFORM pmtp_subscription_chargeback_reversed(NEW.invoice_id);
        ELSIF NEW.status = 'paid' THEN
          PERFORM pmtp_subscription_chargeback_reversed(NEW.id);
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_chargebacks_reversed
        AFTER INSERT ON subscription_chargebacks DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_chargebacks_reversed()
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_invoices_chargeback_reversed
        AFTER UPDATE ON subscription_invoices DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_chargebacks_reversed()
    `);

    /* ------------------------------------------------------ period endings */
    await queryRunner.query(`
      CREATE TABLE subscription_period_endings (
        id               uuid         PRIMARY KEY,
        period_id        uuid         NOT NULL REFERENCES subscription_periods (id),
        subscription_id  uuid         NOT NULL REFERENCES organization_subscriptions (id),
        ends_on          date         NOT NULL,
        upgraded_to      uuid         NOT NULL REFERENCES subscription_plan_versions (id),
        recorded_by      uuid         NOT NULL REFERENCES users (id),
        recorded_at      timestamptz  NOT NULL,
        CONSTRAINT subscription_period_endings_once UNIQUE (period_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_period_endings_subscription_idx ON subscription_period_endings (subscription_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_period_endings_upgraded_to_idx ON subscription_period_endings (upgraded_to)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_period_endings_recorded_by_idx ON subscription_period_endings (recorded_by)`,
    );
    // Under the subscription's row lock: an ending shortens a period of its
    // own subscription, and only for an upgrade, to a version dearer per
    // month than the one in force, in the same currency. It is written before
    // the subscription moves to that version, and the move is checked at commit.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_period_endings_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        granted      record;
        moved_to     record;
        in_force     record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a period''s ending is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_endings_immutable';
        END IF;
        SELECT state, plan_version_id INTO subscription
          FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
        SELECT subscription_id, period INTO granted
          FROM subscription_periods WHERE id = NEW.period_id;
        IF granted.subscription_id IS DISTINCT FROM NEW.subscription_id
           OR NEW.ends_on >= upper(granted.period) THEN
          RAISE EXCEPTION 'an ending shortens a period of its own subscription'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_endings_shorten';
        END IF;
        SELECT price_minor, currency INTO moved_to
          FROM subscription_plan_versions WHERE id = NEW.upgraded_to;
        SELECT price_minor, currency INTO in_force
          FROM subscription_plan_versions WHERE id = subscription.plan_version_id;
        IF subscription.state IS DISTINCT FROM 'live'
           OR moved_to.currency IS DISTINCT FROM in_force.currency
           OR moved_to.price_minor <= in_force.price_minor THEN
          RAISE EXCEPTION 'a period is ended early only by an upgrade to a version dearer per month'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_endings_from_upgrade';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_period_endings_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_period_endings
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_period_endings_guard()
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_period_ending_upgraded() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM organization_subscriptions
           WHERE id = NEW.subscription_id AND plan_version_id = NEW.upgraded_to
        ) THEN
          RAISE EXCEPTION 'a period ended by an upgrade leaves the subscription at the version it was upgraded to'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_period_endings_upgraded';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_period_endings_upgraded
        AFTER INSERT ON subscription_period_endings DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_period_ending_upgraded()
    `);

    /* ---------------------------------------------- what a period still covers */
    // Its dates up to the earlier of its ending and its chargeback, or nothing
    // if either came on or before its first day.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_period_live(
        p_period daterange, p_ended_on date, p_charged_back_on date
      ) RETURNS daterange LANGUAGE sql IMMUTABLE AS $$
        SELECT daterange(lower(p_period),
                         greatest(lower(p_period), least(upper(p_period), p_ended_on, p_charged_back_on)),
                         '[)')
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_live_periods(p_subscription uuid)
      RETURNS TABLE (
        period_id        uuid,
        invoice_id       uuid,
        plan_version_id  uuid,
        kind             text,
        granted          daterange,
        live             daterange,
        ended_on         date,
        charged_back_on  date
      )
      LANGUAGE sql STABLE AS $$
        SELECT p.id, p.invoice_id, p.plan_version_id, p.kind, p.period,
               pmtp_subscription_period_live(p.period, e.ends_on, c.ends_on), e.ends_on, c.ends_on
          FROM subscription_periods p
          LEFT JOIN subscription_period_endings e ON e.period_id = p.id
          LEFT JOIN subscription_chargebacks c ON c.invoice_id = p.invoice_id
         WHERE p.subscription_id = p_subscription
      $$
    `);
    // Where the cover ends: the first day no period still covers, or the day
    // of the latest upgrade if later. An upgrade starts its fresh month on its
    // own day, even when it empties a month that began that day after a gap a
    // chargeback left, so the gap is never billed (ADS-021, ADS-023). Null
    // while neither exists.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_cover_end(p_subscription uuid) RETURNS date
      LANGUAGE sql STABLE AS $$
        SELECT greatest(
          (SELECT max(upper(live)) FROM pmtp_subscription_live_periods(p_subscription)
            WHERE NOT isempty(live)),
          (SELECT max(ends_on) FROM subscription_period_endings
            WHERE subscription_id = p_subscription))
      $$
    `);

    /* ------------------------------------------------------ collection pauses */
    await queryRunner.query(`
      CREATE TABLE fee_collection_pauses (
        id          uuid         PRIMARY KEY,
        started_at  timestamptz  NOT NULL,
        ended_at    timestamptz,
        CONSTRAINT fee_collection_pauses_ordered CHECK (ended_at IS NULL OR ended_at > started_at),
        CONSTRAINT fee_collection_pauses_no_overlap
          EXCLUDE USING gist (tstzrange(started_at, ended_at, '[)') WITH &&)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX fee_collection_pauses_one_open
        ON fee_collection_pauses ((true)) WHERE ended_at IS NULL
    `);
    // A pause starts open, is closed once when collection resumes, and
    // nothing else about it ever changes: the dunning clock is read from it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_fee_collection_pauses_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a pause of fee collection is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'fee_collection_pauses_immutable';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.ended_at IS NOT NULL THEN
            RAISE EXCEPTION 'a pause starts open, and is closed when collection resumes'
              USING ERRCODE = '23514', CONSTRAINT = 'fee_collection_pauses_closed_once';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.started_at <> OLD.started_at
           OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL THEN
          RAISE EXCEPTION 'a pause is closed once, and nothing else about it changes'
            USING ERRCODE = '23514', CONSTRAINT = 'fee_collection_pauses_closed_once';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER fee_collection_pauses_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON fee_collection_pauses
        FOR EACH ROW EXECUTE FUNCTION pmtp_fee_collection_pauses_guard()
    `);
    // ADS-024, FEE-017: the instant a dunning clock started at p_from has run
    // p_days, counting no time while fee collection was off. A pause still
    // open is taken to end at p_at, so the answer is when the days run out if
    // collection resumed then. Seconds, not calendar days, so no time zone
    // and no daylight saving moves it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_dunning_clock_reaches(p_from timestamptz, p_days integer, p_at timestamptz)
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
    `);

    /* -------------------------------------------------------- the cover, read */
    // ADS-021, ADS-024, ADS-025: where a subscription's cover stands at an
    // instant. `covered_until` is the first day no period still covers (the
    // day it began, while none does); `ends_at`, when its entitlements end
    // unless the next month is paid. After a cover that ran out: 14 days of
    // the dunning clock. After a cancelled one, or one a chargeback cut short
    // (it ends a period earlier than anything else had, where the cover now
    // ends): none.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_cover(p_subscription uuid, p_at timestamptz)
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
    `);
    // Same signature and columns as before. Covered by a period now: its
    // version. Past the cover and within its days: the subscription's next
    // version or its own. In a gap a chargeback left before a later period:
    // nothing. Otherwise nothing, and the caller applies the baseline.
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
            ON v.id = coalesce(c.now_plan_version_id, s.scheduled_plan_version_id, s.plan_version_id)
         WHERE s.organization_id = p_organization AND s.state = 'live'
           AND (c.now_kind IS NOT NULL
                OR (p_at >= (c.covered_until::timestamp AT TIME ZONE 'UTC') AND p_at < c.ends_at))
      $$
    `);

    /* ------------------------------------------------- periods: what still covers */
    await queryRunner.query(
      `ALTER TABLE subscription_periods DROP CONSTRAINT subscription_periods_no_overlap`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_subscription_periods_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        invoice      record;
        trial        record;
        covered      date;
        own_end      date;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a granted period is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_immutable';
        END IF;
        SELECT state, started_at, trial_plan_id INTO subscription
          FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
        -- Where the cover still reaches: an upgrade or a chargeback ends a
        -- period by a record beside it, never by editing it.
        covered := pmtp_subscription_cover_end(NEW.subscription_id);
        IF covered IS NOT NULL AND lower(NEW.period) <> covered THEN
          RAISE EXCEPTION 'a subscription''s periods follow one another without a gap'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_contiguous';
        END IF;
        IF NEW.kind = 'paid' THEN
          SELECT status, subscription_id, plan_version_id, period_start, period_end INTO invoice
            FROM subscription_invoices WHERE id = NEW.invoice_id;
          IF invoice.status IS DISTINCT FROM 'paid'
             OR invoice.subscription_id <> NEW.subscription_id
             OR invoice.plan_version_id <> NEW.plan_version_id
             OR NEW.period <> daterange(invoice.period_start, invoice.period_end, '[)') THEN
            RAISE EXCEPTION 'a period is granted by a paid invoice, for exactly its month and version'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_from_paid_invoice';
          END IF;
        ELSE
          SELECT v.plan_id, v.trial_days INTO trial
            FROM subscription_plan_versions v WHERE v.id = NEW.plan_version_id;
          IF EXISTS (SELECT 1 FROM subscription_periods WHERE subscription_id = NEW.subscription_id)
             OR subscription.trial_plan_id IS DISTINCT FROM trial.plan_id
             OR trial.trial_days < 1
             OR NEW.period <> daterange((subscription.started_at AT TIME ZONE 'UTC')::date,
                                        (subscription.started_at AT TIME ZONE 'UTC')::date + trial.trial_days,
                                        '[)') THEN
            RAISE EXCEPTION 'a trial is a subscription''s first period, of its version''s length, from the day it began'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_periods_trial_valid';
          END IF;
        END IF;
        -- No two periods of a subscription cover one date, compared on what
        -- each still covers. A new period has no ending yet; its invoice may
        -- already have a chargeback, when the dispute was applied first.
        SELECT ends_on INTO own_end FROM subscription_chargebacks WHERE invoice_id = NEW.invoice_id;
        IF EXISTS (
          SELECT 1 FROM pmtp_subscription_live_periods(NEW.subscription_id) p
           WHERE p.period_id <> NEW.id
             AND p.live && pmtp_subscription_period_live(NEW.period, NULL, own_end)
        ) THEN
          RAISE EXCEPTION 'two periods of one subscription never cover the same date'
            USING ERRCODE = '23P01', CONSTRAINT = 'subscription_periods_no_overlap';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    /* --------------------------------------------- invoices: what still covers */
    await queryRunner.query(`DROP INDEX subscription_invoices_one_per_period`);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_subscription_invoices_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        subscription record;
        covered      date;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an invoice is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_figures_fixed';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'issued' THEN
            RAISE EXCEPTION 'an invoice is issued before it is paid or voided'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_settled_once';
          END IF;
          SELECT organization_id, state, started_at, cancel_at_period_end INTO subscription
            FROM organization_subscriptions WHERE id = NEW.subscription_id FOR NO KEY UPDATE;
          IF subscription.organization_id IS DISTINCT FROM NEW.organization_id THEN
            RAISE EXCEPTION 'an invoice is the subscribing organization''s'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_subscription_matches';
          END IF;
          IF subscription.state NOT IN ('pending', 'live') OR subscription.cancel_at_period_end THEN
            RAISE EXCEPTION 'only a subscription that renews is invoiced'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_subscription_renews';
          END IF;
          -- ADS-023: one invoice alive per month. An invoice is alive while it
          -- is unpaid, or while its period still covers a date: one whose month
          -- an upgrade or a chargeback ended on its first day no longer holds it.
          -- Under the subscription's row lock, taken above, as every writer does.
          IF EXISTS (
            SELECT 1 FROM subscription_invoices i
             WHERE i.subscription_id = NEW.subscription_id AND i.id <> NEW.id
               AND i.period_start = NEW.period_start AND i.status <> 'void'
               AND (i.status = 'issued' OR EXISTS (
                     SELECT 1 FROM pmtp_subscription_live_periods(NEW.subscription_id) p
                      WHERE p.invoice_id = i.id AND NOT isempty(p.live)))
          ) THEN
            RAISE EXCEPTION 'one invoice is alive for a month of a subscription'
              USING ERRCODE = '23505', CONSTRAINT = 'subscription_invoices_one_per_period';
          END IF;
          covered := pmtp_subscription_cover_end(NEW.subscription_id);
          IF NEW.period_start <> coalesce(covered, (subscription.started_at AT TIME ZONE 'UTC')::date) THEN
            RAISE EXCEPTION 'an invoice is for the month that starts where the subscription''s cover ends'
              USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_next_period';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.subscription_id <> OLD.subscription_id
           OR NEW.organization_id <> OLD.organization_id OR NEW.plan_version_id <> OLD.plan_version_id
           OR NEW.currency <> OLD.currency OR NEW.fee_amount_minor <> OLD.fee_amount_minor
           OR NEW.tax_treatment <> OLD.tax_treatment OR NEW.tax_amount_minor <> OLD.tax_amount_minor
           OR NEW.total_amount_minor <> OLD.total_amount_minor
           OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
           OR NEW.provider <> OLD.provider OR NEW.provider_reference <> OLD.provider_reference
           OR NEW.issued_at <> OLD.issued_at THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_figures_fixed';
        END IF;
        IF OLD.status <> 'issued' OR NEW.status NOT IN ('paid', 'void') THEN
          RAISE EXCEPTION 'an invoice is settled once: issued to paid, or issued to void'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_settled_once';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    /* -------------------------------------------------------------- notices */
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN (${NOTICE_KINDS_BEFORE}, 'subscription_charged_back'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. Chargebacks, endings, pauses, and the events and
    // notices that name them are records; down refuses while any exists,
    // rather than lose them or leave a schema whose constraints they break.
    // A second invoice for a month, and periods whose granted dates overlap,
    // exist only beside an ending or a chargeback, so the earlier index and
    // exclusion constraint can be restored whenever these counts are zero.
    await queryRunner.query(`
      DO $$
      DECLARE
        held text[] := ARRAY[]::text[];
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM subscription_chargebacks;
        IF n > 0 THEN held := held || format('%s chargeback(s)', n); END IF;
        SELECT count(*) INTO n FROM subscription_period_endings;
        IF n > 0 THEN held := held || format('%s period ending(s)', n); END IF;
        SELECT count(*) INTO n FROM fee_collection_pauses;
        IF n > 0 THEN held := held || format('%s collection pause(s)', n); END IF;
        SELECT count(*) INTO n FROM subscription_payment_events WHERE outcome = 'charged_back';
        IF n > 0 THEN held := held || format('%s charged-back event(s)', n); END IF;
        SELECT count(*) INTO n FROM organization_notices WHERE kind = 'subscription_charged_back';
        IF n > 0 THEN held := held || format('%s chargeback notice(s)', n); END IF;
        IF cardinality(held) > 0 THEN
          RAISE EXCEPTION 'Cannot revert SubscriptionEndingsAndPauses1797500000000 while it holds records the earlier schema cannot: %. Records are never dropped or rewritten to revert a migration; revert on a database without them.',
            array_to_string(held, ', ')
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN (${NOTICE_KINDS_BEFORE}))
    `);
    await queryRunner.query(SUBSCRIPTION_INVOICES_GUARD_BEFORE);
    await queryRunner.query(`
      CREATE UNIQUE INDEX subscription_invoices_one_per_period
        ON subscription_invoices (subscription_id, period_start) WHERE status <> 'void'
    `);
    await queryRunner.query(SUBSCRIPTION_PERIODS_GUARD_BEFORE);
    await queryRunner.query(`
      ALTER TABLE subscription_periods ADD CONSTRAINT subscription_periods_no_overlap
        EXCLUDE USING gist (subscription_id WITH =, period WITH &&)
    `);
    await queryRunner.query(ORGANIZATION_ENTITLEMENTS_BEFORE);
    await queryRunner.query(`
      DROP FUNCTION pmtp_subscription_cover(uuid, timestamptz);
      DROP FUNCTION pmtp_dunning_clock_reaches(timestamptz, integer, timestamptz);
      DROP TABLE fee_collection_pauses;
      DROP FUNCTION pmtp_fee_collection_pauses_guard();
      DROP FUNCTION pmtp_subscription_cover_end(uuid);
      DROP FUNCTION pmtp_subscription_live_periods(uuid);
      DROP FUNCTION pmtp_subscription_period_live(daterange, date, date);
      DROP TABLE subscription_period_endings;
      DROP FUNCTION pmtp_subscription_period_ending_upgraded();
      DROP FUNCTION pmtp_subscription_period_endings_guard();
      DROP TRIGGER subscription_invoices_chargeback_reversed ON subscription_invoices;
      DROP TABLE subscription_chargebacks;
      DROP FUNCTION pmtp_subscription_chargebacks_reversed();
      DROP FUNCTION pmtp_subscription_chargeback_reversed(uuid);
      DROP FUNCTION pmtp_subscription_chargebacks_guard();
    `);
    await queryRunner.query(`
      ALTER TABLE subscription_payment_events
        DROP CONSTRAINT subscription_payment_events_outcome_valid,
        ADD CONSTRAINT subscription_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation'))
    `);
  }
}
