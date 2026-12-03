import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Address privacy. Satisfies: PROP-034 to PROP-037.
 *
 * A house or plot number is held apart from the street, so a listing shown
 * "street only" withholds it by leaving out a field, never by editing text.
 * Every release of a listing's precise address to a person is logged, and
 * the log cannot be changed (PROP-037).
 */
export class AddressPrivacy1796310000000 implements MigrationInterface {
  name = 'AddressPrivacy1796310000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE properties ADD COLUMN house_number text`);
    await queryRunner.query(`
      ALTER TABLE properties ADD CONSTRAINT properties_house_number_with_street
        CHECK (house_number IS NULL OR street_line IS NOT NULL)
    `);
    // A row recorded with its identity only has no house number either.
    await queryRunner.query(`
      ALTER TABLE properties ADD CONSTRAINT properties_identity_only_has_no_number
        CHECK (type IS NOT NULL OR house_number IS NULL)
    `);

    await queryRunner.query(`
      CREATE TABLE listing_address_releases (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        released_to      uuid         NOT NULL REFERENCES users (id),
        ground_type      text         NOT NULL,
        ground_id        uuid         NOT NULL,
        released_at      timestamptz  NOT NULL,
        CONSTRAINT listing_address_releases_ground_valid CHECK (
          ground_type IN ('accepted_viewing', 'confirmed_booking')
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX listing_address_releases_listing_idx ON listing_address_releases (listing_id, released_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_address_releases_organization_idx ON listing_address_releases (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX listing_address_releases_released_to_idx ON listing_address_releases (released_to)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER listing_address_releases_append_only BEFORE UPDATE OR DELETE ON listing_address_releases
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE listing_address_releases IS
        'Each release of a listing''s precise address to one person, on an accepted viewing or a confirmed booking. Append-only. PROP-037.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS listing_address_releases`);
    await queryRunner.query(
      `ALTER TABLE properties DROP CONSTRAINT IF EXISTS properties_identity_only_has_no_number`,
    );
    await queryRunner.query(
      `ALTER TABLE properties DROP CONSTRAINT IF EXISTS properties_house_number_with_street`,
    );
    await queryRunner.query(`ALTER TABLE properties DROP COLUMN IF EXISTS house_number`);
  }
}
