import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Every field a partner's scope may name: `PartnerFeedField` in the contracts. */
const FEED_FIELDS = `'intent', 'title', 'description', 'price', 'propertyType', 'unit', 'land',
  'location', 'media', 'publishedAt', 'expiresAt'`;
const INTENTS = `'sale', 'long_term_rent', 'commercial_lease', 'short_stay'`;

/**
 * Phase 8 slice 4: partners and the partner feed (PRT-001 to PRT-014;
 * INV-E1 to INV-E3).
 *
 * - `partners`: the registry (PRT-001). Born with no contract, so with no
 *   access; a contract is a reference and two instants, all or none.
 * - `partner_scopes`: every scope approved, append-only and numbered in
 *   order; the highest is in force. Its fields are a subset of the closed
 *   catalogue, by CHECK, so no scope can name a field the feed has no
 *   allowlisted builder for (PRT-008, PRT-010). No row, or one naming no
 *   field or no intent, is the empty scope: the default (PRT-005).
 * - `partner_credentials`: per environment and integration, the SHA-256 of
 *   the secret only (PRT-002, PRT-003). Its identity and hash never change;
 *   it is revoked once and retired once (a rotation's overlap), and never
 *   deleted. One current credential per partner, environment and
 *   integration.
 * - `partner_access_log`: every request a partner is identified on,
 *   served or refused, append-only (PRT-004). Kept: nothing purges it.
 * - `partner_feed_items` and `partner_feed_changes`: what each partner has
 *   been told, and the ordered changes it reads (PRT-011, PRT-012). Changes
 *   are append-only; a deletion is a row, never an omission.
 * - `partner_alerts`: a partner reading past its agreed daily volume
 *   (PRT-013), once per partner a day.
 */
export class Partners1797300000000 implements MigrationInterface {
  name = 'Partners1797300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------- partners */
    await queryRunner.query(`
      CREATE TABLE partners (
        id uuid PRIMARY KEY,
        legal_name text NOT NULL,
        type text NOT NULL,
        contact_name text NOT NULL,
        contact_email text NOT NULL,
        contract_reference text,
        contract_starts_at timestamptz,
        contract_ends_at timestamptz,
        rate_limit_per_minute integer NOT NULL,
        daily_item_volume integer NOT NULL,
        state text NOT NULL,
        created_by uuid NOT NULL REFERENCES users (id),
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        version integer NOT NULL,
        CONSTRAINT partners_type_valid
          CHECK (type IN ('sister_site', 'distribution', 'affiliate')),
        CONSTRAINT partners_state_valid CHECK (state IN ('active', 'suspended')),
        CONSTRAINT partners_contract_complete CHECK (
          (contract_reference IS NULL AND contract_starts_at IS NULL AND contract_ends_at IS NULL)
          OR (contract_reference IS NOT NULL
              AND length(btrim(contract_reference)) BETWEEN 1 AND 120
              AND contract_starts_at IS NOT NULL
              AND contract_ends_at IS NOT NULL
              AND contract_ends_at > contract_starts_at)
        ),
        CONSTRAINT partners_limits_valid CHECK (
          rate_limit_per_minute BETWEEN 1 AND 6000 AND daily_item_volume BETWEEN 1 AND 10000000
        ),
        CONSTRAINT partners_version_positive CHECK (version >= 1)
      )
    `);
    await queryRunner.query(`CREATE INDEX partners_created_by_idx ON partners (created_by)`);

