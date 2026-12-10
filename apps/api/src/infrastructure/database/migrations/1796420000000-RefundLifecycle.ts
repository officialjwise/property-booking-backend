import type { MigrationInterface, QueryRunner } from 'typeorm';

const priorReasons =
  "'payment_after_hold_ended', 'restriction_failed_at_confirmation', 'amount_mismatch', " +
  "'payment_for_ended_booking', 'cancelled_with_uncertain_payment', 'unmatched_payment', 'older_capture'";

/**
 * Phase 7 slice 4a: refunds become a provider-settled lifecycle on the
 * ledger (PAY-032 to PAY-035, PAY-039, INV-B7).
 *
 * 1. A refund row carries its attempts, its next attempt, the provider's
 *    reference and when it settled.
 * 2. A provider's refund outcome is a verified event like a payment's.
 * 3. PAY-033 in the database: the refunds of a booking never exceed what was
 *    captured for it, checked at commit with the booking locked.
 * 4. Records from before the ledger are posted to it, once: every verified
 *    capture, and every refund requested, so their money can be refunded and
 *    read back from the ledger. A confirmed booking from then has no
 *    commission accrual; finance is alerted to each rather than guessed for.
 */
export class RefundLifecycle1796420000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE refunds
        ADD COLUMN attempts            integer      NOT NULL DEFAULT 0,
        ADD COLUMN next_attempt_at     timestamptz,
        ADD COLUMN provider_reference  text,
        ADD COLUMN failure_code        text,
        ADD COLUMN settled_at          timestamptz,
        ADD COLUMN updated_at          timestamptz;
      UPDATE refunds SET updated_at = created_at,
        next_attempt_at = CASE WHEN status IN ('requested', 'failed') THEN created_at END;
      ALTER TABLE refunds
        ALTER COLUMN updated_at SET NOT NULL,
        ALTER COLUMN attempts DROP DEFAULT,
        ADD CONSTRAINT refunds_attempts_valid CHECK (attempts >= 0),
        ADD CONSTRAINT refunds_provider_reference_once UNIQUE (provider_reference),
        ADD CONSTRAINT refunds_provider_reference_bounded
          CHECK (provider_reference IS NULL OR char_length(provider_reference) BETWEEN 1 AND 200),
        ADD CONSTRAINT refunds_failure_code_bounded
          CHECK (failure_code IS NULL OR char_length(failure_code) BETWEEN 1 AND 100),
        -- Settled exactly when the provider said so; a refund still owed is always due again.
        ADD CONSTRAINT refunds_settled_complete
          CHECK ((status = 'settled') = (settled_at IS NOT NULL)),
        ADD CONSTRAINT refunds_due_when_owed
          CHECK ((status IN ('requested', 'failed')) = (next_attempt_at IS NOT NULL)),
        ADD CONSTRAINT refunds_submitted_has_reference
          CHECK (status NOT IN ('processing', 'settled') OR provider_reference IS NOT NULL);
      CREATE INDEX refunds_due_idx ON refunds (next_attempt_at)
        WHERE status IN ('requested', 'failed');
    `);

    await runner.query(`
      ALTER TABLE payment_events DROP CONSTRAINT payment_events_type_valid,
        ADD CONSTRAINT payment_events_type_valid CHECK (type IN (
          'payment.processing', 'payment.succeeded', 'payment.failed',
          'refund.succeeded', 'refund.failed'
        ));
      ALTER TABLE reconciliation_items DROP CONSTRAINT reconciliation_items_reason_valid,
        ADD CONSTRAINT reconciliation_items_reason_valid
          CHECK (reason IN (${priorReasons}, 'unmatched_refund'));
    `);

    // 4. The records from before the ledger, posted once.
    await runner.query(`
      INSERT INTO ledger_accounts (id, type, currency, organization_id, created_at)
      SELECT gen_random_uuid(), t.type, c.currency, NULL, now()
        FROM (SELECT currency FROM payment_events WHERE type = 'payment.succeeded'
              UNION SELECT currency FROM refunds) c
       CROSS JOIN (VALUES ('provider_clearing'), ('guest_prepayment_liability'), ('refunds_payable')) t (type)
      ON CONFLICT DO NOTHING;

      CREATE TEMPORARY TABLE legacy_captures ON COMMIT DROP AS
      SELECT gen_random_uuid() AS posting_id, e.*
        FROM payment_events e
       WHERE e.type = 'payment.succeeded' AND e.amount_minor > 0
         AND NOT EXISTS (
           SELECT 1 FROM ledger_postings p
            WHERE p.source_type = 'payment_event'
              AND p.source_id = e.provider || ':' || e.provider_event_id
              AND p.kind = 'payment_captured');

      INSERT INTO ledger_postings
        (id, kind, currency, idempotency_key, source_type, source_id, booking_id,
         external_reference, reverses_posting_id, reason, details, line_count,
         effective_at, recorded_at, recorded_by)
      SELECT posting_id, 'payment_captured', currency,
             'payment_captured:' || provider || ':' || provider_event_id,
             'payment_event', provider || ':' || provider_event_id, booking_id,
             provider_reference, NULL,
             'A verified capture recorded before the ledger existed.',
             jsonb_build_object('provider', provider, 'providerEventId', provider_event_id,
                                'backfilled', true),
             2, occurred_at, now(), NULL
        FROM legacy_captures;

      INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
      SELECT gen_random_uuid(), c.posting_id, a.id, c.currency, c.amount_minor
        FROM legacy_captures c
        JOIN ledger_accounts a
          ON a.type = 'provider_clearing' AND a.currency = c.currency AND a.organization_id IS NULL
      UNION ALL
      SELECT gen_random_uuid(), c.posting_id, a.id, c.currency, -c.amount_minor
        FROM legacy_captures c
        JOIN ledger_accounts a
          ON a.type = 'guest_prepayment_liability' AND a.currency = c.currency
         AND a.organization_id IS NULL;

      INSERT INTO finance_alerts
        (id, kind, subject_type, subject_id, dedupe_key, summary, details, raised_at)
      SELECT gen_random_uuid(), 'commission_unresolved', 'booking', c.booking_id::text,
             'commission_unresolved:' || c.provider || ':' || c.provider_event_id,
             'A booking confirmed before the ledger existed has no commission accrued. Its prepayment stays owed to the guest until finance settles it.',
             jsonb_build_object('bookingId', c.booking_id, 'backfilled', true),
             now()
        FROM legacy_captures c
       WHERE c.outcome = 'confirmed' AND c.booking_id IS NOT NULL
      ON CONFLICT DO NOTHING;

      -- A refund requested before this migration draws back from wherever its
      -- booking's money sits, in proportion, as RefundOwed does now: the
      -- prepayment for a booking never earned out, otherwise the commission's
      -- accounts. Largest remainder, ties to the lower account id; the parts
      -- sum to the refund exactly.
      CREATE TEMPORARY TABLE legacy_refund_parts ON COMMIT DROP AS
      WITH legacy AS (
        SELECT r.* FROM refunds r
         WHERE NOT EXISTS (
           SELECT 1 FROM ledger_postings p
            WHERE p.source_type = 'refund' AND p.source_id = r.id::text AND p.kind = 'refund_owed')
      ),
      held AS (
        -- sum() of bigint is numeric: cast back, so the division below is integer division.
        SELECT r.id AS refund_id, r.amount_minor AS amount, a.id AS account_id,
               (-sum(l.amount_minor))::bigint AS weight
          FROM legacy r
          JOIN ledger_postings p ON p.booking_id = r.booking_id AND p.currency = r.currency
          JOIN ledger_lines l ON l.posting_id = p.id
          JOIN ledger_accounts a ON a.id = l.account_id
         WHERE a.type IN ('guest_prepayment_liability', 'tax_collected', 'platform_revenue',
                          'supplier_liability')
         GROUP BY r.id, r.amount_minor, a.id
        HAVING -sum(l.amount_minor) > 0
      ),
      funded AS (
        SELECT refund_id, sum(weight)::bigint AS total FROM held GROUP BY refund_id
        HAVING sum(weight) >= max(amount)
      ),
      parts AS (
        SELECT h.refund_id, h.amount, h.account_id,
               (h.amount * h.weight) / f.total AS base,
               (h.amount * h.weight) % f.total AS dropped
          FROM held h JOIN funded f USING (refund_id)
      ),
      ranked AS (
        SELECT parts.*,
               row_number() OVER (PARTITION BY refund_id ORDER BY dropped DESC, account_id) AS rank,
               amount - (sum(base) OVER (PARTITION BY refund_id))::bigint AS leftover
          FROM parts
      )
      SELECT refund_id, account_id,
             base + CASE WHEN rank <= leftover THEN 1 ELSE 0 END AS part
        FROM ranked;
      DELETE FROM legacy_refund_parts WHERE part = 0;

      CREATE TEMPORARY TABLE legacy_refunds ON COMMIT DROP AS
      SELECT gen_random_uuid() AS posting_id, r.*,
             (SELECT count(*) FROM legacy_refund_parts x WHERE x.refund_id = r.id) AS part_count
        FROM refunds r
       WHERE EXISTS (SELECT 1 FROM legacy_refund_parts x WHERE x.refund_id = r.id);

      INSERT INTO ledger_postings
        (id, kind, currency, idempotency_key, source_type, source_id, booking_id,
         external_reference, reverses_posting_id, reason, details, line_count,
         effective_at, recorded_at, recorded_by)
      SELECT posting_id, 'refund_owed', currency, 'refund_owed:' || id, 'refund', id::text,
             booking_id, NULL, NULL,
             'A refund requested before refunds were posted, now owed to the guest.',
             jsonb_build_object('refundId', id, 'backfilled', true),
             part_count + 1, created_at, now(), NULL
        FROM legacy_refunds;

      INSERT INTO ledger_lines (id, posting_id, account_id, currency, amount_minor)
      SELECT gen_random_uuid(), r.posting_id, x.account_id, r.currency, x.part
        FROM legacy_refunds r JOIN legacy_refund_parts x ON x.refund_id = r.id
      UNION ALL
      SELECT gen_random_uuid(), r.posting_id, a.id, r.currency, -r.amount_minor
        FROM legacy_refunds r
        JOIN ledger_accounts a
          ON a.type = 'refunds_payable' AND a.currency = r.currency AND a.organization_id IS NULL;

      -- A refund nothing is held for cannot be drawn back: finance settles it by hand.
      INSERT INTO finance_alerts
        (id, kind, subject_type, subject_id, dedupe_key, summary, details, raised_at)
      SELECT gen_random_uuid(), 'refund_manual_settlement', 'refund', r.id::text,
             'refund_manual_settlement:' || r.id,
             'A refund requested before refunds were posted has no captured money held for its booking. Settle it by hand.',
             jsonb_build_object('bookingId', r.booking_id, 'amountMinor', r.amount_minor,
                                'backfilled', true),
             now()
        FROM refunds r
       WHERE NOT EXISTS (
               SELECT 1 FROM ledger_postings p
                WHERE p.source_type = 'refund' AND p.source_id = r.id::text AND p.kind = 'refund_owed')
      ON CONFLICT DO NOTHING;
      UPDATE refunds r SET status = 'manual_settlement_required', next_attempt_at = NULL,
             failure_code = 'not_held', updated_at = now()
       WHERE NOT EXISTS (
               SELECT 1 FROM ledger_postings p
                WHERE p.source_type = 'refund' AND p.source_id = r.id::text AND p.kind = 'refund_owed');
    `);

    // 3. PAY-033, checked last so the backfilled captures count.
    await runner.query(`
      CREATE FUNCTION pmtp_refunds_within_capture() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        captured bigint;
        owed bigint;
      BEGIN
        -- Two refunds for one booking committing at once: the second waits here,
        -- then counts the first.
        PERFORM 1 FROM bookings WHERE id = NEW.booking_id FOR UPDATE;
        SELECT coalesce(sum(l.amount_minor), 0) INTO captured
          FROM ledger_postings p
          JOIN ledger_lines l ON l.posting_id = p.id
         WHERE p.booking_id = NEW.booking_id AND p.kind = 'payment_captured'
           AND p.currency = NEW.currency AND l.amount_minor > 0;
        SELECT coalesce(sum(amount_minor), 0) INTO owed
          FROM refunds WHERE booking_id = NEW.booking_id AND currency = NEW.currency;
        IF owed > captured THEN
          RAISE EXCEPTION 'refunds of % exceed the % captured for booking %', owed, captured,
            NEW.booking_id
            USING ERRCODE = '23514', CONSTRAINT = 'refunds_within_capture';
        END IF;
        RETURN NULL;
      END $$;

      CREATE CONSTRAINT TRIGGER refunds_within_capture
        AFTER INSERT OR UPDATE OF amount_minor, booking_id, currency ON refunds
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_refunds_within_capture();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TRIGGER refunds_within_capture ON refunds;
      DROP FUNCTION pmtp_refunds_within_capture();
      ALTER TABLE reconciliation_items DROP CONSTRAINT reconciliation_items_reason_valid,
        ADD CONSTRAINT reconciliation_items_reason_valid CHECK (reason IN (${priorReasons}));
      ALTER TABLE payment_events DROP CONSTRAINT payment_events_type_valid,
        ADD CONSTRAINT payment_events_type_valid
          CHECK (type IN ('payment.processing', 'payment.succeeded', 'payment.failed'));
      DROP INDEX refunds_due_idx;
      ALTER TABLE refunds
        DROP CONSTRAINT refunds_submitted_has_reference,
        DROP CONSTRAINT refunds_due_when_owed,
        DROP CONSTRAINT refunds_settled_complete,
        DROP CONSTRAINT refunds_failure_code_bounded,
        DROP CONSTRAINT refunds_provider_reference_bounded,
        DROP CONSTRAINT refunds_provider_reference_once,
        DROP CONSTRAINT refunds_attempts_valid,
        DROP COLUMN updated_at,
        DROP COLUMN settled_at,
        DROP COLUMN failure_code,
        DROP COLUMN provider_reference,
        DROP COLUMN next_attempt_at,
        DROP COLUMN attempts;
    `);
    // The backfilled postings stay: the ledger is append-only, and a refused
    // DELETE is the guarantee working, not something a revert gets round.
  }
}
