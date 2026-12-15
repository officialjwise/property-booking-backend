import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTICE_KINDS_BEFORE = `'organization_status_changed', 'mandate_revoked', 'mandate_expired',
  'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
  'listing_withdrawn', 'listing_expiring', 'listing_expired',
  'listing_review_decided', 'lead_first_response_overdue',
  'listing_fee_invoice_issued', 'listing_fee_invoice_paid',
  'listing_fee_period_ending', 'listing_fee_charged_back'`;

const SUBSCRIPTION_NOTICE_KINDS = `'subscription_invoice_issued', 'subscription_invoice_paid',
  'subscription_payment_overdue', 'subscription_lapsed', 'subscription_ended'`;

/**
 * Phase 8 slice 3: subscriptions (ADS-020 to ADS-026, ORG-027 as CR-001
 * amends it).
 *
 * A subscription buys capability, never listings. No table here holds a
 * number of listings, an allowance, a quota or an overage, and nothing here
 * is read by the publish gate: a listing's visibility is its gate's and its
 * listing fee's alone (ADS-022, ADS-024, CR-001).
 *
 * - `subscription_plans` and `subscription_plan_versions` are the
 *   catalogue, append-only. A version states its price, its entitlements,
 *   its terms, a trial length, and, for a promotion, the instant it ends
 *   (ADS-026). A promotion needs a standard version of its plan to follow.
 * - `organization_subscriptions`: at most one `pending` or `live` per
 *   organization (`organization_subscriptions_one_live`), and one trial per
 *   plan per organization, ever.
 * - `subscription_invoices`: one per period of a subscription, never two
 *   alive for the same period (`subscription_invoices_one_per_period`), so
 *   billing is idempotent per period (ADS-023). Each period is a calendar
 *   month, starting where the subscription's cover ends, so no period is
 *   billed twice or skipped. Its figures come from the plan version, by
 *   foreign key, and are fixed; it is settled once.
 * - `subscription_periods`: what a paid invoice, or a trial, grants. They
 *   never overlap and never leave a gap. A paid invoice grants its period,
 *   and posts `subscription_paid` to the ledger, in the transaction that
 *   pays it, or the transaction fails at commit (ADS-023).
 * - `pmtp_organization_entitlements` decides what an organization holds at
 *   an instant, from the periods and the clock alone, so nothing a job has
 *   or has not done yet extends or shortens it (ADS-021). Covered, or
 *   within the 14 days of the dunning sequence after the cover ends, the
 *   subscription's version applies; otherwise nothing does, and the caller
 *   applies the baseline (ADS-024). A cancelled subscription has no
 *   dunning: it ends with its cover (ADS-025).
 * - `subscription_payment_events` and `subscription_dunning_notices` are
 *   append-only: each provider event is applied once, and each step of the
 *   dunning sequence is written once per invoice.
 * - The finance queue gains `subscription_invoice_id`, so a subscription
 *   payment that pays nothing is queued against its own invoice.
 */