    /* --------------------------------------------------------------- scopes */
    await queryRunner.query(`
      CREATE TABLE partner_scopes (
        id uuid PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        version integer NOT NULL,
        fields text[] NOT NULL,
        intents text[] NOT NULL,
        reason text NOT NULL,
        approved_by uuid NOT NULL REFERENCES users (id),
        approved_at timestamptz NOT NULL,
        CONSTRAINT partner_scopes_version_once UNIQUE (partner_id, version),
        CONSTRAINT partner_scopes_fields_catalogued CHECK (
          cardinality(fields) <= 11 AND fields <@ ARRAY[${FEED_FIELDS}]::text[]
          AND array_position(fields, NULL) IS NULL
        ),
        CONSTRAINT partner_scopes_intents_valid CHECK (
          cardinality(intents) <= 4 AND intents <@ ARRAY[${INTENTS}]::text[]
          AND array_position(intents, NULL) IS NULL
        ),
        CONSTRAINT partner_scopes_reason_present CHECK (length(btrim(reason)) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX partner_scopes_approved_by_idx ON partner_scopes (approved_by)`,
    );
    // Numbered in order under the partner's lock, and never changed.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_partner_scopes_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        last_version integer;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'an approved scope is a record and never changes: approve a new one'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_scopes_immutable';
        END IF;
        PERFORM 1 FROM partners WHERE id = NEW.partner_id FOR NO KEY UPDATE;
        SELECT max(version) INTO last_version FROM partner_scopes WHERE partner_id = NEW.partner_id;
        IF NEW.version <> coalesce(last_version, 0) + 1 THEN
          RAISE EXCEPTION 'a scope is numbered after the last one approved'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_scopes_in_order';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_scopes_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON partner_scopes
        FOR EACH ROW EXECUTE FUNCTION pmtp_partner_scopes_guard()
    `);

    /* ---------------------------------------------------------- credentials */
    await queryRunner.query(`
      CREATE TABLE partner_credentials (
        id uuid PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        environment text NOT NULL,
        integration text NOT NULL,
        key_id text NOT NULL,
        secret_hash text NOT NULL,
        replaces_credential_id uuid REFERENCES partner_credentials (id),
        created_by uuid NOT NULL REFERENCES users (id),
        created_at timestamptz NOT NULL,
        retires_at timestamptz,
        revoked_at timestamptz,
        revoked_by uuid REFERENCES users (id),
        CONSTRAINT partner_credentials_environment_valid
          CHECK (environment IN ('sandbox', 'production')),
        CONSTRAINT partner_credentials_integration_valid
          CHECK (integration ~ '^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$'),
        CONSTRAINT partner_credentials_key_id_valid CHECK (key_id ~ '^[0-9a-f]{16}$'),
        CONSTRAINT partner_credentials_hash_only CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT partner_credentials_key_once UNIQUE (key_id),
        CONSTRAINT partner_credentials_revocation_complete
          CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
        CONSTRAINT partner_credentials_retires_after_issue
          CHECK (retires_at IS NULL OR retires_at > created_at)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partner_credentials_one_current
        ON partner_credentials (partner_id, environment, integration)
        WHERE revoked_at IS NULL AND retires_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX partner_credentials_partner_idx ON partner_credentials (partner_id);
      CREATE INDEX partner_credentials_replaces_idx ON partner_credentials (replaces_credential_id);
      CREATE INDEX partner_credentials_created_by_idx ON partner_credentials (created_by);
      CREATE INDEX partner_credentials_revoked_by_idx ON partner_credentials (revoked_by);
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_partner_credentials_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a credential is revoked, never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_credentials_immutable';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.revoked_at IS NOT NULL OR NEW.retires_at IS NOT NULL THEN
            RAISE EXCEPTION 'a credential is issued live'
              USING ERRCODE = '23514', CONSTRAINT = 'partner_credentials_issued_live';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.partner_id <> OLD.partner_id
           OR NEW.environment <> OLD.environment OR NEW.integration <> OLD.integration
           OR NEW.key_id <> OLD.key_id OR NEW.secret_hash <> OLD.secret_hash
           OR NEW.replaces_credential_id IS DISTINCT FROM OLD.replaces_credential_id
           OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'a credential''s identity and hash never change: issue another'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_credentials_immutable';
        END IF;
        IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
                                           OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by) THEN
          RAISE EXCEPTION 'a credential is revoked once'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_credentials_revoked_once';
        END IF;
        IF OLD.retires_at IS NOT NULL AND NEW.retires_at IS DISTINCT FROM OLD.retires_at THEN
          RAISE EXCEPTION 'a credential is retired once, when its successor is issued'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_credentials_retired_once';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_credentials_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON partner_credentials
        FOR EACH ROW EXECUTE FUNCTION pmtp_partner_credentials_guard()
    `);

    /* ----------------------------------------------------------- access log */
    await queryRunner.query(`
      CREATE TABLE partner_access_log (
        id uuid PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        credential_id uuid REFERENCES partner_credentials (id),
        method text NOT NULL,
        route text NOT NULL,
        status_code integer NOT NULL,
        refusal text,
        items_served integer NOT NULL,
        correlation_id text NOT NULL,
        at timestamptz NOT NULL,
        CONSTRAINT partner_access_log_status_valid CHECK (status_code BETWEEN 100 AND 599),
        CONSTRAINT partner_access_log_refusal_valid CHECK (
          (status_code < 400) = (refusal IS NULL)
          AND (refusal IS NULL OR refusal ~ '^[A-Z][A-Z_]{1,63}$')
        ),
        CONSTRAINT partner_access_log_items_valid
          CHECK (items_served >= 0 AND (status_code < 400 OR items_served = 0)),
        CONSTRAINT partner_access_log_route_bounded CHECK (char_length(route) BETWEEN 1 AND 200),
        CONSTRAINT partner_access_log_method_valid CHECK (method ~ '^[A-Z]{3,7}$')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX partner_access_log_partner_at_idx ON partner_access_log (partner_id, at);
      CREATE INDEX partner_access_log_credential_idx ON partner_access_log (credential_id);
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_partner_records_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME
          USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_append_only';
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_access_log_append_only
        BEFORE UPDATE OR DELETE ON partner_access_log
        FOR EACH ROW EXECUTE FUNCTION pmtp_partner_records_append_only()
    `);

    /* ----------------------------------------------------------------- feed */
    await queryRunner.query(`
      CREATE TABLE partner_feed_items (
        partner_id uuid NOT NULL REFERENCES partners (id),
        listing_id uuid NOT NULL REFERENCES listings (id),
        item_hash text,
        present boolean NOT NULL,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (partner_id, listing_id),
        CONSTRAINT partner_feed_items_hash_when_present
          CHECK (present = (item_hash IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX partner_feed_items_listing_idx ON partner_feed_items (listing_id)`,
    );
    await queryRunner.query(`
      CREATE TABLE partner_feed_changes (
        sequence bigserial PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        listing_id uuid NOT NULL REFERENCES listings (id),
        change text NOT NULL,
        recorded_at timestamptz NOT NULL,
        CONSTRAINT partner_feed_changes_change_valid CHECK (change IN ('upsert', 'delete'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX partner_feed_changes_partner_idx ON partner_feed_changes (partner_id, sequence);
      CREATE INDEX partner_feed_changes_listing_idx ON partner_feed_changes (listing_id);
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_feed_changes_append_only
        BEFORE UPDATE OR DELETE ON partner_feed_changes
        FOR EACH ROW EXECUTE FUNCTION pmtp_partner_records_append_only()
    `);

    /* --------------------------------------------------------------- alerts */
    await queryRunner.query(`
      CREATE TABLE partner_alerts (
        id uuid PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        kind text NOT NULL,
        day date NOT NULL,
        summary text NOT NULL,
        raised_at timestamptz NOT NULL,
        CONSTRAINT partner_alerts_kind_valid CHECK (kind IN ('volume_exceeded')),
        CONSTRAINT partner_alerts_once UNIQUE (partner_id, kind, day)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. The access log and the feed's changes are records:
    // down refuses while any partner exists, rather than lose them.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM partners) THEN
          RAISE EXCEPTION 'Cannot revert Partners1797300000000 while partners exist. Records are never dropped to revert a migration; revert on a database without them.'
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(`
      DROP TABLE partner_alerts;
      DROP TABLE partner_feed_changes;
      DROP TABLE partner_feed_items;
      DROP TABLE partner_access_log;
      DROP FUNCTION pmtp_partner_records_append_only();
      DROP TABLE partner_credentials;
      DROP FUNCTION pmtp_partner_credentials_guard();
      DROP TABLE partner_scopes;
      DROP FUNCTION pmtp_partner_scopes_guard();
      DROP TABLE partners;
    `);
  }
}
