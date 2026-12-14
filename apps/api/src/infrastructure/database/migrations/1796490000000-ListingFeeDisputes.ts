import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTICE_KINDS_BEFORE = `'organization_status_changed', 'mandate_revoked', 'mandate_expired',
  'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
  'listing_withdrawn', 'listing_expiring', 'listing_expired',
  'listing_review_decided', 'lead_first_response_overdue'`;

/**
 * Phase 7 slice 6 (ADR-0010): disputes and chargebacks of fee payments,
 * reconciliation against the provider's settlement report, and the fee
 * notices.
 *
 * **A charged-back payment ends its period** (settled 2026-12-13, FEE-019).
 * A dispute lost is the chargeback. In one transaction, the platform:
 *   - posts a reversal of the invoice's `listing_fee_paid`;
 *   - records `listing_fee_chargebacks`, which ends the period the payment
 *     bought.
 * A period is never edited or deleted. Its ending is a row of its own, and
 * a period covers a date only while no chargeback of its invoice ended it on
 * or before that date. The listing then stands `unpaid`. It fails the gate,
 * is hidden by every read at once, and lapses as `fee_lapsed` through the
 * slice 5 path. It forfeits a response window it was in. It stays
 * invoiceable, from today, so it can pay again and return.
 *
 * Because a period can now stop covering its dates, `no_overlap` compares
 * what each period still covers rather than its dates as granted. Otherwise
 * the invoice that brings a charged-back listing back would collide with
 * the dates the chargeback took away. An exclusion constraint cannot look
 * at another table, so the rule moves into the period guard, keeping its
 * name and its error code. It needs no lock of its own: a listing has one
 * unpaid invoice at a time, so two of its periods are never granted at once.
 *
 * **Money and coverage agree** (`listing_fee_chargebacks_reversed`, a
 * deferred trigger). At commit, a paid invoice with a chargeback must have
 * its payment reversed in the ledger. A payment's event and its chargeback
 * can arrive in either order, and be applied at once. Whichever commits
 * second locks the invoice and finds the other, so it must post the
 * reversal or be refused.
 *
 * **Reconciliation** (PAY-020, PAY-050 to PAY-052):
 *   - `fee_reconciliation_runs` records each comparison with the provider's
 *     settlement report, once per identical result;
 *   - `fee_reconciliation_items` is the finance queue, append-only, holding
 *     both money that paid nothing and settlement lines that disagree;
 *   - `fee_reconciliation_resolutions` records finance's answer to an item,
 *     beside it.
 *
 * **Notices:** four fee notice kinds, and `listing_fee_reminders`, which
 * holds one reminder per period.
 */
