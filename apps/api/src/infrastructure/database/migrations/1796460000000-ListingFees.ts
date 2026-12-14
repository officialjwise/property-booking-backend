import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7, listing fees (ADR-0010): the fee schedule, invoices, and the
 * periods a paid invoice grants. FEE-001 to FEE-009, FEE-014, FEE-016.
 *
 * INV-B11, a fee comes from the schedule in force at invoicing and never
 * from the client. The database holds it four ways:
 *   - a schedule entry is never changed or deleted, and never takes effect
 *     before it was recorded (`listing_fees_immutable`,
 *     `listing_fees_not_backdated`);
 *   - an invoice's fee, currency, intent and tax treatment are those of the
 *     entry it cites, by a composite foreign key
 *     (`listing_fee_invoices_fee_from_schedule`);
 *   - the entry it cites is the one in force at the instant it was issued
 *     (`listing_fee_invoices_fee_in_force`);
 *   - a new entry may not take effect at or before an invoice already
 *     issued for its intent and currency, so the fee in force at an issued
 *     invoice's instant can never change afterwards
 *     (`listing_fees_never_reach_issued_invoice`).
 * The last two take one advisory lock per intent and currency, so a fee
 * change and an invoice that race each other are ordered, never interleaved.
 *
 * INV-B12, one paid invoice grants exactly one period, under duplicate and
 * concurrent delivery:
 *   - an invoice is settled once, from `issued` to `paid` or `void`, and its
 *     figures never change (`listing_fee_invoices_settled_once`,
 *     `listing_fee_invoices_figures_fixed`);
 *   - a period is granted once per invoice (`listing_fee_periods_one_per_invoice`),
 *     only from a paid invoice and for exactly its dates
 *     (`listing_fee_periods_from_paid_invoice`), and a listing's periods
 *     never overlap (`listing_fee_periods_no_overlap`);
 *   - a paid invoice has its period by the time it commits
 *     (`listing_fee_invoices_paid_grants_period`, deferred);
 *   - a provider event is applied to fees once (`listing_fee_payment_events_once`).
 *
 * FEE-014: the fee and its tax are separate figures on the invoice, the
 * total their sum, and the tax a stated zero under the treatment `none`. A
 * future tax is a new treatment; no issued invoice is reread.
 *
 * READ THIS BEFORE CHANGING `listing_fee_invoices_one_open` (one unpaid
 * invoice per listing). Added in phase 7 slice 7 as a comment only; the SQL
 * below is unchanged. Two later checks take no lock and are safe only
 * because of it:
 *   - `listing_fee_periods_no_overlap`, a trigger check since
 *     `ListingFeeDisputes1796490000000`;
 *   - `listing_fee_invoices_one_per_period`, a trigger check since
 *     `ListingFeeInvoiceCover1796500000000`.
 * Each reads only what had committed when its statement began. `one_open`
 * is why two period grants, or two invoice inserts, for one listing never
 * both pass:
 *   - a period is granted only by paying the listing's one unpaid invoice;
 *   - a second invoice insert waits on the first one's entry in this index.
 * No test exercises a concurrent overlap, because under `one_open` none
 * can be set up. Relaxing it, say to let an organization pay for two months
 * up front, makes both checks unsafe, and no test fails. Lock them first.
 * docs/architecture/invariants.md, INV-B, records the same coupling.
 */
