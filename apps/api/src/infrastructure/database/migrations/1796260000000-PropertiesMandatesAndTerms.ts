import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Property identity and ownership, mandates with their immutable versions and
 * what they cover, and organizations' commercial terms with the platform.
 *
 * Satisfies: ORG-016 to ORG-028, and the authority half of INV-D2 and INV-D3.
 *
 * `properties` carries identity and ownership only, because ORG-020's
 * exclusivity has to be a database constraint on a real property foreign key.
 * Phase 3 owns everything else about a property (address, coordinates, time
 * zone, type, tenure, units, capacity, media) and extends this table with
 * ALTER TABLE; nothing here models any of it, nor any publication state.
 */
export class PropertiesMandatesAndTerms1796260000000 implements MigrationInterface {
  name = 'PropertiesMandatesAndTerms1796260000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ properties */

    await queryRunner.query(`
      CREATE TABLE properties (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        created_by       uuid        NOT NULL REFERENCES users (id),
        created_at       timestamptz NOT NULL
      );
    `);
    await queryRunner.query(`
      CREATE INDEX properties_organization_idx ON properties (organization_id, created_at DESC, id DESC);
    `);
    await queryRunner.query(`CREATE INDEX properties_created_by_idx ON properties (created_by)`);

    /* -------------------------------------------------------------- mandates */

    // ORG-016. A mandate belongs to both parties: the owner that granted it
    // and the organization that holds it. Its status is the only mutable
    // part; its terms live in immutable versions.
    await queryRunner.query(`
      CREATE TABLE mandates (
        id                         uuid        PRIMARY KEY,
        granting_organization_id   uuid        NOT NULL REFERENCES organizations (id),
        receiving_organization_id  uuid        NOT NULL REFERENCES organizations (id),
        is_exclusive               boolean     NOT NULL,
        status                     text        NOT NULL DEFAULT 'draft',
        granted_by                 uuid        NOT NULL REFERENCES users (id),
        granted_at                 timestamptz NOT NULL,
        accepted_by                uuid        NULL REFERENCES users (id),
        accepted_at                timestamptz NULL,
        revoked_by                 uuid        NULL REFERENCES users (id),
        revoked_at                 timestamptz NULL,
        revocation_reason          text        NULL,
        expired_at                 timestamptz NULL,
        current_version            integer     NOT NULL DEFAULT 1,
        updated_at                 timestamptz NOT NULL,
        CONSTRAINT mandates_parties_differ
          CHECK (granting_organization_id <> receiving_organization_id),
        CONSTRAINT mandates_status_valid
          CHECK (status IN ('draft', 'active', 'expired', 'revoked')),
        CONSTRAINT mandates_active_was_accepted
          CHECK (status NOT IN ('active', 'expired') OR accepted_at IS NOT NULL),
        CONSTRAINT mandates_revocation_consistent
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)
            AND (status = 'revoked') = (revocation_reason IS NOT NULL)),
        CONSTRAINT mandates_expiry_consistent CHECK ((status = 'expired') = (expired_at IS NOT NULL)),
        CONSTRAINT mandates_revocation_reason_length
          CHECK (revocation_reason IS NULL OR char_length(btrim(revocation_reason)) BETWEEN 3 AND 500),
        -- The key the versions and coverage rows reference, so they always
        -- carry the same two organizations as their mandate.
        CONSTRAINT mandates_parties_uniq
          UNIQUE (id, granting_organization_id, receiving_organization_id)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX mandates_granting_idx ON mandates (granting_organization_id, granted_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX mandates_receiving_idx ON mandates (receiving_organization_id, granted_at DESC, id DESC);
    `);
    for (const column of ['granted_by', 'accepted_by', 'revoked_by']) {
      await queryRunner.query(
        `CREATE INDEX mandates_${column}_idx ON mandates (${column}) WHERE ${column} IS NOT NULL`,
      );
    }
    // The expiry sweep: live mandates.
    await queryRunner.query(`
      CREATE INDEX mandates_live_idx ON mandates (status) WHERE status IN ('draft', 'active');
    `);

