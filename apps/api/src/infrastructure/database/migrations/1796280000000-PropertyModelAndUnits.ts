import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The property model and its units. Satisfies: PROP-001 to PROP-009.
 *
 * Phase 2 created `properties` with identity and ownership only, because
 * ORG-020's exclusivity needs a real foreign key to hang a mandate on. This
 * extends that table rather than recreating it (migrations are forward-only),
 * and it found none of the columns phase 2 was not allowed to model.
 *
 * Every new property column is nullable, because rows recorded in phase 2
 * carry their identity alone. `properties_model_complete` makes a row either
 * that (identity only, which can carry no listing) or the whole model: there
 * is no half-described property.
 *
 * Coordinates are canonical `numeric(9,6)`. Where PostGIS exists, a
 * `geography(Point, 4326)` column and its GIST index are kept in step by a
 * trigger, so nothing can write one without the other (ADR-0005).
 */
export class PropertyModelAndUnits1796280000000 implements MigrationInterface {
  name = 'PropertyModelAndUnits1796280000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ properties */
    await queryRunner.query(`
      ALTER TABLE properties
        ADD COLUMN type                       text,
        ADD COLUMN street_line                text,
        ADD COLUMN street_line_2              text,
        ADD COLUMN locality                   text,
        ADD COLUMN administrative_area        text,
        ADD COLUMN postal_code                text,
        ADD COLUMN country                    text,
        ADD COLUMN national_address_code      text,
        ADD COLUMN latitude                   numeric(9,6),
        ADD COLUMN longitude                  numeric(9,6),
        ADD COLUMN time_zone                  text,
        ADD COLUMN land_parcel_size_sqm       numeric(14,2),
        ADD COLUMN land_boundary_description  text,
        ADD COLUMN land_tenure                text,
        ADD COLUMN land_title_reference       text,
        ADD COLUMN updated_at                 timestamptz,
        ADD COLUMN archived_at                timestamptz,
        ADD COLUMN archived_by                uuid REFERENCES users (id)
    `);
    await queryRunner.query(`
      ALTER TABLE properties
        ADD CONSTRAINT properties_type_valid CHECK (
          type IS NULL OR type IN ('residential_building', 'apartment_block', 'single_dwelling',
                                   'land', 'retail', 'office', 'industrial', 'mixed_use')
        ),
        ADD CONSTRAINT properties_model_complete CHECK (
          (type IS NULL AND street_line IS NULL AND street_line_2 IS NULL AND locality IS NULL
             AND administrative_area IS NULL AND postal_code IS NULL AND country IS NULL
             AND national_address_code IS NULL AND latitude IS NULL AND longitude IS NULL
             AND time_zone IS NULL)
          OR (type IS NOT NULL AND locality IS NOT NULL AND administrative_area IS NOT NULL
             AND country IS NOT NULL AND latitude IS NOT NULL AND longitude IS NOT NULL
             AND time_zone IS NOT NULL)
        ),
        ADD CONSTRAINT properties_address_present CHECK (
          locality IS NULL OR (btrim(locality) <> '' AND btrim(administrative_area) <> '')
        ),
        ADD CONSTRAINT properties_country_valid CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        ADD CONSTRAINT properties_coordinates_valid CHECK (
          latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
        ),
        ADD CONSTRAINT properties_time_zone_shape CHECK (
          time_zone IS NULL OR time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'
        ),
        ADD CONSTRAINT properties_land_only CHECK (
          type IS NOT DISTINCT FROM 'land'
          OR (land_parcel_size_sqm IS NULL AND land_boundary_description IS NULL
              AND land_tenure IS NULL AND land_title_reference IS NULL)
        ),
        ADD CONSTRAINT properties_land_tenure_valid CHECK (
          land_tenure IS NULL OR land_tenure IN ('freehold', 'leasehold', 'customary', 'state')
        ),
        ADD CONSTRAINT properties_parcel_size_positive CHECK (
          land_parcel_size_sqm IS NULL OR land_parcel_size_sqm > 0
        ),
        ADD CONSTRAINT properties_archive_consistent CHECK (
          (archived_at IS NULL) = (archived_by IS NULL)
        ),
        ADD CONSTRAINT properties_id_organization_key UNIQUE (id, organization_id)
    `);
    await queryRunner.query(
      `CREATE INDEX properties_archived_by_idx ON properties (archived_by) WHERE archived_by IS NOT NULL`,
    );

