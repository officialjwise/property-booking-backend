import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Listings, their revisions, their reviews, and the record of each
 * publication. Satisfies: PROP-010 to PROP-024, INV-D1, INV-D5.
 *
 * The control this migration exists for: a listing reaches `published` only
 * inside the publish gate's transaction. The gate sets a transaction-local
 * setting naming the listing it evaluated; a trigger refuses any write that
 * makes a listing `published` without it. No endpoint, no repository call
 * and no raw UPDATE elsewhere can set the status (INV-D5).
 */
export class Listings1796290000000 implements MigrationInterface {
  name = 'Listings1796290000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // A listing's unit must be one of its property's units.
    await queryRunner.query(
      `ALTER TABLE units ADD CONSTRAINT units_id_property_key UNIQUE (id, property_id)`,
    );

    /* -------------------------------------------------------------- listings */
    await queryRunner.query(`
      CREATE TABLE listings (
        id                      uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id         uuid         NOT NULL REFERENCES organizations (id),
        property_id             uuid         NOT NULL REFERENCES properties (id),
        unit_id                 uuid,
        intent                  text         NOT NULL,
        status                  text         NOT NULL DEFAULT 'draft',
        title                   text         NOT NULL,
        description             text,
        price_amount_minor      bigint,
        price_currency          text,
        price_basis             text,
        address_display_policy  text         NOT NULL,
        agent_user_id           uuid         REFERENCES users (id),
        content_version         integer      NOT NULL DEFAULT 1,
        approved_version        integer,
        created_by              uuid         NOT NULL REFERENCES users (id),
        created_at              timestamptz  NOT NULL,
        updated_at              timestamptz  NOT NULL,
        submitted_at            timestamptz,
        published_at            timestamptz,
        publication_id          uuid,
        expires_at              timestamptz,
        expiry_warned_at        timestamptz,
        paused_at               timestamptz,
        expired_at              timestamptz,
        withdrawn_at            timestamptz,
        withdrawal_cause        text,
        withdrawal_reason       text,
        completed_at            timestamptz,
        outcome                 text,
        archived_at             timestamptz,
        archived_by             uuid         REFERENCES users (id),
        CONSTRAINT listings_unit_of_property_fk FOREIGN KEY (unit_id, property_id)
          REFERENCES units (id, property_id),
        CONSTRAINT listings_intent_valid CHECK (
          intent IN ('sale', 'long_term_rent', 'commercial_lease', 'short_stay')
        ),
        CONSTRAINT listings_status_valid CHECK (
          status IN ('draft', 'submitted', 'in_review', 'published', 'paused', 'expired',
                     'withdrawn', 'let_or_sold', 'archived')
        ),
        CONSTRAINT listings_title_present CHECK (btrim(title) <> ''),
        -- PROP-012: a figure is never without its currency and basis.
        CONSTRAINT listings_price_whole CHECK (
          (price_amount_minor IS NULL) = (price_currency IS NULL)
          AND (price_currency IS NULL) = (price_basis IS NULL)
        ),
        CONSTRAINT listings_price_positive CHECK (price_amount_minor IS NULL OR price_amount_minor > 0),
        CONSTRAINT listings_price_currency_valid CHECK (
          price_currency IS NULL OR price_currency ~ '^[A-Z]{3}$'
        ),
        CONSTRAINT listings_price_basis_fits_intent CHECK (
          price_basis IS NULL
          OR (intent = 'sale' AND price_basis = 'total_sale_price')
          OR (intent = 'long_term_rent' AND price_basis IN ('per_month', 'per_annum'))
          OR (intent = 'commercial_lease' AND price_basis IN ('per_month', 'per_annum', 'per_sqm_per_annum'))
          OR (intent = 'short_stay' AND price_basis = 'per_night')
        ),
        CONSTRAINT listings_display_policy_valid CHECK (
          address_display_policy IN ('full_address', 'street_only', 'approximate_area')
        ),
        CONSTRAINT listings_published_whole CHECK (
          status <> 'published'
          OR (publication_id IS NOT NULL AND published_at IS NOT NULL AND expires_at IS NOT NULL
              AND price_amount_minor IS NOT NULL AND agent_user_id IS NOT NULL)
        ),
        CONSTRAINT listings_withdrawal_whole CHECK ((withdrawal_cause IS NULL) = (withdrawal_reason IS NULL)),
        CONSTRAINT listings_withdrawal_cause_valid CHECK (
          withdrawal_cause IS NULL
          OR withdrawal_cause IN ('owner', 'gate_failure', 'moderation', 'property_archived')
        ),
        CONSTRAINT listings_outcome_valid CHECK (outcome IS NULL OR outcome IN ('let', 'sold')),
        CONSTRAINT listings_archive_consistent CHECK ((archived_at IS NULL) = (archived_by IS NULL)),
        CONSTRAINT listings_content_version_positive CHECK (content_version >= 1),
        CONSTRAINT listings_approved_version_known CHECK (
          approved_version IS NULL OR approved_version BETWEEN 1 AND content_version
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listings_organization_idx ON listings (organization_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(`CREATE INDEX listings_property_idx ON listings (property_id, intent)`);
    await queryRunner.query(
      `CREATE INDEX listings_unit_idx ON listings (unit_id) WHERE unit_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX listings_agent_idx ON listings (agent_user_id) WHERE agent_user_id IS NOT NULL`,
    );
    await queryRunner.query(`CREATE INDEX listings_created_by_idx ON listings (created_by)`);
    await queryRunner.query(
      `CREATE INDEX listings_archived_by_idx ON listings (archived_by) WHERE archived_by IS NOT NULL`,
    );
    // The expiry sweep and the re-evaluation sweep read published listings only.
    await queryRunner.query(
      `CREATE INDEX listings_published_expiry_idx ON listings (expires_at, id) WHERE status = 'published'`,
    );

    // INV-D5: `published` is reached only inside the publish gate.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_listings_published_by_gate() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'published'
           AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'published')
           AND current_setting('pmtp.publish_gate', true) IS DISTINCT FROM NEW.id::text THEN
          RAISE EXCEPTION 'A listing is published only by the publish gate'
            USING ERRCODE = '23514', CONSTRAINT = 'listings_published_only_by_gate';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER listings_published_only_by_gate BEFORE INSERT OR UPDATE OF status ON listings
        FOR EACH ROW EXECUTE FUNCTION pmtp_listings_published_by_gate()
    `);
    // PROP-009: archived, never deleted.
    await queryRunner.query(`
      CREATE TRIGGER listings_no_delete BEFORE DELETE ON listings
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ---------------------------------------------------- listing_publications */
    // One row per pass of the gate: what it relied on, by whom, when.
    await queryRunner.query(`
      CREATE TABLE listing_publications (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        content_version  integer      NOT NULL,
        authority_basis  text         NOT NULL,
        mandate_id       uuid         REFERENCES mandates (id),
        agent_user_id    uuid         NOT NULL REFERENCES users (id),
        published_by     uuid         NOT NULL REFERENCES users (id),
        published_at     timestamptz  NOT NULL,
        expires_at       timestamptz  NOT NULL,
        CONSTRAINT listing_publications_basis_valid CHECK (authority_basis IN ('ownership', 'mandate')),
        CONSTRAINT listing_publications_basis_consistent CHECK (
          (authority_basis = 'mandate') = (mandate_id IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_publications_listing_idx ON listing_publications (listing_id, published_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_publications_organization_idx ON listing_publications (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_publications_mandate_idx ON listing_publications (mandate_id) WHERE mandate_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_publications_agent_idx ON listing_publications (agent_user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_publications_published_by_idx ON listing_publications (published_by)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER listing_publications_append_only BEFORE UPDATE OR DELETE ON listing_publications
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    await queryRunner.query(`
      ALTER TABLE listings ADD CONSTRAINT listings_publication_fk
        FOREIGN KEY (publication_id) REFERENCES listing_publications (id)
    `);
    await queryRunner.query(
      `CREATE INDEX listings_publication_idx ON listings (publication_id) WHERE publication_id IS NOT NULL`,
    );

    /* ------------------------------------------------------- listing_revisions */
    await queryRunner.query(`
      CREATE TABLE listing_revisions (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        actor_id         uuid         REFERENCES users (id),
        changed_at       timestamptz  NOT NULL,
        changed          text[]       NOT NULL,
        material         boolean      NOT NULL,
        previous         jsonb        NOT NULL,
        content_version  integer      NOT NULL,
        CONSTRAINT listing_revisions_changed_present CHECK (cardinality(changed) > 0),
        CONSTRAINT listing_revisions_changed_valid CHECK (
          changed <@ ARRAY['title', 'description', 'price', 'media', 'address']::text[]
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_revisions_listing_idx ON listing_revisions (listing_id, changed_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_revisions_organization_idx ON listing_revisions (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_revisions_actor_idx ON listing_revisions (actor_id) WHERE actor_id IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE TRIGGER listing_revisions_append_only BEFORE UPDATE OR DELETE ON listing_revisions
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* --------------------------------------------------------- listing_reviews */
    await queryRunner.query(`
      CREATE TABLE listing_reviews (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        content_version  integer      NOT NULL,
        status           text         NOT NULL DEFAULT 'pending',
        reason           text,
        requested_by     uuid         REFERENCES users (id),
        requested_at     timestamptz  NOT NULL,
        claimed_by       uuid         REFERENCES users (id),
        claimed_until    timestamptz,
        decided_by       uuid         REFERENCES users (id),
        decided_at       timestamptz,
        CONSTRAINT listing_reviews_status_valid CHECK (
          status IN ('pending', 'approved', 'rejected', 'superseded')
        ),
        CONSTRAINT listing_reviews_decision_whole CHECK (
          (status IN ('approved', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)
        ),
        CONSTRAINT listing_reviews_rejection_reasoned CHECK (status <> 'rejected' OR reason IS NOT NULL),
        CONSTRAINT listing_reviews_claim_whole CHECK ((claimed_by IS NULL) = (claimed_until IS NULL))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX listing_reviews_one_pending_uniq ON listing_reviews (listing_id)
        WHERE status = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX listing_reviews_queue_idx ON listing_reviews (requested_at, id)
        WHERE status = 'pending'
    `);
    await queryRunner.query(
      `CREATE INDEX listing_reviews_listing_idx ON listing_reviews (listing_id, requested_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_reviews_organization_idx ON listing_reviews (organization_id)`,
    );
    for (const column of ['requested_by', 'claimed_by', 'decided_by']) {
      await queryRunner.query(
        `CREATE INDEX listing_reviews_${column}_idx ON listing_reviews (${column}) WHERE ${column} IS NOT NULL`,
      );
    }

    // The organization is told when a listing leaves publication, nears or
    // reaches its expiry, and how its review was decided.
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
                        'listing_withdrawn', 'listing_expiring', 'listing_expired',
                        'listing_review_decided'))
    `);

    await queryRunner.query(`
      COMMENT ON TABLE listings IS
        'A commercial advertisement for one intent. Published only through the publish gate (listings_published_only_by_gate). Archived, never deleted. PROP-010 to PROP-024.'
    `);
    await queryRunner.query(`
      COMMENT ON TABLE listing_revisions IS
        'Every change to a published listing''s price, description, media set or address, with the previous values. Append-only. PROP-014.'
    `);
    await queryRunner.query(`
      COMMENT ON TABLE listing_publications IS
        'Each pass of the publish gate: the authority relied on, the agent, the actor and the time. Append-only. PROP-020, PROP-021.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Notices are append-only, so any of the new kinds stay; the narrower
    // check is restored for new rows only.
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired', 'content_taken_down', 'moderation_appeal_decided'))
        NOT VALID
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS listing_reviews`);
    await queryRunner.query(`DROP TABLE IF EXISTS listing_revisions`);
    await queryRunner.query(
      `ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_publication_fk`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS listing_publications`);
    await queryRunner.query(`DROP TABLE IF EXISTS listings`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_listings_published_by_gate()`);
    await queryRunner.query(`ALTER TABLE units DROP CONSTRAINT IF EXISTS units_id_property_key`);
  }
}