export class ListingFeeDisputes1796490000000 implements MigrationInterface {
  name = 'ListingFeeDisputes1796490000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ disputes */
    await queryRunner.query(`
      CREATE TABLE listing_fee_disputes (
        id                     uuid         PRIMARY KEY,
        invoice_id             uuid         NOT NULL REFERENCES listing_fee_invoices (id),
        provider               text         NOT NULL,
        provider_reference     text         NOT NULL,
        status                 text         NOT NULL,
        amount_minor           bigint       NOT NULL,
        currency               text         NOT NULL REFERENCES currencies (code),
        opened_at              timestamptz  NOT NULL,
        evidence               jsonb,
        evidence_digest        text,
        evidence_submitted_at  timestamptz,
        evidence_submitted_by  uuid         REFERENCES users (id),
        decided_at             timestamptz,
        CONSTRAINT listing_fee_disputes_one_per_payment UNIQUE (provider, provider_reference),
        CONSTRAINT listing_fee_disputes_status_valid
          CHECK (status IN ('open', 'evidence_submitted', 'won', 'lost')),
        CONSTRAINT listing_fee_disputes_amount_positive CHECK (amount_minor > 0),
        CONSTRAINT listing_fee_disputes_evidence_complete CHECK (
          (evidence IS NULL) = (evidence_digest IS NULL)
          AND (evidence IS NULL) = (evidence_submitted_at IS NULL)
          AND (evidence IS NULL) = (evidence_submitted_by IS NULL)
        ),
        CONSTRAINT listing_fee_disputes_evidence_before_submitted
          CHECK (status <> 'evidence_submitted' OR evidence IS NOT NULL),
        CONSTRAINT listing_fee_disputes_decided_complete
          CHECK ((status IN ('won', 'lost')) = (decided_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_fee_disputes_invoice_idx ON listing_fee_disputes (invoice_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_fee_disputes_opened_idx ON listing_fee_disputes (opened_at, id)`,
    );
    await queryRunner.query(`
      CREATE INDEX listing_fee_disputes_submitted_by_idx ON listing_fee_disputes (evidence_submitted_by)
        WHERE evidence_submitted_by IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_disputes_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a dispute is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_disputes_transition';
        END IF;
        IF TG_OP = 'INSERT' THEN
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.invoice_id <> OLD.invoice_id OR NEW.provider <> OLD.provider
           OR NEW.provider_reference <> OLD.provider_reference
           OR NEW.amount_minor <> OLD.amount_minor OR NEW.currency <> OLD.currency
           OR NEW.opened_at <> OLD.opened_at
           OR (OLD.evidence IS NOT NULL AND (
                NEW.evidence IS DISTINCT FROM OLD.evidence
                OR NEW.evidence_digest IS DISTINCT FROM OLD.evidence_digest
                OR NEW.evidence_submitted_at IS DISTINCT FROM OLD.evidence_submitted_at
                OR NEW.evidence_submitted_by IS DISTINCT FROM OLD.evidence_submitted_by)) THEN
          RAISE EXCEPTION 'a dispute''s payment and its evidence are fixed once recorded'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_disputes_transition';
        END IF;
        IF NOT (
          (OLD.status = 'open' AND NEW.status IN ('open', 'evidence_submitted', 'won', 'lost'))
          OR (OLD.status = 'evidence_submitted' AND NEW.status IN ('evidence_submitted', 'won', 'lost'))
        ) OR (OLD.status = NEW.status AND NEW.evidence IS NOT DISTINCT FROM OLD.evidence) THEN
          RAISE EXCEPTION 'a dispute moves open, then evidence submitted, then won or lost, and is final once decided'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_disputes_transition';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_disputes_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON listing_fee_disputes
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_disputes_guard()
    `);

    /* ---------------------------------------------------------- chargebacks */
    await queryRunner.query(`
      CREATE TABLE listing_fee_chargebacks (
        id               uuid         PRIMARY KEY,
        dispute_id       uuid         NOT NULL REFERENCES listing_fee_disputes (id),
        invoice_id       uuid         NOT NULL REFERENCES listing_fee_invoices (id),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        amount_minor     bigint       NOT NULL,
        currency         text         NOT NULL REFERENCES currencies (code),
        ends_on          date         NOT NULL,
        charged_back_at  timestamptz  NOT NULL,
        recorded_at      timestamptz  NOT NULL,
        CONSTRAINT listing_fee_chargebacks_once_per_dispute UNIQUE (dispute_id),
        CONSTRAINT listing_fee_chargebacks_once_per_invoice UNIQUE (invoice_id),
        CONSTRAINT listing_fee_chargebacks_amount_positive CHECK (amount_minor > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_fee_chargebacks_listing_idx ON listing_fee_chargebacks (listing_id)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_chargebacks_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        dispute record;
        invoice record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a chargeback is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_chargebacks_immutable';
        END IF;
        SELECT status, invoice_id, amount_minor, currency INTO dispute
          FROM listing_fee_disputes WHERE id = NEW.dispute_id;
        SELECT listing_id INTO invoice FROM listing_fee_invoices WHERE id = NEW.invoice_id;
        IF dispute.status IS DISTINCT FROM 'lost' OR dispute.invoice_id <> NEW.invoice_id
           OR dispute.amount_minor <> NEW.amount_minor OR dispute.currency <> NEW.currency
           OR invoice.listing_id IS DISTINCT FROM NEW.listing_id THEN
          RAISE EXCEPTION 'a chargeback is a lost dispute''s, for its invoice and its amount'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_chargebacks_from_lost_dispute';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_chargebacks_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON listing_fee_chargebacks
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_chargebacks_guard()
    `);

