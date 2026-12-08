import type { MigrationInterface, QueryRunner } from 'typeorm';

const priorReasons =
  "'payment_after_hold_ended', 'restriction_failed_at_confirmation', 'amount_mismatch', 'payment_for_ended_booking', 'cancelled_with_uncertain_payment'";

export class PaymentInbox1796410000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      -- Phase 6 already recorded the system cancellation and the time the hold ended.
      UPDATE payment_intents i SET status='expired', updated_at=h.ended_at
      FROM bookings b JOIN stay_holds h ON h.id=b.hold_id
      WHERE i.booking_id=b.id AND i.status IN ('created','processing','requires_action')
        AND b.status='cancelled_by_platform' AND b.cancelled_by='system'
        AND b.payment_state IN ('not_taken','processing') AND h.status IN ('released','expired');
      CREATE TABLE payment_inbox (
        id uuid PRIMARY KEY, provider text NOT NULL, event_id text NOT NULL,
        UNIQUE (provider, event_id)
      );
      CREATE TABLE payment_deliveries (
        id uuid PRIMARY KEY, inbox_id uuid NOT NULL REFERENCES payment_inbox(id),
        raw_body bytea NOT NULL CHECK (octet_length(raw_body) BETWEEN 1 AND 16384),
        signature text NOT NULL, received_at timestamptz NOT NULL
      );
      CREATE INDEX payment_deliveries_inbox_idx ON payment_deliveries(inbox_id);
      CREATE TABLE sandbox_payment_reports (
        event_id text PRIMARY KEY, raw_body bytea NOT NULL
      );
      CREATE INDEX payment_events_order_idx ON payment_events(provider, provider_reference, occurred_at DESC);
      ALTER TABLE reconciliation_items DROP CONSTRAINT reconciliation_items_reason_valid,
        ADD CONSTRAINT reconciliation_items_reason_valid CHECK (reason IN (${priorReasons}, 'unmatched_payment', 'older_capture'));
    `);
    for (const table of ['payment_inbox', 'payment_deliveries', 'sandbox_payment_reports']) {
      await runner.query(`CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()`);
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE reconciliation_items DROP CONSTRAINT reconciliation_items_reason_valid,
        ADD CONSTRAINT reconciliation_items_reason_valid CHECK (reason IN (${priorReasons}));
      DROP INDEX payment_events_order_idx;
      DROP TABLE payment_deliveries, payment_inbox, sandbox_payment_reports;
    `);
  }
}