export class ListingFees1796460000000 implements MigrationInterface {
  name = 'ListingFees1796460000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ schedule */
    await queryRunner.query(`
      CREATE TABLE listing_fees (
        id              uuid         PRIMARY KEY,
        intent          text         NOT NULL,
        currency        text         NOT NULL REFERENCES currencies (code),
        amount_minor    bigint       NOT NULL,
        tax_treatment   text         NOT NULL,
        effective_from  timestamptz  NOT NULL,
        reason          text         NOT NULL,
        created_by      uuid         NOT NULL REFERENCES users (id),
        created_at      timestamptz  NOT NULL,
        CONSTRAINT listing_fees_intent_valid CHECK (
          intent IN ('sale', 'long_term_rent', 'commercial_lease', 'short_stay')
        ),
        CONSTRAINT listing_fees_amount_positive
          CHECK (amount_minor > 0 AND amount_minor <= 9000000000000000),
        CONSTRAINT listing_fees_tax_treatment_valid CHECK (tax_treatment IN ('none')),
        CONSTRAINT listing_fees_reason_bounded CHECK (char_length(reason) BETWEEN 1 AND 500),
        CONSTRAINT listing_fees_not_backdated CHECK (effective_from >= created_at),
        CONSTRAINT listing_fees_one_per_instant UNIQUE (intent, currency, effective_from),
        CONSTRAINT listing_fees_snapshot_key UNIQUE (id, intent, currency, amount_minor, tax_treatment)
      )
    `);
    await queryRunner.query(`CREATE INDEX listing_fees_currency_idx ON listing_fees (currency)`);
    await queryRunner.query(
      `CREATE INDEX listing_fees_created_by_idx ON listing_fees (created_by)`,
    );

