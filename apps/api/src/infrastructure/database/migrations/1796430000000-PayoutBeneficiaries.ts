import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 5a: where an organization's payouts go (PAY-049).
 *
 * Each change of payout details is a new version. The previous one is
 * superseded and kept, never rewritten: a payout records the version it was
 * sent to. One version per organization is current, by unique index. The
 * account number is kept by the payment provider; this table holds its
 * reference and the last four digits.
 */
export class PayoutBeneficiaries1796430000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE payout_beneficiaries (
        id                  uuid         PRIMARY KEY,
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        version             integer      NOT NULL,
        method              text         NOT NULL,
        account_holder      text         NOT NULL,
        institution_code    text         NOT NULL,
        account_ending      text         NOT NULL,
        provider_reference  text         NOT NULL,
        status              text         NOT NULL,
        created_by          uuid         NOT NULL REFERENCES users (id),
        created_at          timestamptz  NOT NULL,
        superseded_at       timestamptz,
        CONSTRAINT payout_beneficiaries_version_positive CHECK (version >= 1),
        CONSTRAINT payout_beneficiaries_method_valid
          CHECK (method IN ('bank_account', 'mobile_money')),
        CONSTRAINT payout_beneficiaries_status_valid CHECK (status IN ('current', 'superseded')),
        CONSTRAINT payout_beneficiaries_superseded_consistent
          CHECK ((status = 'superseded') = (superseded_at IS NOT NULL)),
        CONSTRAINT payout_beneficiaries_holder_length
          CHECK (char_length(btrim(account_holder)) BETWEEN 2 AND 140),
        CONSTRAINT payout_beneficiaries_institution_shape
          CHECK (institution_code ~ '^[A-Za-z0-9_-]{2,32}$'),
        -- Four digits and no more: a full account number cannot be stored here.
        CONSTRAINT payout_beneficiaries_ending_shape CHECK (account_ending ~ '^[0-9]{4}$'),
        CONSTRAINT payout_beneficiaries_version_uniq UNIQUE (organization_id, version),
        CONSTRAINT payout_beneficiaries_reference_uniq UNIQUE (provider_reference)
      );
      CREATE UNIQUE INDEX payout_beneficiaries_one_current
        ON payout_beneficiaries (organization_id) WHERE status = 'current';
      CREATE INDEX payout_beneficiaries_created_by_idx ON payout_beneficiaries (created_by);
    `);
    // A version is history once written: the only change is current to
    // superseded, once, and nothing is ever deleted.
    await runner.query(`
      CREATE FUNCTION pmtp_payout_beneficiaries_history() RETURNS trigger
        LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'payout beneficiary versions are never deleted'
            USING ERRCODE = '55000';
        END IF;
        IF OLD.status <> 'current' OR NEW.status <> 'superseded'
           OR (to_jsonb(NEW) - 'status' - 'superseded_at')
              IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'superseded_at') THEN
          RAISE EXCEPTION 'a payout beneficiary version only ever becomes superseded'
            USING ERRCODE = '55000';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER payout_beneficiaries_history BEFORE UPDATE OR DELETE ON payout_beneficiaries
        FOR EACH ROW EXECUTE FUNCTION pmtp_payout_beneficiaries_history();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE payout_beneficiaries;
      DROP FUNCTION pmtp_payout_beneficiaries_history();
    `);
  }
}