    // What a period still covers: its dates up to a chargeback's ending, or
    // nothing if the ending came before it began.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_period_live(p_period daterange, p_ends_on date)
      RETURNS daterange LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN p_ends_on IS NULL THEN p_period
          ELSE daterange(lower(p_period),
                         greatest(lower(p_period), least(upper(p_period), p_ends_on)), '[)')
        END
      $$
    `);

    // FEE-019, INV-B6: a paid invoice with a chargeback has its payment
    // reversed by commit. The invoice's row lock orders this against the
    // payment, so whichever checks second waits for the other and sees it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_chargeback_reversed(p_invoice uuid) RETURNS void
      LANGUAGE plpgsql AS $$
      DECLARE
        current_status text;
      BEGIN
        -- NO KEY UPDATE, the lock a payment's own UPDATE of the invoice holds:
        -- it waits for that payment, and not for the key-share locks the
        -- dispute's and the chargeback's foreign keys take on the same row.
        SELECT status INTO current_status FROM listing_fee_invoices WHERE id = p_invoice
          FOR NO KEY UPDATE;
        IF current_status = 'paid'
           AND EXISTS (SELECT 1 FROM listing_fee_chargebacks WHERE invoice_id = p_invoice)
           AND NOT EXISTS (
             SELECT 1 FROM ledger_postings paid
               JOIN ledger_postings reversal ON reversal.reverses_posting_id = paid.id
              WHERE paid.kind = 'listing_fee_paid' AND paid.source_type = 'listing_fee_invoice'
                AND paid.source_id = p_invoice::text
           ) THEN
          RAISE EXCEPTION 'a charged-back payment of a paid invoice is reversed in the ledger in the same commit'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_chargebacks_reversed';
        END IF;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_chargebacks_reversed() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'listing_fee_chargebacks' THEN
          PERFORM pmtp_listing_fee_chargeback_reversed(NEW.invoice_id);
        ELSIF NEW.status = 'paid' THEN
          PERFORM pmtp_listing_fee_chargeback_reversed(NEW.id);
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER listing_fee_chargebacks_reversed
        AFTER INSERT ON listing_fee_chargebacks DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_chargebacks_reversed()
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER listing_fee_invoices_chargeback_reversed
        AFTER UPDATE ON listing_fee_invoices DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_chargebacks_reversed()
    `);

    /* ------------------------------------------------ periods: live overlap */
    await queryRunner.query(
      `ALTER TABLE listing_fee_periods DROP CONSTRAINT listing_fee_periods_no_overlap`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_periods_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        invoice record;
        own_end date;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a granted period is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_periods_immutable';
        END IF;
        SELECT status, listing_id, period_start, period_end INTO invoice
          FROM listing_fee_invoices WHERE id = NEW.invoice_id;
        IF invoice.status IS DISTINCT FROM 'paid'
           OR invoice.listing_id <> NEW.listing_id
           OR NEW.period <> daterange(invoice.period_start, invoice.period_end, '[)') THEN
          RAISE EXCEPTION 'a period is granted by a paid invoice, for exactly its dates'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_periods_from_paid_invoice';
        END IF;
        -- No two periods of a listing cover one date: compared on what each
        -- still covers, since a chargeback ends a period without editing it.
        -- Two grants for one listing never run at once: a period is granted
        -- by paying an invoice, and a listing has one unpaid invoice at a time
        -- (listing_fee_invoices_one_open).
        SELECT ends_on INTO own_end FROM listing_fee_chargebacks WHERE invoice_id = NEW.invoice_id;
        IF EXISTS (
          SELECT 1 FROM listing_fee_periods p
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = p.invoice_id
           WHERE p.listing_id = NEW.listing_id AND p.id <> NEW.id
             -- A second period of the same invoice is one_per_invoice's to refuse.
             AND p.invoice_id <> NEW.invoice_id
             AND pmtp_listing_fee_period_live(p.period, c.ends_on)
                 && pmtp_listing_fee_period_live(NEW.period, own_end)
        ) THEN
          RAISE EXCEPTION 'two periods of one listing never cover the same date'
            USING ERRCODE = '23P01', CONSTRAINT = 'listing_fee_periods_no_overlap';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    /* ------------------------------------------------------ standing again */
    // Slice 5's four answers, with a chargeback: a charged-back period covers
    // nothing from its ending on, and a listing with a chargeback has no
    // response window to fall back on.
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
          SELECT 1 FROM listing_fee_periods fp
            LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
           WHERE fp.listing_id = p_listing
             AND pmtp_listing_fee_period_live(fp.period, c.ends_on) @> today
        ) THEN
          RETURN 'paid';
        END IF;
        IF listing.status = 'published' AND listing.published_at < begins
           AND today < ((begins AT TIME ZONE listing.time_zone)::date + interval '1 month')::date
           AND NOT EXISTS (SELECT 1 FROM listing_fee_chargebacks WHERE listing_id = p_listing) THEN
          RETURN 'response_window';
        END IF;
        RETURN 'unpaid';
      END;
      $$
    `);

    /* ------------------------------------------------------ provider events */
    await queryRunner.query(`
      ALTER TABLE listing_fee_payment_events
        DROP CONSTRAINT listing_fee_payment_events_type_valid,
        ADD CONSTRAINT listing_fee_payment_events_type_valid CHECK (
          type IN ('payment.processing', 'payment.succeeded', 'payment.failed',
                   'dispute.opened', 'dispute.won', 'dispute.lost')
        ),
        DROP CONSTRAINT listing_fee_payment_events_outcome_valid,
        ADD CONSTRAINT listing_fee_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation', 'disputed', 'charged_back')),
        DROP CONSTRAINT listing_fee_payment_events_reason_valid,
        ADD CONSTRAINT listing_fee_payment_events_reason_valid CHECK (
          (outcome = 'reconciliation') = (reconciliation_reason IS NOT NULL)
          AND (reconciliation_reason IS NULL OR reconciliation_reason IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void', 'dispute_on_unpaid_invoice'
          ))
        )
    `);

    /* -------------------------------------------------------- reconciliation */
    await queryRunner.query(`
      CREATE TABLE fee_reconciliation_runs (
        id               uuid         PRIMARY KEY,
        provider         text         NOT NULL,
        settlement_date  date         NOT NULL,
        result_digest    text         NOT NULL,
        matched          integer      NOT NULL,
        mismatched       integer      NOT NULL,
        missing          integer      NOT NULL,
        unexpected       integer      NOT NULL,
        ran_at           timestamptz  NOT NULL,
        ran_by           uuid         REFERENCES users (id),
        CONSTRAINT fee_reconciliation_runs_once_per_result
          UNIQUE (provider, settlement_date, result_digest),
        CONSTRAINT fee_reconciliation_runs_counts_valid
          CHECK (matched >= 0 AND mismatched >= 0 AND missing >= 0 AND unexpected >= 0),
        CONSTRAINT fee_reconciliation_runs_digest_shape CHECK (result_digest ~ '^[0-9a-f]{64}$')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX fee_reconciliation_runs_ran_by_idx ON fee_reconciliation_runs (ran_by)
        WHERE ran_by IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE TABLE fee_reconciliation_items (
        id                     uuid         PRIMARY KEY,
        origin                 text         NOT NULL,
        outcome                text         NOT NULL,
        kind                   text         NOT NULL,
        provider               text         NOT NULL,
        provider_event_id      text,
        provider_reference     text,
        invoice_id             uuid         REFERENCES listing_fee_invoices (id),
        settlement_date        date,
        run_id                 uuid         REFERENCES fee_reconciliation_runs (id),
        platform_amount_minor  bigint,
        provider_amount_minor  bigint,
        currency               text,
        note                   text         NOT NULL,
        found_at               timestamptz  NOT NULL,
        CONSTRAINT fee_reconciliation_items_origin_valid
          CHECK (origin IN ('provider_event', 'settlement')),
        CONSTRAINT fee_reconciliation_items_kind_valid CHECK (kind IN ('payment', 'chargeback')),
        CONSTRAINT fee_reconciliation_items_outcome_valid CHECK (
          (origin = 'settlement' AND outcome IN ('matched', 'mismatched', 'missing', 'unexpected'))
          OR (origin = 'provider_event' AND outcome IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void', 'unmatched_dispute',
            'dispute_on_unpaid_invoice'))
        ),
        CONSTRAINT fee_reconciliation_items_settlement_complete CHECK (
          (origin = 'settlement') = (settlement_date IS NOT NULL)
          AND (origin = 'settlement') = (run_id IS NOT NULL)
        ),
        CONSTRAINT fee_reconciliation_items_event_named
          CHECK (origin <> 'provider_event' OR provider_event_id IS NOT NULL),
        CONSTRAINT fee_reconciliation_items_amounts_valid CHECK (
          (platform_amount_minor IS NULL OR platform_amount_minor >= 0)
          AND (provider_amount_minor IS NULL OR provider_amount_minor >= 0)
          AND ((platform_amount_minor IS NULL AND provider_amount_minor IS NULL) = (currency IS NULL))
        ),
        CONSTRAINT fee_reconciliation_items_note_bounded CHECK (char_length(note) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX fee_reconciliation_items_once_per_event
        ON fee_reconciliation_items (provider, provider_event_id) WHERE origin = 'provider_event'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX fee_reconciliation_items_once_per_line
        ON fee_reconciliation_items (provider, settlement_date, kind, provider_event_id, outcome)
        WHERE origin = 'settlement'
    `);
    await queryRunner.query(
      `CREATE INDEX fee_reconciliation_items_found_idx ON fee_reconciliation_items (found_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX fee_reconciliation_items_invoice_idx ON fee_reconciliation_items (invoice_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX fee_reconciliation_items_run_idx ON fee_reconciliation_items (run_id)`,
    );
    await queryRunner.query(`
      CREATE TABLE fee_reconciliation_resolutions (
        id           uuid         PRIMARY KEY,
        item_id      uuid         NOT NULL REFERENCES fee_reconciliation_items (id),
        resolved_by  uuid         NOT NULL REFERENCES users (id),
        resolved_at  timestamptz  NOT NULL,
        note         text         NOT NULL,
        CONSTRAINT fee_reconciliation_resolutions_once UNIQUE (item_id),
        CONSTRAINT fee_reconciliation_resolutions_note_bounded
          CHECK (char_length(note) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX fee_reconciliation_resolutions_by_idx ON fee_reconciliation_resolutions (resolved_by)`,
    );
    for (const table of [
      'fee_reconciliation_runs',
      'fee_reconciliation_items',
      'fee_reconciliation_resolutions',
    ]) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
      `);
    }
    // A matched item is not open, and a resolution is for an open one.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_fee_reconciliation_resolution_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT outcome FROM fee_reconciliation_items WHERE id = NEW.item_id) = 'matched' THEN
          RAISE EXCEPTION 'a matched item needs no resolution'
            USING ERRCODE = '23514', CONSTRAINT = 'fee_reconciliation_resolutions_open_item';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER fee_reconciliation_resolutions_open_item
        BEFORE INSERT ON fee_reconciliation_resolutions
        FOR EACH ROW EXECUTE FUNCTION pmtp_fee_reconciliation_resolution_guard()
    `);

    /* -------------------------------------------------------------- notices */
    await queryRunner.query(`
      CREATE TABLE listing_fee_reminders (
        period_id  uuid         PRIMARY KEY REFERENCES listing_fee_periods (id),
        sent_at    timestamptz  NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_reminders_append_only BEFORE UPDATE OR DELETE ON listing_fee_reminders
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    // Published listings whose paid period covering today ends within
    // p_days, with nothing paid after it and no reminder sent for it yet.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_periods_ending(p_at timestamptz, p_days integer, p_limit integer)
      RETURNS TABLE (period_id uuid, listing_id uuid, organization_id uuid, invoice_id uuid,
                     ends_on date, time_zone text)
      LANGUAGE sql STABLE AS $$
        SELECT fp.id, fp.listing_id, i.organization_id, fp.invoice_id,
               upper(pmtp_listing_fee_period_live(fp.period, c.ends_on)), pr.time_zone
          FROM listing_fee_periods fp
          JOIN listing_fee_invoices i ON i.id = fp.invoice_id
          JOIN listings l ON l.id = fp.listing_id
          JOIN properties pr ON pr.id = l.property_id
          LEFT JOIN listing_fee_chargebacks c ON c.invoice_id = fp.invoice_id
         WHERE l.status = 'published' AND pr.time_zone IS NOT NULL
           AND pmtp_listing_fee_period_live(fp.period, c.ends_on) @> (p_at AT TIME ZONE pr.time_zone)::date
           AND upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
               <= (p_at AT TIME ZONE pr.time_zone)::date + p_days
           AND NOT EXISTS (
             SELECT 1 FROM listing_fee_periods later
               LEFT JOIN listing_fee_chargebacks lc ON lc.invoice_id = later.invoice_id
              WHERE later.listing_id = fp.listing_id AND later.id <> fp.id
                AND pmtp_listing_fee_period_live(later.period, lc.ends_on)
                    @> upper(pmtp_listing_fee_period_live(fp.period, c.ends_on))
           )
           AND NOT EXISTS (SELECT 1 FROM listing_fee_reminders r WHERE r.period_id = fp.id)
         ORDER BY fp.id
         LIMIT p_limit
      $$
    `);
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN (${NOTICE_KINDS_BEFORE},
                        'listing_fee_invoice_issued', 'listing_fee_invoice_paid',
                        'listing_fee_period_ending', 'listing_fee_charged_back'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. Notices, disputes, chargebacks, dispute events and
    // reconciliation records are records; down refuses while any exists,
    // rather than lose them. Phase 7 slice 7 made the refusal say so: before
    // it, each surfaced as a raw check violation, such as
    // listing_fee_payment_events_type_valid for a chargeback.
    // Edited in place, as an allowed exception to forward-only: down() has
    // run on no database beyond reach, and this only refuses more clearly.
    // The reasoning and its limits: phase 7 evidence, slice 7, fix 4.
    await queryRunner.query(`
      DO $$
      DECLARE
        held text[] := ARRAY[]::text[];
        n bigint;
      BEGIN
        SELECT count(*) INTO n FROM listing_fee_chargebacks;
        IF n > 0 THEN held := held || format('%s chargeback(s)', n); END IF;
        SELECT count(*) INTO n FROM listing_fee_disputes;
        IF n > 0 THEN held := held || format('%s dispute(s)', n); END IF;
        SELECT count(*) INTO n FROM listing_fee_payment_events
         WHERE type LIKE 'dispute.%' OR outcome IN ('disputed', 'charged_back')
            OR reconciliation_reason = 'dispute_on_unpaid_invoice';
        IF n > 0 THEN held := held || format('%s dispute event(s)', n); END IF;
        SELECT count(*) INTO n FROM organization_notices
         WHERE kind IN ('listing_fee_invoice_issued', 'listing_fee_invoice_paid',
                        'listing_fee_period_ending', 'listing_fee_charged_back');
        IF n > 0 THEN held := held || format('%s fee notice(s)', n); END IF;
        SELECT (SELECT count(*) FROM fee_reconciliation_runs)
             + (SELECT count(*) FROM fee_reconciliation_items) INTO n;
        IF n > 0 THEN held := held || format('%s reconciliation record(s)', n); END IF;
        IF cardinality(held) > 0 THEN
          RAISE EXCEPTION 'Cannot revert ListingFeeDisputes1796490000000 while it holds records the earlier schema cannot: %. Records are never dropped or rewritten to revert a migration; revert on a database without them.',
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
      DROP FUNCTION pmtp_listing_fee_periods_ending(timestamptz, integer, integer);
      DROP TABLE listing_fee_reminders;
      DROP TABLE fee_reconciliation_resolutions;
      DROP FUNCTION pmtp_fee_reconciliation_resolution_guard();
      DROP TABLE fee_reconciliation_items;
      DROP TABLE fee_reconciliation_runs;
    `);
    await queryRunner.query(`
      ALTER TABLE listing_fee_payment_events
        DROP CONSTRAINT listing_fee_payment_events_type_valid,
        ADD CONSTRAINT listing_fee_payment_events_type_valid CHECK (
          type IN ('payment.processing', 'payment.succeeded', 'payment.failed')
        ),
        DROP CONSTRAINT listing_fee_payment_events_outcome_valid,
        ADD CONSTRAINT listing_fee_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation')),
        DROP CONSTRAINT listing_fee_payment_events_reason_valid,
        ADD CONSTRAINT listing_fee_payment_events_reason_valid CHECK (
          (outcome = 'reconciliation') = (reconciliation_reason IS NOT NULL)
          AND (reconciliation_reason IS NULL OR reconciliation_reason IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void'
          ))
        )
    `);
    await queryRunner.query(`
      DROP TRIGGER listing_fee_invoices_chargeback_reversed ON listing_fee_invoices;
      DROP TRIGGER listing_fee_chargebacks_reversed ON listing_fee_chargebacks;
      DROP FUNCTION pmtp_listing_fee_chargebacks_reversed();
      DROP FUNCTION pmtp_listing_fee_chargeback_reversed(uuid);
    `);
    // The billing-currency standing, without chargebacks.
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
      CREATE OR REPLACE FUNCTION pmtp_listing_fee_periods_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        invoice record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a granted period is never changed or deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_periods_immutable';
        END IF;
        SELECT status, listing_id, period_start, period_end INTO invoice
          FROM listing_fee_invoices WHERE id = NEW.invoice_id;
        IF invoice.status IS DISTINCT FROM 'paid'
           OR invoice.listing_id <> NEW.listing_id
           OR NEW.period <> daterange(invoice.period_start, invoice.period_end, '[)') THEN
          RAISE EXCEPTION 'a period is granted by a paid invoice, for exactly its dates'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_periods_from_paid_invoice';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      ALTER TABLE listing_fee_periods ADD CONSTRAINT listing_fee_periods_no_overlap
        EXCLUDE USING gist (listing_id WITH =, period WITH &&)
    `);
    await queryRunner.query(`
      DROP TABLE listing_fee_chargebacks;
      DROP FUNCTION pmtp_listing_fee_chargebacks_guard();
      DROP FUNCTION pmtp_listing_fee_period_live(daterange, date);
      DROP TABLE listing_fee_disputes;
      DROP FUNCTION pmtp_listing_fee_disputes_guard();
    `);
  }
}