    /* ------------------------------------------------------- mandate_versions */

    // ORG-021. Changing terms creates a version; none is ever edited, so what
    // was in force on any past date is reconstructible, and settlement can
    // follow the terms in force when a transaction occurred (ORG-023).
    await queryRunner.query(`
      CREATE TABLE mandate_versions (
        id                            uuid        PRIMARY KEY,
        mandate_id                    uuid        NOT NULL,
        granting_organization_id      uuid        NOT NULL,
        receiving_organization_id     uuid        NOT NULL,
        version                       integer     NOT NULL,
        starts_at                     timestamptz NOT NULL,
        ends_at                       timestamptz NOT NULL,
        commission_basis              text        NOT NULL,
        commission_rate_basis_points  integer     NULL,
        commission_amount_minor       bigint      NULL,
        commission_currency           text        NULL,
        effective_from                timestamptz NOT NULL,
        created_by                    uuid        NOT NULL REFERENCES users (id),
        created_at                    timestamptz NOT NULL,
        CONSTRAINT mandate_versions_mandate_fk
          FOREIGN KEY (mandate_id, granting_organization_id, receiving_organization_id)
          REFERENCES mandates (id, granting_organization_id, receiving_organization_id),
        CONSTRAINT mandate_versions_version_positive CHECK (version >= 1),
        CONSTRAINT mandate_versions_period_valid CHECK (ends_at > starts_at),
        CONSTRAINT mandate_versions_basis_valid
          CHECK (commission_basis IN ('percentage', 'fixed_amount')),
        -- Money is integer minor units with an ISO 4217 code, or basis points.
        CONSTRAINT mandate_versions_commission_complete
          CHECK ((commission_basis = 'percentage') = (commission_rate_basis_points IS NOT NULL)
            AND (commission_basis = 'fixed_amount') = (commission_amount_minor IS NOT NULL)
            AND (commission_amount_minor IS NULL) = (commission_currency IS NULL)),
        CONSTRAINT mandate_versions_rate_range
          CHECK (commission_rate_basis_points IS NULL
            OR commission_rate_basis_points BETWEEN 1 AND 10000),
        CONSTRAINT mandate_versions_amount_positive
          CHECK (commission_amount_minor IS NULL OR commission_amount_minor > 0),
        CONSTRAINT mandate_versions_currency_format
          CHECK (commission_currency IS NULL OR commission_currency ~ '^[A-Z]{3}$'),
        CONSTRAINT mandate_versions_version_uniq UNIQUE (mandate_id, version)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX mandate_versions_mandate_parties_idx
        ON mandate_versions (mandate_id, granting_organization_id, receiving_organization_id);
    `);
    await queryRunner.query(`
      CREATE INDEX mandate_versions_in_force_idx ON mandate_versions (mandate_id, effective_from DESC);
    `);
    await queryRunner.query(
      `CREATE INDEX mandate_versions_created_by_idx ON mandate_versions (created_by)`,
    );

    /* ------------------------------------------------------ mandate_coverages */