    // One lock per intent and currency: what a fee change and an invoice of
    // that intent and currency take before either checks the other.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_lock(p_intent text, p_currency text) RETURNS void
      LANGUAGE sql AS $$
        SELECT pg_advisory_xact_lock(hashtextextended('listing_fee:' || p_intent || ':' || p_currency, 0))
      $$
    `);

    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fees_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'a listing fee is never changed or deleted: schedule a new one'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_immutable';
        END IF;
        PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.currency);
        IF EXISTS (
          SELECT 1 FROM listing_fee_invoices
           WHERE intent = NEW.intent AND currency = NEW.currency
             AND issued_at >= NEW.effective_from
        ) THEN
          RAISE EXCEPTION 'a fee may not take effect at or before an invoice already issued under another'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fees_never_reach_issued_invoice';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fees_guarded BEFORE INSERT OR UPDATE OR DELETE ON listing_fees
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fees_guard()
    `);

    /* ------------------------------------------------------------ invoices */
    await queryRunner.query(`
      CREATE TABLE listing_fee_invoices (
        id                  uuid         PRIMARY KEY,
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        listing_id          uuid         NOT NULL REFERENCES listings (id),
        intent              text         NOT NULL,
        listing_fee_id      uuid         NOT NULL,
        currency            text         NOT NULL REFERENCES currencies (code),
        fee_amount_minor    bigint       NOT NULL,
        tax_treatment       text         NOT NULL,
        tax_amount_minor    bigint       NOT NULL,
        total_amount_minor  bigint       NOT NULL,
        period_start        date         NOT NULL,
        period_end          date         NOT NULL,
        time_zone           text         NOT NULL,
        status              text         NOT NULL,
        provider            text         NOT NULL,
        provider_reference  text         NOT NULL,
        issue_key           text         NOT NULL,
        issued_by           uuid         NOT NULL REFERENCES users (id),
        issued_at           timestamptz  NOT NULL,
        paid_at             timestamptz,
        paid_by_event       text,
        voided_at           timestamptz,
        CONSTRAINT listing_fee_invoices_fee_from_schedule
          FOREIGN KEY (listing_fee_id, intent, currency, fee_amount_minor, tax_treatment)
          REFERENCES listing_fees (id, intent, currency, amount_minor, tax_treatment),
        CONSTRAINT listing_fee_invoices_tax_not_negative CHECK (tax_amount_minor >= 0),
        CONSTRAINT listing_fee_invoices_tax_follows_treatment
          CHECK (tax_treatment <> 'none' OR tax_amount_minor = 0),
        CONSTRAINT listing_fee_invoices_total_is_fee_plus_tax
          CHECK (total_amount_minor = fee_amount_minor + tax_amount_minor),
        CONSTRAINT listing_fee_invoices_period_valid CHECK (period_end > period_start),
        CONSTRAINT listing_fee_invoices_time_zone_shape
          CHECK (time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
        CONSTRAINT listing_fee_invoices_status_valid CHECK (status IN ('issued', 'paid', 'void')),
        CONSTRAINT listing_fee_invoices_paid_complete
          CHECK ((status = 'paid') = (paid_at IS NOT NULL AND paid_by_event IS NOT NULL)
             AND (paid_at IS NULL) = (paid_by_event IS NULL)),
        CONSTRAINT listing_fee_invoices_void_complete CHECK ((status = 'void') = (voided_at IS NOT NULL)),
        CONSTRAINT listing_fee_invoices_reference_bounded
          CHECK (char_length(provider_reference) BETWEEN 1 AND 200),
        CONSTRAINT listing_fee_invoices_issue_key_bounded CHECK (char_length(issue_key) BETWEEN 8 AND 255),
        CONSTRAINT listing_fee_invoices_reference_once UNIQUE (provider, provider_reference),
        CONSTRAINT listing_fee_invoices_issue_once UNIQUE (listing_id, issue_key)
      )
    `);
    // One unpaid invoice per listing, and one live invoice per period of it.
    // `one_open` carries the overlap checks' safety: see the header above.
    await queryRunner.query(`
      CREATE UNIQUE INDEX listing_fee_invoices_one_open
        ON listing_fee_invoices (listing_id) WHERE status = 'issued'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX listing_fee_invoices_one_per_period
        ON listing_fee_invoices (listing_id, period_start) WHERE status <> 'void'
    `);
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_organization_idx ON listing_fee_invoices (organization_id, issued_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_fee_idx ON listing_fee_invoices (listing_fee_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_currency_idx ON listing_fee_invoices (currency)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_issued_by_idx ON listing_fee_invoices (issued_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_fee_invoices_schedule_idx ON listing_fee_invoices (intent, currency, issued_at)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_invoices_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        in_force uuid;
        listing  record;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an invoice is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'issued' THEN
            RAISE EXCEPTION 'an invoice is issued before it is paid or voided'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
          END IF;
          SELECT organization_id, intent INTO listing FROM listings WHERE id = NEW.listing_id;
          IF listing.organization_id IS DISTINCT FROM NEW.organization_id
             OR listing.intent IS DISTINCT FROM NEW.intent THEN
            RAISE EXCEPTION 'an invoice is the listing organization''s, for the listing''s intent'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_listing_matches';
          END IF;
          PERFORM pmtp_listing_fee_lock(NEW.intent, NEW.currency);
          SELECT id INTO in_force FROM listing_fees
           WHERE intent = NEW.intent AND currency = NEW.currency AND effective_from <= NEW.issued_at
           ORDER BY effective_from DESC LIMIT 1;
          IF in_force IS DISTINCT FROM NEW.listing_fee_id THEN
            RAISE EXCEPTION 'an invoice carries the fee in force at the instant it is issued'
              USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_fee_in_force';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.intent <> OLD.intent
           OR NEW.listing_fee_id <> OLD.listing_fee_id OR NEW.currency <> OLD.currency
           OR NEW.fee_amount_minor <> OLD.fee_amount_minor OR NEW.tax_treatment <> OLD.tax_treatment
           OR NEW.tax_amount_minor <> OLD.tax_amount_minor
           OR NEW.total_amount_minor <> OLD.total_amount_minor
           OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
           OR NEW.time_zone <> OLD.time_zone OR NEW.provider <> OLD.provider
           OR NEW.provider_reference <> OLD.provider_reference OR NEW.issue_key <> OLD.issue_key
           OR NEW.issued_by <> OLD.issued_by OR NEW.issued_at <> OLD.issued_at THEN
          RAISE EXCEPTION 'an invoice''s figures are fixed when it is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_figures_fixed';
        END IF;
        IF OLD.status <> 'issued' OR NEW.status NOT IN ('paid', 'void') THEN
          RAISE EXCEPTION 'an invoice is settled once: issued to paid, or issued to void'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_settled_once';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_invoices_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON listing_fee_invoices
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_invoices_guard()
    `);

    /* ------------------------------------------------------------- periods */
    await queryRunner.query(`
      CREATE TABLE listing_fee_periods (
        id          uuid         PRIMARY KEY,
        invoice_id  uuid         NOT NULL REFERENCES listing_fee_invoices (id),
        listing_id  uuid         NOT NULL REFERENCES listings (id),
        period      daterange    NOT NULL,
        granted_at  timestamptz  NOT NULL,
        CONSTRAINT listing_fee_periods_bounded CHECK (
          NOT isempty(period) AND lower_inc(period) AND NOT upper_inc(period)
          AND NOT lower_inf(period) AND NOT upper_inf(period)
        ),
        CONSTRAINT listing_fee_periods_one_per_invoice UNIQUE (invoice_id),
        CONSTRAINT listing_fee_periods_no_overlap
          EXCLUDE USING gist (listing_id WITH =, period WITH &&)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_fee_periods_listing_idx ON listing_fee_periods (listing_id, period)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_periods_guard() RETURNS trigger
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
      CREATE TRIGGER listing_fee_periods_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON listing_fee_periods
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_periods_guard()
    `);

    // Checked at commit, once the period has had its chance to be written.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_invoice_paid_grants() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'paid'
           AND NOT EXISTS (SELECT 1 FROM listing_fee_periods WHERE invoice_id = NEW.id) THEN
          RAISE EXCEPTION 'a paid invoice grants its period in the transaction that pays it'
            USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_invoices_paid_grants_period';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER listing_fee_invoices_paid_grants_period
        AFTER UPDATE ON listing_fee_invoices DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_invoice_paid_grants()
    `);

    /* -------------------------------------------------------- provider events */
    await queryRunner.query(`
      CREATE TABLE listing_fee_payment_events (
        id                 uuid         PRIMARY KEY,
        provider           text         NOT NULL,
        provider_event_id  text         NOT NULL,
        type               text         NOT NULL,
        provider_reference text         NOT NULL,
        amount_minor       bigint       NOT NULL,
        currency           text         NOT NULL,
        occurred_at        timestamptz  NOT NULL,
        received_at        timestamptz  NOT NULL,
        invoice_id         uuid         NOT NULL REFERENCES listing_fee_invoices (id),
        outcome            text         NOT NULL,
        reconciliation_reason text,
        note               text         NOT NULL,
        CONSTRAINT listing_fee_payment_events_once UNIQUE (provider, provider_event_id),
        CONSTRAINT listing_fee_payment_events_type_valid CHECK (
          type IN ('payment.processing', 'payment.succeeded', 'payment.failed')
        ),
        CONSTRAINT listing_fee_payment_events_amount_valid CHECK (amount_minor >= 0),
        CONSTRAINT listing_fee_payment_events_outcome_valid
          CHECK (outcome IN ('paid', 'recorded', 'reconciliation')),
        CONSTRAINT listing_fee_payment_events_reason_valid CHECK (
          (outcome = 'reconciliation') = (reconciliation_reason IS NOT NULL)
          AND (reconciliation_reason IS NULL OR reconciliation_reason IN (
            'amount_mismatch', 'invoice_already_paid', 'invoice_void'
          ))
        ),
        CONSTRAINT listing_fee_payment_events_note_bounded CHECK (char_length(note) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_fee_payment_events_invoice_idx ON listing_fee_payment_events (invoice_id, received_at)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listing_fee_payment_events_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'a provider event, once recorded, is never changed or deleted'
          USING ERRCODE = '23514', CONSTRAINT = 'listing_fee_payment_events_immutable';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listing_fee_payment_events_append_only
        BEFORE UPDATE OR DELETE ON listing_fee_payment_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_listing_fee_payment_events_append_only()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE listing_fee_payment_events;
      DROP TABLE listing_fee_periods;
      DROP TABLE listing_fee_invoices;
      DROP TABLE listing_fees;
      DROP FUNCTION pmtp_listing_fee_payment_events_append_only();
      DROP FUNCTION pmtp_listing_fee_invoice_paid_grants();
      DROP FUNCTION pmtp_listing_fee_periods_guard();
      DROP FUNCTION pmtp_listing_fee_invoices_guard();
      DROP FUNCTION pmtp_listing_fees_guard();
      DROP FUNCTION pmtp_listing_fee_lock(text, text);
    `);
  }
}
