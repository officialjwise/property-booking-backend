import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The double-entry ledger, the only financial record (ADR-0004). Satisfies
 * PAY-024 to PAY-031; INV-B6.
 *
 * What makes it a ledger lives here, in PostgreSQL, not in the application:
 *
 *  - **Immutable.** No posting, line, account, conversion or currency is
 *    ever updated or deleted: `pmtp_forbid_mutation()`, the audit table's
 *    guard (PAY-024). A correction is a new posting that reverses one, by
 *    reference, with a reason; a posting is reversed at most once (PAY-026).
 *  - **Balanced.** A deferred constraint trigger checks every posting at
 *    commit: it has exactly the lines it declared, and they sum to zero
 *    (PAY-025). Debits are positive and credits negative, so the whole
 *    ledger also sums to zero in every currency.
 *  - **One currency a posting.** Each line carries its posting's currency
 *    and its account's, by composite foreign key to both, so a line in
 *    another currency than its posting or its account cannot be written
 *    (PAY-029). A conversion is two postings and a row recording the rate.
 *  - **Once.** Every posting names what caused it and carries an
 *    idempotency key, unique, so a repeated event cannot post twice (PAY-028).
 *  - **Known currencies.** The minor-unit exponent of every currency comes
 *    from `currencies`, never an assumption of two (PAY-030), and nothing is
 *    posted in a currency that table does not hold.
 */