    // The type is part of what the property is: a single dwelling does not
    // become a block of flats. Set once, from null, and never changed.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_properties_type_fixed() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.type IS NOT NULL AND NEW.type IS DISTINCT FROM OLD.type THEN
          RAISE EXCEPTION 'A property''s type is fixed once set'
            USING ERRCODE = '23514', CONSTRAINT = 'properties_type_fixed';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER properties_type_fixed BEFORE UPDATE OF type ON properties
        FOR EACH ROW EXECUTE FUNCTION pmtp_properties_type_fixed()
    `);

    // ADR-0005: the geography column exists only where PostGIS does, and a
    // trigger derives it from the canonical columns on every write.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
          EXECUTE 'ALTER TABLE properties ADD COLUMN location geography(Point, 4326)';
          EXECUTE 'CREATE INDEX properties_location_gist ON properties USING gist (location)';
          EXECUTE $fn$
            CREATE FUNCTION pmtp_properties_location() RETURNS trigger
            LANGUAGE plpgsql AS $body$
            BEGIN
              NEW.location := CASE
                WHEN NEW.latitude IS NULL OR NEW.longitude IS NULL THEN NULL
                ELSE ST_SetSRID(
                  ST_MakePoint(NEW.longitude::double precision, NEW.latitude::double precision),
                  4326
                )::geography
              END;
              RETURN NEW;
            END
            $body$
          $fn$;
          EXECUTE 'CREATE TRIGGER properties_location_in_step BEFORE INSERT OR UPDATE ON properties '
               || 'FOR EACH ROW EXECUTE FUNCTION pmtp_properties_location()';
        END IF;
      END
      $$
    `);

    /* ----------------------------------------------------------------- units */
    await queryRunner.query(`
      CREATE TABLE units (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        property_id      uuid         NOT NULL,
        reference        text         NOT NULL,
        type             text         NOT NULL,
        bedrooms         smallint,
        bathrooms        smallint,
        floor_area       numeric(10,2),
        floor_area_unit  text,
        floor_level      smallint,
        max_occupancy    smallint,
        capacity         integer      NOT NULL DEFAULT 1,
        created_by       uuid         NOT NULL REFERENCES users (id),
        created_at       timestamptz  NOT NULL,
        updated_at       timestamptz  NOT NULL,
        archived_at      timestamptz,
        archived_by      uuid         REFERENCES users (id),
        -- A unit belongs to its property's organization, and to no other.
        CONSTRAINT units_property_fk FOREIGN KEY (property_id, organization_id)
          REFERENCES properties (id, organization_id),
        CONSTRAINT units_reference_present CHECK (btrim(reference) <> ''),
        CONSTRAINT units_type_valid CHECK (
          type IN ('apartment', 'house', 'room', 'studio', 'shop', 'office_suite', 'warehouse', 'other')
        ),
        CONSTRAINT units_counts_valid CHECK (
          (bedrooms IS NULL OR bedrooms >= 0) AND (bathrooms IS NULL OR bathrooms >= 0)
        ),
        CONSTRAINT units_floor_area_with_unit CHECK ((floor_area IS NULL) = (floor_area_unit IS NULL)),
        CONSTRAINT units_floor_area_positive CHECK (floor_area IS NULL OR floor_area > 0),
        CONSTRAINT units_floor_area_unit_valid CHECK (
          floor_area_unit IS NULL OR floor_area_unit IN ('sqm', 'sqft')
        ),
        CONSTRAINT units_max_occupancy_positive CHECK (max_occupancy IS NULL OR max_occupancy > 0),
        CONSTRAINT units_capacity_positive CHECK (capacity >= 1),
        CONSTRAINT units_archive_consistent CHECK ((archived_at IS NULL) = (archived_by IS NULL))
      )
    `);
    // The composite foreign key and the property's listing both lead with
    // property_id, which this index covers.
    await queryRunner.query(
      `CREATE INDEX units_property_idx ON units (property_id, created_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX units_organization_idx ON units (organization_id)`);
    await queryRunner.query(`CREATE INDEX units_created_by_idx ON units (created_by)`);
    await queryRunner.query(
      `CREATE INDEX units_archived_by_idx ON units (archived_by) WHERE archived_by IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX units_reference_uniq ON units (property_id, lower(reference))
        WHERE archived_at IS NULL
    `);

    // PROP-006: a single dwelling is a property with exactly one unit, and an
    // archived property takes no new unit. The property row is locked first,
    // so two units arriving at once for one dwelling queue, and the second
    // sees the first.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_units_property_rules() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        property_type     text;
        property_archived timestamptz;
        live_units        integer;
      BEGIN
        IF NEW.archived_at IS NOT NULL THEN
          RETURN NEW;
        END IF;
        SELECT type, archived_at INTO property_type, property_archived
          FROM properties WHERE id = NEW.property_id FOR UPDATE;
        IF TG_OP = 'INSERT' AND property_archived IS NOT NULL THEN
          RAISE EXCEPTION 'An archived property takes no new unit'
            USING ERRCODE = '23514', CONSTRAINT = 'units_property_not_archived';
        END IF;
        IF property_type = 'single_dwelling' THEN
          SELECT count(*) INTO live_units FROM units
            WHERE property_id = NEW.property_id AND archived_at IS NULL AND id <> NEW.id;
          IF live_units > 0 THEN
            RAISE EXCEPTION 'A single dwelling has exactly one unit'
              USING ERRCODE = '23514', CONSTRAINT = 'units_single_dwelling_one_unit';
          END IF;
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER units_property_rules BEFORE INSERT OR UPDATE OF archived_at, property_id ON units
        FOR EACH ROW EXECUTE FUNCTION pmtp_units_property_rules()
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN properties.national_address_code IS
        'The national addressing identifier where the market uses one, such as Ghana''s digital address code. PROP-003.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN properties.latitude IS
        'Canonical WGS 84 latitude, six decimal places. Never in a public response for a listing whose policy forbids it. PROP-004, PROP-035.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN properties.land_title_reference IS
        'The registered title or deed reference. Never displayed publicly, nor to a moderator. PROP-008, INV-D7.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN units.capacity IS
        'How many identical units this row pools. A real column, never inferred: inventory depends on it. PROP-007.'
    `);
    await queryRunner.query(`
      COMMENT ON TABLE units IS
        'What inventory and occupancy attach to. A single dwelling has exactly one. Archived, never deleted. PROP-006, PROP-009.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS units_property_rules ON units`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_units_property_rules()`);
    await queryRunner.query(`DROP TABLE IF EXISTS units`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS properties_location_in_step ON properties`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_properties_location()`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS properties_type_fixed ON properties`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_properties_type_fixed()`);
    await queryRunner.query(`DROP INDEX IF EXISTS properties_location_gist`);
    await queryRunner.query(`DROP INDEX IF EXISTS properties_archived_by_idx`);
    await queryRunner.query(`
      ALTER TABLE properties
        DROP CONSTRAINT IF EXISTS properties_id_organization_key,
        DROP CONSTRAINT IF EXISTS properties_archive_consistent,
        DROP CONSTRAINT IF EXISTS properties_parcel_size_positive,
        DROP CONSTRAINT IF EXISTS properties_land_tenure_valid,
        DROP CONSTRAINT IF EXISTS properties_land_only,
        DROP CONSTRAINT IF EXISTS properties_time_zone_shape,
        DROP CONSTRAINT IF EXISTS properties_coordinates_valid,
        DROP CONSTRAINT IF EXISTS properties_country_valid,
        DROP CONSTRAINT IF EXISTS properties_address_present,
        DROP CONSTRAINT IF EXISTS properties_model_complete,
        DROP CONSTRAINT IF EXISTS properties_type_valid
    `);
    await queryRunner.query(`
      ALTER TABLE properties
        DROP COLUMN IF EXISTS location,
        DROP COLUMN IF EXISTS archived_by,
        DROP COLUMN IF EXISTS archived_at,
        DROP COLUMN IF EXISTS updated_at,
        DROP COLUMN IF EXISTS land_title_reference,
        DROP COLUMN IF EXISTS land_tenure,
        DROP COLUMN IF EXISTS land_boundary_description,
        DROP COLUMN IF EXISTS land_parcel_size_sqm,
        DROP COLUMN IF EXISTS time_zone,
        DROP COLUMN IF EXISTS longitude,
        DROP COLUMN IF EXISTS latitude,
        DROP COLUMN IF EXISTS national_address_code,
        DROP COLUMN IF EXISTS country,
        DROP COLUMN IF EXISTS postal_code,
        DROP COLUMN IF EXISTS administrative_area,
        DROP COLUMN IF EXISTS locality,
        DROP COLUMN IF EXISTS street_line_2,
        DROP COLUMN IF EXISTS street_line,
        DROP COLUMN IF EXISTS type
    `);
  }
}