export class Subscriptions1797200000000 implements MigrationInterface {
  name = 'Subscriptions1797200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION pmtp_distinct_text_array(p_values text[]) RETURNS boolean
      LANGUAGE sql IMMUTABLE AS $$
        SELECT cardinality(p_values) = (SELECT count(DISTINCT value) FROM unnest(p_values) AS value)
      $$
    `);

    /* ------------------------------------------------------------ catalogue */
    await queryRunner.query(`
      CREATE TABLE subscription_plans (
        id          uuid         PRIMARY KEY,
        code        text         NOT NULL,
        name        text         NOT NULL,
        created_by  uuid         NOT NULL REFERENCES users (id),
        created_at  timestamptz  NOT NULL,
        CONSTRAINT subscription_plans_code_once UNIQUE (code),
        CONSTRAINT subscription_plans_code_shape
          CHECK (code ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND char_length(code) BETWEEN 2 AND 40),
        CONSTRAINT subscription_plans_name_bounded CHECK (char_length(name) BETWEEN 1 AND 80)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_plans_created_by_idx ON subscription_plans (created_by)`,
    );
    await queryRunner.query(`
      CREATE TABLE subscription_plan_versions (
        id                   uuid         PRIMARY KEY,
        plan_id              uuid         NOT NULL REFERENCES subscription_plans (id),
        version              integer      NOT NULL,
        price_minor          bigint       NOT NULL,
        currency             text         NOT NULL REFERENCES currencies (code),
        tax_treatment        text         NOT NULL,
        promoted_placements  text[]       NOT NULL,
        analytics_depth      text         NOT NULL,
        feed_access          boolean      NOT NULL,
        staff_seats          integer,
        trial_days           integer      NOT NULL,
        terms                text         NOT NULL,
        available_from       timestamptz  NOT NULL,
        ends_at              timestamptz,
        created_by           uuid         NOT NULL REFERENCES users (id),
        created_at           timestamptz  NOT NULL,
        CONSTRAINT subscription_plan_versions_version_once UNIQUE (plan_id, version),
        CONSTRAINT subscription_plan_versions_price_key
          UNIQUE (id, currency, price_minor, tax_treatment),
        CONSTRAINT subscription_plan_versions_version_positive CHECK (version >= 1),
        CONSTRAINT subscription_plan_versions_price_positive
          CHECK (price_minor > 0 AND price_minor <= 100000000000),
        CONSTRAINT subscription_plan_versions_tax_treatment_valid CHECK (tax_treatment IN ('none')),
        CONSTRAINT subscription_plan_versions_placements_valid CHECK (
          promoted_placements <@ ARRAY['search_result', 'homepage_feature', 'locality_feature']::text[]
          AND pmtp_distinct_text_array(promoted_placements)
        ),
        CONSTRAINT subscription_plan_versions_analytics_depth_valid
          CHECK (analytics_depth IN ('basic', 'advanced')),
        CONSTRAINT subscription_plan_versions_staff_seats_valid
          CHECK (staff_seats IS NULL OR staff_seats BETWEEN 1 AND 100000),
        CONSTRAINT subscription_plan_versions_trial_bounded CHECK (trial_days BETWEEN 0 AND 90),
        CONSTRAINT subscription_plan_versions_terms_bounded
          CHECK (char_length(terms) BETWEEN 20 AND 20000),
        CONSTRAINT subscription_plan_versions_end_after_start
          CHECK (ends_at IS NULL OR ends_at > available_from)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_plan_versions_currency_idx ON subscription_plan_versions (currency)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_plan_versions_created_by_idx ON subscription_plan_versions (created_by)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_plans_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'a plan, once published, is never changed or deleted'
          USING ERRCODE = '23514', CONSTRAINT = 'subscription_plans_immutable';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_plans_guarded
        BEFORE UPDATE OR DELETE ON subscription_plans
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_plans_guard()
    `);
    // A version is numbered after the plan's last, under the plan's row
    // lock; it never changes; a promotion follows a standard version.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_plan_versions_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        last_version integer;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a plan version, once published, is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_plan_versions_immutable';
        END IF;
        PERFORM 1 FROM subscription_plans WHERE id = NEW.plan_id FOR UPDATE;
        SELECT max(version) INTO last_version FROM subscription_plan_versions WHERE plan_id = NEW.plan_id;
        IF NEW.version <> coalesce(last_version, 0) + 1 THEN
          RAISE EXCEPTION 'a plan''s versions are numbered 1, 2, 3, ... in the order they are published'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_plan_versions_in_order';
        END IF;
        IF NEW.ends_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM subscription_plan_versions
           WHERE plan_id = NEW.plan_id AND ends_at IS NULL AND currency = NEW.currency
        ) THEN
          RAISE EXCEPTION 'a promotion ends into a standard version of its plan, so one is published first'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_plan_versions_promotion_follows_standard';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_plan_versions_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_plan_versions
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_plan_versions_guard()
    `);

    /* -------------------------------------------------------- subscriptions */
    await queryRunner.query(`
      CREATE TABLE organization_subscriptions (
        id                         uuid         PRIMARY KEY,
        organization_id            uuid         NOT NULL REFERENCES organizations (id),
        plan_version_id            uuid         NOT NULL REFERENCES subscription_plan_versions (id),
        scheduled_plan_version_id  uuid         REFERENCES subscription_plan_versions (id),
        state                      text         NOT NULL,
        trial_plan_id              uuid         REFERENCES subscription_plans (id),
        cancel_at_period_end       boolean      NOT NULL,
        cancel_requested_at        timestamptz,
        terms_accepted_at          timestamptz  NOT NULL,
        subscribe_key              text         NOT NULL,
        started_by                 uuid         NOT NULL REFERENCES users (id),
        started_at                 timestamptz  NOT NULL,
        ended_at                   timestamptz,
        end_reason                 text,
        version                    integer      NOT NULL,
        CONSTRAINT organization_subscriptions_state_valid
          CHECK (state IN ('pending', 'live', 'lapsed', 'ended')),
        CONSTRAINT organization_subscriptions_end_complete CHECK (
          (state IN ('lapsed', 'ended')) = (ended_at IS NOT NULL)
          AND (ended_at IS NULL) = (end_reason IS NULL)
          AND (end_reason IS NULL
               OR (state = 'lapsed' AND end_reason = 'lapsed')
               OR (state = 'ended' AND end_reason IN ('cancelled', 'never_paid')))
        ),
        CONSTRAINT organization_subscriptions_cancel_complete
          CHECK (cancel_at_period_end = (cancel_requested_at IS NOT NULL)),
        CONSTRAINT organization_subscriptions_scheduled_differs
          CHECK (scheduled_plan_version_id IS DISTINCT FROM plan_version_id),
        CONSTRAINT organization_subscriptions_key_bounded
          CHECK (char_length(subscribe_key) BETWEEN 8 AND 255),
        CONSTRAINT organization_subscriptions_version_positive CHECK (version >= 1),
        CONSTRAINT organization_subscriptions_subscribe_once UNIQUE (organization_id, subscribe_key)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_subscriptions_one_live
        ON organization_subscriptions (organization_id) WHERE state IN ('pending', 'live')
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_subscriptions_one_trial_per_plan
        ON organization_subscriptions (organization_id, trial_plan_id) WHERE trial_plan_id IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX organization_subscriptions_organization_idx ON organization_subscriptions (organization_id, started_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX organization_subscriptions_plan_version_idx ON organization_subscriptions (plan_version_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX organization_subscriptions_scheduled_idx ON organization_subscriptions (scheduled_plan_version_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX organization_subscriptions_trial_plan_idx ON organization_subscriptions (trial_plan_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX organization_subscriptions_started_by_idx ON organization_subscriptions (started_by)`,
    );
    await queryRunner.query(`
      CREATE INDEX organization_subscriptions_open_idx
        ON organization_subscriptions (id) WHERE state IN ('pending', 'live')
    `);
    // Who and when never change; a subscription moves pending to live or
    // ended, live to lapsed or ended, and never out of lapsed or ended.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_organization_subscriptions_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a subscription is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_immutable';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.state NOT IN ('pending', 'live') OR NEW.version <> 1 OR NEW.cancel_at_period_end
             OR NEW.scheduled_plan_version_id IS NOT NULL
             OR (NEW.state = 'live') <> (NEW.trial_plan_id IS NOT NULL) THEN
            RAISE EXCEPTION 'a subscription starts pending its first payment, or live in a trial'
              USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_transition_valid';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.trial_plan_id IS DISTINCT FROM OLD.trial_plan_id
           OR NEW.terms_accepted_at <> OLD.terms_accepted_at OR NEW.subscribe_key <> OLD.subscribe_key
           OR NEW.started_by <> OLD.started_by OR NEW.started_at <> OLD.started_at THEN
          RAISE EXCEPTION 'who subscribed, when and to what terms never change'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_immutable';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'every change to a subscription counts its version on by one'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_version_counted';
        END IF;
        IF OLD.state IN ('lapsed', 'ended')
           OR (OLD.state = 'pending' AND NEW.state NOT IN ('pending', 'live', 'ended'))
           OR (OLD.state = 'live' AND NEW.state NOT IN ('live', 'lapsed', 'ended'))
           OR (NEW.state = 'ended' AND OLD.state = 'live' AND NEW.end_reason <> 'cancelled') THEN
          RAISE EXCEPTION 'a subscription moves pending to live or ended, live to lapsed or ended, and no further'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_transition_valid';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER organization_subscriptions_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON organization_subscriptions
        FOR EACH ROW EXECUTE FUNCTION pmtp_organization_subscriptions_guard()
    `);

    /* ------------------------------------------------------------- invoices */
    await queryRunner.query(`
      CREATE TABLE subscription_invoices (
        id                  uuid         PRIMARY KEY,
        subscription_id     uuid         NOT NULL REFERENCES organization_subscriptions (id),
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        plan_version_id     uuid         NOT NULL,
        currency            text         NOT NULL REFERENCES currencies (code),
        fee_amount_minor    bigint       NOT NULL,
        tax_treatment       text         NOT NULL,
        tax_amount_minor    bigint       NOT NULL,
        total_amount_minor  bigint       NOT NULL,
        period_start        date         NOT NULL,
        period_end          date         NOT NULL,
        status              text         NOT NULL,
        provider            text         NOT NULL,
        provider_reference  text         NOT NULL,
        issued_at           timestamptz  NOT NULL,
        paid_at             timestamptz,
        paid_by_event       text,
        voided_at           timestamptz,
        void_reason         text,
        CONSTRAINT subscription_invoices_price_from_version
          FOREIGN KEY (plan_version_id, currency, fee_amount_minor, tax_treatment)
          REFERENCES subscription_plan_versions (id, currency, price_minor, tax_treatment),
        CONSTRAINT subscription_invoices_tax_not_negative CHECK (tax_amount_minor >= 0),
        CONSTRAINT subscription_invoices_tax_follows_treatment
          CHECK (tax_treatment <> 'none' OR tax_amount_minor = 0),
        CONSTRAINT subscription_invoices_total_is_fee_plus_tax
          CHECK (total_amount_minor = fee_amount_minor + tax_amount_minor),
        CONSTRAINT subscription_invoices_one_month
          CHECK (period_end = (period_start + interval '1 month')::date),
        CONSTRAINT subscription_invoices_status_valid CHECK (status IN ('issued', 'paid', 'void')),
        CONSTRAINT subscription_invoices_paid_complete
          CHECK ((status = 'paid') = (paid_at IS NOT NULL AND paid_by_event IS NOT NULL)
             AND (paid_at IS NULL) = (paid_by_event IS NULL)),
        CONSTRAINT subscription_invoices_void_complete
          CHECK ((status = 'void') = (voided_at IS NOT NULL) AND (voided_at IS NULL) = (void_reason IS NULL)),
        CONSTRAINT subscription_invoices_void_reason_valid
          CHECK (void_reason IS NULL OR void_reason IN ('lapsed', 'cancelled', 'never_paid', 'replaced')),
        CONSTRAINT subscription_invoices_reference_bounded
          CHECK (char_length(provider_reference) BETWEEN 1 AND 200),
        CONSTRAINT subscription_invoices_reference_once UNIQUE (provider, provider_reference)
      )
    `);
    // ADS-023: one invoice alive per period, and one unpaid at a time.
    await queryRunner.query(`
      CREATE UNIQUE INDEX subscription_invoices_one_per_period
        ON subscription_invoices (subscription_id, period_start) WHERE status <> 'void'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX subscription_invoices_one_open
        ON subscription_invoices (subscription_id) WHERE status = 'issued'
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_invoices_subscription_idx ON subscription_invoices (subscription_id, period_start)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_invoices_organization_idx ON subscription_invoices (organization_id, issued_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_invoices_plan_version_idx ON subscription_invoices (plan_version_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_invoices_currency_idx ON subscription_invoices (currency)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_invoices_guard() RETURNS trigger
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
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_invoices_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_invoices
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_invoices_guard()
    `);

    /* -------------------------------------------------------------- periods */
    await queryRunner.query(`
      CREATE TABLE subscription_periods (
        id               uuid         PRIMARY KEY,
        subscription_id  uuid         NOT NULL REFERENCES organization_subscriptions (id),
        invoice_id       uuid         REFERENCES subscription_invoices (id),
        plan_version_id  uuid         NOT NULL REFERENCES subscription_plan_versions (id),
        kind             text         NOT NULL,
        period           daterange    NOT NULL,
        granted_at       timestamptz  NOT NULL,
        CONSTRAINT subscription_periods_kind_valid CHECK (kind IN ('paid', 'trial')),
        CONSTRAINT subscription_periods_invoice_iff_paid CHECK ((kind = 'paid') = (invoice_id IS NOT NULL)),
        CONSTRAINT subscription_periods_bounded CHECK (
          NOT isempty(period) AND lower_inc(period) AND NOT upper_inc(period)
          AND NOT lower_inf(period) AND NOT upper_inf(period)
        ),
        CONSTRAINT subscription_periods_one_per_invoice UNIQUE (invoice_id),
        CONSTRAINT subscription_periods_no_overlap
          EXCLUDE USING gist (subscription_id WITH =, period WITH &&)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_periods_subscription_idx ON subscription_periods (subscription_id, period)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_periods_plan_version_idx ON subscription_periods (plan_version_id)`,
    );
    // Under the subscription's row lock: a paid period is exactly its paid
    // invoice's month and version; a trial is the first period, of the
    // trial's length, from the day it began; each starts where the last ended.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_periods_guard() RETURNS trigger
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
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_periods_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON subscription_periods
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_periods_guard()
    `);

    // Checked at commit: paying an invoice grants its month and posts it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_invoice_paid_complete() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        settled record;
        posting uuid;
      BEGIN
        SELECT id, status, currency, total_amount_minor INTO settled
          FROM subscription_invoices WHERE id = NEW.id;
        IF settled.status <> 'paid' THEN
          RETURN NULL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM subscription_periods WHERE invoice_id = settled.id) THEN
          RAISE EXCEPTION 'a paid invoice grants its month in the transaction that pays it'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_paid_grants_period';
        END IF;
        SELECT id INTO posting FROM ledger_postings
         WHERE kind = 'subscription_paid' AND source_type = 'subscription_invoice'
           AND source_id = settled.id::text AND currency = settled.currency;
        IF posting IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = posting AND a.type = 'provider_clearing'
                AND l.amount_minor = settled.total_amount_minor)
           OR NOT EXISTS (
             SELECT 1 FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = posting AND a.type = 'platform_revenue'
                AND l.amount_minor = -settled.total_amount_minor) THEN
          RAISE EXCEPTION 'a paid invoice posts subscription_paid, by its total, in the transaction that pays it'
            USING ERRCODE = '23514', CONSTRAINT = 'subscription_invoices_paid_posts';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER subscription_invoices_paid_settled
        AFTER UPDATE ON subscription_invoices DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_invoice_paid_complete()
    `);
    // Checked at commit: a live subscription is covered by a period.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_organization_subscription_live_covered() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM organization_subscriptions WHERE id = NEW.id AND state = 'live')
           AND NOT EXISTS (SELECT 1 FROM subscription_periods WHERE subscription_id = NEW.id) THEN
          RAISE EXCEPTION 'a subscription is live only with a period paid for, or a trial'
            USING ERRCODE = '23514', CONSTRAINT = 'organization_subscriptions_live_covered';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER organization_subscriptions_live_covered
        AFTER INSERT OR UPDATE ON organization_subscriptions DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_organization_subscription_live_covered()
    `);