export class Ledger1796400000000 implements MigrationInterface {
  name = 'Ledger1796400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE currencies (
        code                 text      PRIMARY KEY,
        minor_unit_exponent  smallint  NOT NULL,
        CONSTRAINT currencies_code_format CHECK (code ~ '^[A-Z]{3}$'),
        CONSTRAINT currencies_exponent_valid CHECK (minor_unit_exponent BETWEEN 0 AND 4)
      )
    `);

    // ISO 4217 currencies in circulation. Precious metals, bond units, fund
    // codes and the testing codes are not money anyone pays a stay in.
    const zero = [
      'BIF',
      'CLP',
      'DJF',
      'GNF',
      'ISK',
      'JPY',
      'KMF',
      'KRW',
      'PYG',
      'RWF',
      'UGX',
      'VND',
      'VUV',
      'XAF',
      'XOF',
      'XPF',
    ];
    const three = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
    const two = [
      'AED',
      'AFN',
      'ALL',
      'AMD',
      'ANG',
      'AOA',
      'ARS',
      'AUD',
      'AWG',
      'AZN',
      'BAM',
      'BBD',
      'BDT',
      'BGN',
      'BMD',
      'BND',
      'BOB',
      'BRL',
      'BSD',
      'BTN',
      'BWP',
      'BYN',
      'BZD',
      'CAD',
      'CDF',
      'CHF',
      'CNY',
      'COP',
      'CRC',
      'CUP',
      'CVE',
      'CZK',
      'DKK',
      'DOP',
      'DZD',
      'EGP',
      'ERN',
      'ETB',
      'EUR',
      'FJD',
      'FKP',
      'GBP',
      'GEL',
      'GHS',
      'GIP',
      'GMD',
      'GTQ',
      'GYD',
      'HKD',
      'HNL',
      'HTG',
      'HUF',
      'IDR',
      'ILS',
      'INR',
      'IRR',
      'JMD',
      'KES',
      'KGS',
      'KHR',
      'KPW',
      'KYD',
      'KZT',
      'LAK',
      'LBP',
      'LKR',
      'LRD',
      'LSL',
      'MAD',
      'MDL',
      'MGA',
      'MKD',
      'MMK',
      'MNT',
      'MOP',
      'MRU',
      'MUR',
      'MVR',
      'MWK',
      'MXN',
      'MYR',
      'MZN',
      'NAD',
      'NGN',
      'NIO',
      'NOK',
      'NPR',
      'NZD',
      'PAB',
      'PEN',
      'PGK',
      'PHP',
      'PKR',
      'PLN',
      'QAR',
      'RON',
      'RSD',
      'RUB',
      'SAR',
      'SBD',
      'SCR',
      'SDG',
      'SEK',
      'SGD',
      'SHP',
      'SLE',
      'SLL',
      'SOS',
      'SRD',
      'SSP',
      'STN',
      'SVC',
      'SYP',
      'SZL',
      'THB',
      'TJS',
      'TMT',
      'TOP',
      'TRY',
      'TTD',
      'TWD',
      'TZS',
      'UAH',
      'USD',
      'UYU',
      'UZS',
      'VED',
      'VES',
      'WST',
      'XCD',
      'YER',
      'ZAR',
      'ZMW',
      'ZWL',
    ];
    const rows = [
      ...zero.map((code) => `('${code}', 0)`),
      ...three.map((code) => `('${code}', 3)`),
      ...two.map((code) => `('${code}', 2)`),
    ];
    await queryRunner.query(
      `INSERT INTO currencies (code, minor_unit_exponent) VALUES ${rows.join(', ')}`,
    );

    await queryRunner.query(`
      CREATE TRIGGER currencies_append_only BEFORE UPDATE OR DELETE ON currencies
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE ledger_accounts (
        id               uuid         PRIMARY KEY,
        type             text         NOT NULL,
        currency         text         NOT NULL REFERENCES currencies (code),
        organization_id  uuid         REFERENCES organizations (id),
        created_at       timestamptz  NOT NULL,
        CONSTRAINT ledger_accounts_type_valid CHECK (type IN (
          'provider_clearing', 'platform_revenue', 'tax_collected', 'supplier_liability',
          'guest_prepayment_liability', 'refunds_payable', 'chargebacks', 'write_offs',
          'payouts_in_transit', 'currency_conversion'
        )),
        -- What the platform owes is owed to someone: a supplier account names
        -- its organization, and no other account does.
        CONSTRAINT ledger_accounts_owner_valid
          CHECK ((type = 'supplier_liability') = (organization_id IS NOT NULL)),
        -- The target of the lines' composite foreign key.
        CONSTRAINT ledger_accounts_id_currency_uniq UNIQUE (id, currency)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX ledger_accounts_platform_uniq ON ledger_accounts (type, currency)
        WHERE organization_id IS NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX ledger_accounts_supplier_uniq
        ON ledger_accounts (type, currency, organization_id) WHERE organization_id IS NOT NULL
    `);

    await queryRunner.query(
      `CREATE INDEX ledger_accounts_currency_idx ON ledger_accounts (currency)`,
    );

    await queryRunner.query(`
      CREATE INDEX ledger_accounts_organization_idx ON ledger_accounts (organization_id)
        WHERE organization_id IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TRIGGER ledger_accounts_append_only BEFORE UPDATE OR DELETE ON ledger_accounts
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE ledger_postings (
        id                   uuid         PRIMARY KEY,
        kind                 text         NOT NULL,
        currency             text         NOT NULL REFERENCES currencies (code),
        idempotency_key      text         NOT NULL,
        source_type          text         NOT NULL,
        source_id            text         NOT NULL,
        booking_id           uuid         REFERENCES bookings (id),
        external_reference   text,
        reverses_posting_id  uuid,
        reason               text         NOT NULL,
        details              jsonb        NOT NULL,
        line_count           smallint     NOT NULL,
        effective_at         timestamptz  NOT NULL,
        recorded_at          timestamptz  NOT NULL,
        recorded_by          uuid         REFERENCES users (id),
        -- A reversal is in the currency of the posting it reverses.
        CONSTRAINT ledger_postings_reverses_fk
          FOREIGN KEY (reverses_posting_id, currency) REFERENCES ledger_postings (id, currency),
        -- PAY-028: each effect of an originating event posts once, across retries.
        CONSTRAINT ledger_postings_idempotency_uniq UNIQUE (idempotency_key),
        CONSTRAINT ledger_postings_source_effect_uniq UNIQUE (source_type, source_id, kind),
        -- PAY-026: a posting is corrected once; a second correction reverses the first.
        CONSTRAINT ledger_postings_reversed_once UNIQUE (reverses_posting_id),
        -- The target of the lines' composite foreign key.
        CONSTRAINT ledger_postings_id_currency_uniq UNIQUE (id, currency),
        CONSTRAINT ledger_postings_kind_format CHECK (kind ~ '^[a-z][a-z_]{2,39}$'),
        CONSTRAINT ledger_postings_reversal_named
          CHECK ((kind = 'reversal') = (reverses_posting_id IS NOT NULL)),
        CONSTRAINT ledger_postings_not_self_reversing CHECK (reverses_posting_id <> id),
        CONSTRAINT ledger_postings_key_bounded CHECK (char_length(idempotency_key) BETWEEN 8 AND 300),
        CONSTRAINT ledger_postings_source_type_format CHECK (source_type ~ '^[a-z][a-z_]{2,39}$'),
        CONSTRAINT ledger_postings_source_id_bounded CHECK (char_length(source_id) BETWEEN 1 AND 200),
        CONSTRAINT ledger_postings_reference_bounded
          CHECK (external_reference IS NULL OR char_length(external_reference) BETWEEN 1 AND 200),
        CONSTRAINT ledger_postings_reason_bounded CHECK (char_length(reason) BETWEEN 1 AND 500),
        CONSTRAINT ledger_postings_details_object CHECK (jsonb_typeof(details) = 'object'),
        CONSTRAINT ledger_postings_line_count_valid CHECK (line_count BETWEEN 2 AND 50)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX ledger_postings_effective_idx ON ledger_postings (currency, effective_at)`,
    );

    await queryRunner.query(
      `CREATE INDEX ledger_postings_recorded_idx ON ledger_postings (recorded_at, id)`,
    );

    await queryRunner.query(
      `CREATE INDEX ledger_postings_booking_idx ON ledger_postings (booking_id) WHERE booking_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE INDEX ledger_postings_external_reference_idx ON ledger_postings (external_reference)
        WHERE external_reference IS NOT NULL
    `);

    await queryRunner.query(
      `CREATE INDEX ledger_postings_recorded_by_idx ON ledger_postings (recorded_by) WHERE recorded_by IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE ledger_lines (
        id            uuid    PRIMARY KEY,
        posting_id    uuid    NOT NULL,
        account_id    uuid    NOT NULL,
        currency      text    NOT NULL,
        -- Minor units. A debit is positive and a credit negative.
        amount_minor  bigint  NOT NULL,
        CONSTRAINT ledger_lines_posting_fk
          FOREIGN KEY (posting_id, currency) REFERENCES ledger_postings (id, currency),
        CONSTRAINT ledger_lines_account_fk
          FOREIGN KEY (account_id, currency) REFERENCES ledger_accounts (id, currency),
        CONSTRAINT ledger_lines_amount_nonzero CHECK (amount_minor <> 0),
        CONSTRAINT ledger_lines_amount_bounded
          CHECK (amount_minor BETWEEN -9000000000000000 AND 9000000000000000)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX ledger_lines_posting_idx ON ledger_lines (posting_id, currency)`,
    );

    await queryRunner.query(
      `CREATE INDEX ledger_lines_account_idx ON ledger_lines (account_id, currency)`,
    );

    // PAY-025: checked at write time, at commit, whoever writes. A posting
    // has exactly the lines it declared, so no line can be added later to a
    // posting already made, and they sum to zero. PAY-026: a reversal moves
    // exactly the original's amounts back, account by account, so a
    // correction is never a partial edit wearing a reversal's name.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ledger_posting_balanced() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        target    uuid;
        declared  smallint;
        reversed  uuid;
        found     integer;
        total     numeric;
      BEGIN
        IF TG_TABLE_NAME = 'ledger_postings' THEN
          target := NEW.id;
        ELSE
          target := NEW.posting_id;
        END IF;
        SELECT p.line_count, p.reverses_posting_id INTO declared, reversed
          FROM ledger_postings p WHERE p.id = target;
        SELECT count(*), coalesce(sum(l.amount_minor), 0) INTO found, total
          FROM ledger_lines l WHERE l.posting_id = target;
        IF found IS DISTINCT FROM declared THEN
          RAISE EXCEPTION 'ledger posting % has % lines, not the % it declared', target, found, declared
            USING ERRCODE = '23514', CONSTRAINT = 'ledger_postings_lines_complete';
        END IF;
        IF total <> 0 THEN
          RAISE EXCEPTION 'ledger posting % does not balance: its lines sum to %', target, total
            USING ERRCODE = '23514', CONSTRAINT = 'ledger_postings_balanced';
        END IF;
        IF reversed IS NOT NULL AND EXISTS (
          SELECT 1
            FROM (SELECT account_id, sum(amount_minor) AS amount
                    FROM ledger_lines WHERE posting_id = target GROUP BY account_id) mine
            FULL JOIN (SELECT account_id, -sum(amount_minor) AS amount
                         FROM ledger_lines WHERE posting_id = reversed GROUP BY account_id) theirs
              USING (account_id)
           WHERE mine.amount IS DISTINCT FROM theirs.amount
        ) THEN
          RAISE EXCEPTION 'ledger posting % does not reverse posting % exactly', target, reversed
            USING ERRCODE = '23514', CONSTRAINT = 'ledger_postings_reversal_exact';
        END IF;
        RETURN NULL;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER ledger_postings_balanced
        AFTER INSERT ON ledger_postings DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_ledger_posting_balanced()
    `);

    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER ledger_lines_balanced
        AFTER INSERT ON ledger_lines DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_ledger_posting_balanced()
    `);

    // PAY-024: nothing posted is ever changed or removed. A correction is a
    // new posting that reverses it.
    for (const table of ['ledger_postings', 'ledger_lines']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
      `);
    }

    // PAY-029: a conversion is two postings, one in each currency, through
    // the conversion account, and this row: the rate, when it was quoted and
    // where from.
    await queryRunner.query(`
      CREATE TABLE ledger_conversions (
        id                 uuid           PRIMARY KEY,
        request_digest     text           NOT NULL,
        from_posting_id    uuid           NOT NULL REFERENCES ledger_postings (id),
        to_posting_id      uuid           NOT NULL REFERENCES ledger_postings (id),
        from_currency      text           NOT NULL REFERENCES currencies (code),
        to_currency        text           NOT NULL REFERENCES currencies (code),
        from_amount_minor  bigint         NOT NULL,
        to_amount_minor    bigint         NOT NULL,
        rate               numeric(24,12) NOT NULL,
        rate_quoted_at     timestamptz    NOT NULL,
        rate_source        text           NOT NULL,
        recorded_at        timestamptz    NOT NULL,
        CONSTRAINT ledger_conversions_from_once UNIQUE (from_posting_id),
        CONSTRAINT ledger_conversions_to_once UNIQUE (to_posting_id),
        CONSTRAINT ledger_conversions_currencies_differ CHECK (from_currency <> to_currency),
        CONSTRAINT ledger_conversions_amounts_positive
          CHECK (from_amount_minor > 0 AND to_amount_minor > 0),
        CONSTRAINT ledger_conversions_rate_positive CHECK (rate > 0),
        CONSTRAINT ledger_conversions_source_bounded CHECK (char_length(rate_source) BETWEEN 1 AND 200)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX ledger_conversions_from_currency_idx ON ledger_conversions (from_currency)`,
    );

    await queryRunner.query(
      `CREATE INDEX ledger_conversions_to_currency_idx ON ledger_conversions (to_currency)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER ledger_conversions_append_only BEFORE UPDATE OR DELETE ON ledger_conversions
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    // Something finance must look at: an imbalance, a refund that keeps
    // failing, money no one can match. One row per condition, however often
    // it is detected; acknowledged once, never deleted.
    await queryRunner.query(`
      CREATE TABLE finance_alerts (
        id               uuid         PRIMARY KEY,
        kind             text         NOT NULL,
        subject_type     text         NOT NULL,
        subject_id       text         NOT NULL,
        dedupe_key       text         NOT NULL,
        summary          text         NOT NULL,
        details          jsonb        NOT NULL,
        raised_at        timestamptz  NOT NULL,
        acknowledged_at  timestamptz,
        acknowledged_by  uuid         REFERENCES users (id),
        CONSTRAINT finance_alerts_once UNIQUE (dedupe_key),
        CONSTRAINT finance_alerts_kind_format CHECK (kind ~ '^[a-z][a-z_]{2,59}$'),
        CONSTRAINT finance_alerts_subject_bounded
          CHECK (char_length(subject_type) BETWEEN 1 AND 60 AND char_length(subject_id) BETWEEN 1 AND 200),
        CONSTRAINT finance_alerts_key_bounded CHECK (char_length(dedupe_key) BETWEEN 1 AND 300),
        CONSTRAINT finance_alerts_summary_bounded CHECK (char_length(summary) BETWEEN 1 AND 500),
        CONSTRAINT finance_alerts_details_object CHECK (jsonb_typeof(details) = 'object'),
        CONSTRAINT finance_alerts_acknowledgement_complete
          CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL))
      )
    `);

    await queryRunner.query(
      `CREATE INDEX finance_alerts_raised_idx ON finance_alerts (raised_at, id)`,
    );

    await queryRunner.query(`
      CREATE INDEX finance_alerts_open_idx ON finance_alerts (raised_at, id)
        WHERE acknowledged_at IS NULL
    `);

    await queryRunner.query(`
      CREATE INDEX finance_alerts_acknowledged_by_idx ON finance_alerts (acknowledged_by)
        WHERE acknowledged_by IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE FUNCTION pmtp_finance_alerts_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a finance alert is acknowledged, never deleted' USING ERRCODE = '0A000';
        END IF;
        IF OLD.acknowledged_at IS NOT NULL THEN
          RAISE EXCEPTION 'an acknowledged alert stays as it was acknowledged' USING ERRCODE = '0A000';
        END IF;
        IF NEW.id <> OLD.id OR NEW.kind <> OLD.kind OR NEW.subject_type <> OLD.subject_type
           OR NEW.subject_id <> OLD.subject_id OR NEW.dedupe_key <> OLD.dedupe_key
           OR NEW.summary <> OLD.summary OR NEW.details <> OLD.details
           OR NEW.raised_at <> OLD.raised_at THEN
          RAISE EXCEPTION 'an alert''s facts never change' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER finance_alerts_guarded BEFORE UPDATE OR DELETE ON finance_alerts
        FOR EACH ROW EXECUTE FUNCTION pmtp_finance_alerts_guard()
    `);

    await queryRunner.query(`
      COMMENT ON TABLE ledger_postings IS
        'The only financial record. Immutable and balanced by the database. ADR-0004, PAY-024 to PAY-029.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS finance_alerts`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_finance_alerts_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ledger_conversions`);
    await queryRunner.query(`DROP TABLE IF EXISTS ledger_lines`);
    await queryRunner.query(`DROP TABLE IF EXISTS ledger_postings`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ledger_posting_balanced()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ledger_accounts`);
    await queryRunner.query(`DROP TABLE IF EXISTS currencies`);
  }
}
