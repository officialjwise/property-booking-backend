import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The search index and paid placement. Satisfies: SEA-001 to SEA-029, SEA-013.
 *
 * `search_documents` is a derived projection: one row per public listing,
 * holding only what a public read may show, and located by its display
 * point, never its true one. It is written from outbox events and can be
 * rebuilt from the listings, so it has no foreign keys to them: a listing
 * archived or withdrawn is removed from it by event, and a public read
 * checks takedowns and standing again at query time.
 *
 * Search is PostgreSQL full text and, where the extension exists, PostGIS
 * (ADR-0005). No search cluster: at the modelled catalogue size it would add
 * an index-sync failure mode for no measurable gain. The seam is the
 * `SearchIndex` port in the search module.
 */
export class SearchIndex1796320000000 implements MigrationInterface {
  name = 'SearchIndex1796320000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE search_documents (
        listing_id           uuid          PRIMARY KEY,
        organization_id      uuid          NOT NULL,
        intent               text          NOT NULL,
        title                text          NOT NULL,
        description          text,
        price_amount_minor   bigint        NOT NULL,
        price_currency       text          NOT NULL,
        price_basis          text          NOT NULL,
        property_type        text,
        bedrooms             smallint,
        bathrooms            smallint,
        floor_area_value     numeric(12,2),
        floor_area_unit      text,
        -- The floor area in square metres whatever unit it was given in, for
        -- filtering only; results show the value and unit as entered.
        floor_area_sqm       numeric(14,2),
        max_occupancy        smallint,
        land_parcel_sqm      numeric(14,2),
        land_tenure          text,
        locality             text          NOT NULL,
        administrative_area  text          NOT NULL,
        country              text          NOT NULL,
        display_precision    text          NOT NULL,
        display_latitude     numeric(9,6)  NOT NULL,
        display_longitude    numeric(9,6)  NOT NULL,
        rank_score           integer       NOT NULL,
        published_at         timestamptz   NOT NULL,
        indexed_at           timestamptz   NOT NULL,
        document             tsvector      GENERATED ALWAYS AS (
          setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A')
          || setweight(to_tsvector('english'::regconfig, coalesce(locality, '') || ' ' || coalesce(administrative_area, '')), 'B')
          || setweight(to_tsvector('english'::regconfig, replace(coalesce(property_type, ''), '_', ' ')), 'B')
          || setweight(to_tsvector('english'::regconfig, coalesce(description, '')), 'C')
        ) STORED,
        -- The headline alone: what text relevance is ranked on. Matching uses
        -- the whole document; ranking a third of the catalogue on its
        -- descriptions too costs more than the order it would buy.
        headline             tsvector      GENERATED ALWAYS AS (
          setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A')
          || setweight(to_tsvector('english'::regconfig, coalesce(locality, '') || ' ' || coalesce(administrative_area, '')), 'B')
          || setweight(to_tsvector('english'::regconfig, replace(coalesce(property_type, ''), '_', ' ')), 'B')
        ) STORED,
        CONSTRAINT search_documents_intent_valid CHECK (
          intent IN ('sale', 'long_term_rent', 'commercial_lease', 'short_stay')
        ),
        CONSTRAINT search_documents_precision_valid CHECK (
          display_precision IN ('full_address', 'street_only', 'approximate_area')
        ),
        CONSTRAINT search_documents_price_positive CHECK (price_amount_minor > 0),
        CONSTRAINT search_documents_floor_area_whole CHECK (
          (floor_area_value IS NULL) = (floor_area_unit IS NULL)
          AND (floor_area_value IS NULL) = (floor_area_sqm IS NULL)
        ),
        CONSTRAINT search_documents_land_only CHECK (
          (land_parcel_sqm IS NULL AND land_tenure IS NULL) OR property_type IS NOT DISTINCT FROM 'land'
        ),
        CONSTRAINT search_documents_coordinates_valid CHECK (
          display_latitude BETWEEN -90 AND 90 AND display_longitude BETWEEN -180 AND 180
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX search_documents_text_idx ON search_documents USING gin (document)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_documents_locality_trgm_idx ON search_documents USING gin (locality gin_trgm_ops)`,
    );
    // The default order, so a keyset page is an index range scan.
    await queryRunner.query(`
      CREATE INDEX search_documents_ranked_idx
        ON search_documents (intent, rank_score DESC, published_at DESC, listing_id DESC)
    `);
    await queryRunner.query(
      `CREATE INDEX search_documents_price_idx ON search_documents (intent, price_currency, price_amount_minor, listing_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_documents_newest_idx ON search_documents (intent, published_at DESC, listing_id DESC)`,
    );
    // The viewport, the fallback strategy's bounding box, and the map's
    // clusters, which read only these three columns: an index-only scan,
    // never a walk through the heap of every listing in view.
    await queryRunner.query(
      `CREATE INDEX search_documents_point_idx ON search_documents (intent, display_latitude, display_longitude)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_documents_organization_idx ON search_documents (organization_id)`,
    );
    // A locality or an area is often rare in an intent, and sometimes absent:
    // with these, the ordered page is read inside the match, not found by
    // scanning the whole intent for it.
    await queryRunner.query(`
      CREATE INDEX search_documents_locality_ranked_idx
        ON search_documents (intent, locality, rank_score DESC, published_at DESC, listing_id DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX search_documents_area_ranked_idx
        ON search_documents (intent, lower(administrative_area), rank_score DESC, published_at DESC, listing_id DESC)
    `);

    // The names a fuzzy locality is resolved against: a handful of rows, so
    // resolving a misspelling never scans the catalogue. A name stays after
    // its last listing goes; it then resolves to nothing, which is harmless.
    // Not organization-owned: a locality's name belongs to no one.
    await queryRunner.query(`
      CREATE TABLE search_localities (
        name  text  PRIMARY KEY,
        CONSTRAINT search_localities_name_present CHECK (length(btrim(name)) > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX search_localities_name_trgm_idx ON search_localities USING gin (name gin_trgm_ops)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_search_localities_known() RETURNS trigger
      LANGUAGE plpgsql AS $body$
      BEGIN
        INSERT INTO search_localities (name) VALUES (NEW.locality) ON CONFLICT DO NOTHING;
        RETURN NEW;
      END
      $body$
    `);
    await queryRunner.query(`
      CREATE TRIGGER search_documents_locality_known
        AFTER INSERT OR UPDATE OF locality ON search_documents
        FOR EACH ROW EXECUTE FUNCTION pmtp_search_localities_known()
    `);

    // ADR-0005: the geography column, kept in step with the display point,
    // only where PostGIS exists.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
          EXECUTE 'ALTER TABLE search_documents ADD COLUMN display_location geography(Point, 4326)';
          EXECUTE 'CREATE INDEX search_documents_location_gist ON search_documents USING gist (display_location)';
          EXECUTE $fn$
            CREATE FUNCTION pmtp_search_documents_location() RETURNS trigger
            LANGUAGE plpgsql AS $body$
            BEGIN
              NEW.display_location := ST_SetSRID(
                ST_MakePoint(NEW.display_longitude::double precision, NEW.display_latitude::double precision),
                4326
              )::geography;
              RETURN NEW;
            END
            $body$
          $fn$;
          EXECUTE 'CREATE TRIGGER search_documents_location_in_step BEFORE INSERT OR UPDATE ON search_documents '
               || 'FOR EACH ROW EXECUTE FUNCTION pmtp_search_documents_location()';
        END IF;
      END
      $$
    `);

    await queryRunner.query(`
      CREATE TABLE search_promotions (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        starts_at        timestamptz  NOT NULL,
        ends_at          timestamptz  NOT NULL,
        reason           text         NOT NULL,
        created_by       uuid         NOT NULL REFERENCES users (id),
        created_at       timestamptz  NOT NULL,
        ended_at         timestamptz,
        ended_by         uuid         REFERENCES users (id),
        CONSTRAINT search_promotions_period_valid CHECK (ends_at > starts_at),
        CONSTRAINT search_promotions_end_whole CHECK ((ended_at IS NULL) = (ended_by IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX search_promotions_live_idx ON search_promotions (listing_id, starts_at, ends_at) WHERE ended_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX search_promotions_organization_idx ON search_promotions (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_promotions_created_by_idx ON search_promotions (created_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX search_promotions_ended_by_idx ON search_promotions (ended_by) WHERE ended_by IS NOT NULL`,
    );

    await queryRunner.query(`
      COMMENT ON TABLE search_documents IS
        'Derived: one row per public listing, at the precision its display policy allows. Never a true coordinate the policy withholds. SEA-025 to SEA-028.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN search_documents.display_latitude IS
        'The display point: the grid-cell centre unless the policy is full_address. Every geo filter and map cluster uses this, so no query can narrow a hidden location. SEA-015.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS search_promotions`);
    await queryRunner.query(`DROP TABLE IF EXISTS search_documents`);
    await queryRunner.query(`DROP TABLE IF EXISTS search_localities`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_search_localities_known()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_search_documents_location()`);
  }
}