    /* ----------------------------------------------------- provider events */
    await queryRunner.query(`
      CREATE TABLE subscription_payment_events (
        id                    uuid         PRIMARY KEY,
        provider              text         NOT NULL,
        provider_event_id     text         NOT NULL,
        type                  text         NOT NULL,
        provider_reference    text         NOT NULL,
        amount_minor          bigint       NOT NULL,
        currency              text         NOT NULL,
        occurred_at           timestamptz  NOT NULL,
        received_at           timestamptz  NOT NULL,
        invoice_id            uuid         NOT NULL REFERENCES subscription_invoices (id),
        outcome               text         NOT NULL,
        reconciliation_reason text,
        note                  text         NOT NULL,
        CONSTRAINT subscription_payment_events_once UNIQUE (provider, provider_event_id),
        CONSTRAINT subscription_payment_events_type_valid CHECK (
          type IN ('payment.processing', 'payment.succeeded', 'payment.failed',
                   'dispute.opened', 'dispute.won', 'dispute.lost')
        ),
        CONSTRAINT subscription_payment_events_amount_valid CHECK (amount_minor >= 0),
        CONSTRAINT subscription_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation')),
        CONSTRAINT subscription_payment_events_reason_valid CHECK (
          (outcome = 'reconciliation') = (reconciliation_reason IS NOT NULL)
          AND (reconciliation_reason IS NULL OR reconciliation_reason IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void', 'subscription_dispute'
          ))
        ),
        CONSTRAINT subscription_payment_events_note_bounded CHECK (char_length(note) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX subscription_payment_events_invoice_idx ON subscription_payment_events (invoice_id, received_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX subscription_payment_events_settlement_idx ON subscription_payment_events (provider, occurred_at)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_subscription_records_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: a record, once written, is never changed or deleted', TG_TABLE_NAME
          USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_immutable';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_payment_events_append_only
        BEFORE UPDATE OR DELETE ON subscription_payment_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_records_append_only()
    `);