    // What a mandate covers: each property and intent, over the current
    // version's period, while it is live (offered or accepted).
    //
    // ORG-020, as a constraint rather than a check that can race: no two live
    // mandates for one property and intent may overlap in time where either
    // is exclusive. The fourth expression is the trick that says "either":
    // an exclusive mandate occupies the whole lane, int8range(NULL, NULL),
    // which overlaps everything; a non-exclusive one occupies a lane of its
    // own, [id, id + 1), which overlaps only itself. So two non-exclusive
    // mandates may coexist and anything beside an exclusive one may not.
    await queryRunner.query(`
      CREATE TABLE mandate_coverages (
        id                         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        mandate_id                 uuid        NOT NULL,
        granting_organization_id   uuid        NOT NULL,
        receiving_organization_id  uuid        NOT NULL,
        property_id                uuid        NOT NULL REFERENCES properties (id),
        intent                     text        NOT NULL,
        is_exclusive               boolean     NOT NULL,
        period                     tstzrange   NOT NULL,
        is_live                    boolean     NOT NULL,
        CONSTRAINT mandate_coverages_mandate_fk
          FOREIGN KEY (mandate_id, granting_organization_id, receiving_organization_id)
          REFERENCES mandates (id, granting_organization_id, receiving_organization_id),
        CONSTRAINT mandate_coverages_intent_valid
          CHECK (intent IN ('sale', 'long_term_rent', 'commercial_lease', 'short_stay')),
        CONSTRAINT mandate_coverages_period_bounded
          CHECK (NOT isempty(period) AND NOT lower_inf(period) AND NOT upper_inf(period)),
        CONSTRAINT mandate_coverages_uniq UNIQUE (mandate_id, property_id, intent),
        CONSTRAINT mandate_coverages_exclusive_excl EXCLUDE USING gist (
          property_id WITH =,
          intent WITH =,
          period WITH &&,
          (CASE WHEN is_exclusive THEN int8range(NULL, NULL) ELSE int8range(id, id + 1) END) WITH &&
        ) WHERE (is_live)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX mandate_coverages_mandate_parties_idx
        ON mandate_coverages (mandate_id, granting_organization_id, receiving_organization_id);
    `);
    // "Who may act on this property for this intent".
    await queryRunner.query(`
      CREATE INDEX mandate_coverages_property_idx ON mandate_coverages (property_id, intent) WHERE is_live;
    `);
    await queryRunner.query(`
      CREATE INDEX mandate_coverages_property_fk_idx ON mandate_coverages (property_id);
    `);

    /* ------------------------------------------------------- commercial_terms */

    // ORG-024 to ORG-027. An organization's terms with the platform, as
    // versions: never edited, each effective from its instant.
    await queryRunner.query(`
      CREATE TABLE commercial_terms (
        id                            uuid        PRIMARY KEY,
        organization_id               uuid        NOT NULL REFERENCES organizations (id),
        version                       integer     NOT NULL,
        commission_rate_basis_points  integer     NOT NULL,
        payout_schedule               text        NOT NULL,
        effective_from                timestamptz NOT NULL,
        set_by                        uuid        NOT NULL REFERENCES users (id),
        created_at                    timestamptz NOT NULL,
        CONSTRAINT commercial_terms_rate_range
          CHECK (commission_rate_basis_points BETWEEN 0 AND 10000),
        CONSTRAINT commercial_terms_schedule_valid CHECK (payout_schedule IN ('weekly', 'monthly')),
        CONSTRAINT commercial_terms_version_uniq UNIQUE (organization_id, version)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX commercial_terms_in_force_idx ON commercial_terms (organization_id, effective_from DESC);
    `);
    await queryRunner.query(
      `CREATE INDEX commercial_terms_set_by_idx ON commercial_terms (set_by)`,
    );

    /* ------------------------------------------------------------- integrity */

    for (const table of ['mandate_versions', 'commercial_terms']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }
    for (const table of ['properties', 'mandates', 'mandate_coverages']) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }

    await queryRunner.query(`
      COMMENT ON TABLE properties IS
        'Identity and ownership only, for mandates to hang on. Phase 3 extends it with ALTER TABLE.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE mandate_versions IS
        'Immutable mandate terms. A change is a new version; the terms in force on any date stay readable. ORG-021, ORG-023.';
    `);
    await queryRunner.query(`
      COMMENT ON CONSTRAINT mandate_coverages_exclusive_excl ON mandate_coverages IS
        'ORG-020: no live mandate overlaps an exclusive one for the same property and intent.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS commercial_terms`);
    await queryRunner.query(`DROP TABLE IF EXISTS mandate_coverages`);
    await queryRunner.query(`DROP TABLE IF EXISTS mandate_versions`);
    await queryRunner.query(`DROP TABLE IF EXISTS mandates`);
    await queryRunner.query(`DROP TABLE IF EXISTS properties`);
  }
}