    /* -------------------------------------------------------------- dunning */
    await queryRunner.query(`
      CREATE TABLE subscription_dunning_notices (
        id          uuid         PRIMARY KEY,
        invoice_id  uuid         NOT NULL REFERENCES subscription_invoices (id),
        step        text         NOT NULL,
        due_on      date         NOT NULL,
        written_at  timestamptz  NOT NULL,
        CONSTRAINT subscription_dunning_notices_step_valid
          CHECK (step IN ('overdue', 'reminder', 'final_notice')),
        CONSTRAINT subscription_dunning_notices_once UNIQUE (invoice_id, step)
      )
    `);
    await queryRunner.query(`
      CREATE TRIGGER subscription_dunning_notices_append_only
        BEFORE UPDATE OR DELETE ON subscription_dunning_notices
        FOR EACH ROW EXECUTE FUNCTION pmtp_subscription_records_append_only()
    `);

    /* ---------------------------------------------------------- entitlements */
    // ADS-021, ADS-024, ADS-025: what an organization's subscription grants
    // at an instant, from its periods and the clock alone. No row: nothing
    // does, and the caller applies the baseline. The dunning sequence's 14
    // days are SUBSCRIPTION_DUNNING_DAYS in the code, and a test holds the
    // two equal.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_organization_entitlements(p_organization uuid, p_at timestamptz)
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
      $$
    `);

    /* ------------------------------------------------------- finance queue */
    await queryRunner.query(`
      ALTER TABLE fee_reconciliation_items
        ADD COLUMN subscription_invoice_id uuid REFERENCES subscription_invoices (id),
        ADD CONSTRAINT fee_reconciliation_items_one_invoice
          CHECK (num_nonnulls(invoice_id, subscription_invoice_id) <= 1),
        DROP CONSTRAINT fee_reconciliation_items_outcome_valid
    `);
    await queryRunner.query(`
      ALTER TABLE fee_reconciliation_items
        ADD CONSTRAINT fee_reconciliation_items_outcome_valid CHECK (
          (origin = 'settlement' AND outcome IN ('matched', 'mismatched', 'missing', 'unexpected'))
          OR (origin = 'provider_event' AND outcome IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void', 'unmatched_dispute',
            'dispute_on_unpaid_invoice', 'subscription_dispute'))
        )
    `);
    await queryRunner.query(
      `CREATE INDEX fee_reconciliation_items_subscription_invoice_idx ON fee_reconciliation_items (subscription_invoice_id)`,
    );

    /* -------------------------------------------------------------- notices */
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN (${NOTICE_KINDS_BEFORE}, ${SUBSCRIPTION_NOTICE_KINDS}))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. Subscriptions, invoices, periods, provider events
    // and notices are records; down refuses while any exists, rather than
    // lose them.
    await queryRunner.query(`
      DO $$
      DECLARE
        held text[] := ARRAY[]::text[];
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM subscription_plans;
        IF n > 0 THEN held := held || format('%s plan(s)', n); END IF;
        SELECT count(*) INTO n FROM organization_subscriptions;
        IF n > 0 THEN held := held || format('%s subscription(s)', n); END IF;
        SELECT count(*) INTO n FROM fee_reconciliation_items
         WHERE subscription_invoice_id IS NOT NULL OR outcome = 'subscription_dispute';
        IF n > 0 THEN held := held || format('%s reconciliation item(s)', n); END IF;
        SELECT count(*) INTO n FROM organization_notices WHERE kind IN (${SUBSCRIPTION_NOTICE_KINDS});
        IF n > 0 THEN held := held || format('%s subscription notice(s)', n); END IF;
        SELECT count(*) INTO n FROM ledger_postings WHERE kind = 'subscription_paid';
        IF n > 0 THEN held := held || format('%s subscription posting(s)', n); END IF;
        IF cardinality(held) > 0 THEN
          RAISE EXCEPTION 'Cannot revert Subscriptions1797200000000 while it holds records the earlier schema cannot: %. Records are never dropped or rewritten to revert a migration; revert on a database without them.',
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
    await queryRunner.query(`
      DROP INDEX fee_reconciliation_items_subscription_invoice_idx;
      ALTER TABLE fee_reconciliation_items DROP CONSTRAINT fee_reconciliation_items_outcome_valid;
      ALTER TABLE fee_reconciliation_items
        ADD CONSTRAINT fee_reconciliation_items_outcome_valid CHECK (
          (origin = 'settlement' AND outcome IN ('matched', 'mismatched', 'missing', 'unexpected'))
          OR (origin = 'provider_event' AND outcome IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void', 'unmatched_dispute',
            'dispute_on_unpaid_invoice'))
        ),
        DROP CONSTRAINT fee_reconciliation_items_one_invoice,
        DROP COLUMN subscription_invoice_id;
    `);
    await queryRunner.query(`
      DROP FUNCTION pmtp_organization_entitlements(uuid, timestamptz);
      DROP TABLE subscription_dunning_notices;
      DROP TABLE subscription_payment_events;
      DROP TABLE subscription_periods;
      DROP TABLE subscription_invoices;
      DROP TABLE organization_subscriptions;
      DROP TABLE subscription_plan_versions;
      DROP TABLE subscription_plans;
      DROP FUNCTION pmtp_subscription_records_append_only();
      DROP FUNCTION pmtp_organization_subscription_live_covered();
      DROP FUNCTION pmtp_subscription_invoice_paid_complete();
      DROP FUNCTION pmtp_subscription_periods_guard();
      DROP FUNCTION pmtp_subscription_invoices_guard();
      DROP FUNCTION pmtp_organization_subscriptions_guard();
      DROP FUNCTION pmtp_subscription_plan_versions_guard();
      DROP FUNCTION pmtp_subscription_plans_guard();
      DROP FUNCTION pmtp_distinct_text_array(text[]);
    `);
  }
}
