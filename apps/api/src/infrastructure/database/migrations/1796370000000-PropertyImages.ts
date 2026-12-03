import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Private photo galleries for properties and units, and a cap of 50 on both a
 * gallery and a listing's media.
 *
 * The caps are the database's to keep: each insert locks the property, unit
 * or listing row it counts against, so two uploads at once cannot both take
 * the fiftieth place. A removed gallery photo keeps its row (who removed it
 * and when) and loses its file, and no longer counts.
 */
export class PropertyImages1796370000000 implements MigrationInterface {
  name = 'PropertyImages1796370000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE property_images (
        id               uuid         PRIMARY KEY,
        organization_id  uuid         NOT NULL,
        property_id      uuid         NOT NULL,
        unit_id          uuid,
        status           text         NOT NULL,
        content_type     text         NOT NULL,
        byte_size        integer      NOT NULL,
        caption          text,
        storage_key      text,
        uploaded_by      uuid         NOT NULL REFERENCES users (id),
        uploaded_at      timestamptz  NOT NULL,
        scanned_at       timestamptz,
        removed_at       timestamptz,
        removed_by       uuid         REFERENCES users (id),
        CONSTRAINT property_images_property_fk FOREIGN KEY (property_id, organization_id)
          REFERENCES properties (id, organization_id),
        CONSTRAINT property_images_unit_fk FOREIGN KEY (unit_id, property_id)
          REFERENCES units (id, property_id),
        CONSTRAINT property_images_status_valid CHECK (status IN ('quarantined', 'approved', 'removed')),
        CONSTRAINT property_images_content_type_valid CHECK (content_type IN ('image/jpeg', 'image/png')),
        CONSTRAINT property_images_size_positive CHECK (byte_size > 0),
        CONSTRAINT property_images_caption_length CHECK (caption IS NULL OR length(caption) BETWEEN 1 AND 300),
        CONSTRAINT property_images_approved_scanned CHECK (status <> 'approved' OR scanned_at IS NOT NULL),
        CONSTRAINT property_images_removal_whole CHECK (
          (status = 'removed') = (removed_at IS NOT NULL)
          AND (removed_at IS NULL) = (removed_by IS NULL)
          AND (status = 'removed') = (storage_key IS NULL)
        ),
        CONSTRAINT property_images_storage_key_uniq UNIQUE (storage_key)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX property_images_property_gallery_idx
        ON property_images (property_id, uploaded_at DESC, id DESC) WHERE unit_id IS NULL
    `);
    await queryRunner.query(
      `CREATE INDEX property_images_unit_gallery_idx ON property_images (unit_id, uploaded_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX property_images_property_idx ON property_images (property_id, organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX property_images_unit_fk_idx ON property_images (unit_id, property_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX property_images_organization_idx ON property_images (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX property_images_uploaded_by_idx ON property_images (uploaded_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX property_images_removed_by_idx ON property_images (removed_by) WHERE removed_by IS NOT NULL`,
    );

    // At most 50 live photos per gallery; removed is final.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_property_images_rules() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        live integer;
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF OLD.status = 'removed' AND NEW.status <> 'removed' THEN
            RAISE EXCEPTION 'A removed gallery photo stays removed'
              USING ERRCODE = 'check_violation', CONSTRAINT = 'property_images_removal_final';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.unit_id IS NULL THEN
          PERFORM 1 FROM properties WHERE id = NEW.property_id FOR UPDATE;
        ELSE
          PERFORM 1 FROM units WHERE id = NEW.unit_id FOR UPDATE;
        END IF;
        SELECT count(*) INTO live FROM property_images
         WHERE property_id = NEW.property_id
           AND unit_id IS NOT DISTINCT FROM NEW.unit_id
           AND status <> 'removed';
        IF live >= 50 THEN
          RAISE EXCEPTION 'A gallery holds at most 50 photos'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'property_images_gallery_limit';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER property_images_rules BEFORE INSERT OR UPDATE ON property_images
        FOR EACH ROW EXECUTE FUNCTION pmtp_property_images_rules()
    `);

    // At most 50 media items per listing, not counting rejected or removed ones,
    // nor an upload intent that expired unused.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_media_items_listing_limit() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        live integer;
      BEGIN
        PERFORM 1 FROM listings WHERE id = NEW.listing_id FOR UPDATE;
        SELECT count(*) INTO live FROM media_items
         WHERE listing_id = NEW.listing_id
           AND removed_at IS NULL
           AND status <> 'rejected'
           AND NOT (status = 'awaiting_upload' AND upload_expires_at < now());
        IF live >= 50 THEN
          RAISE EXCEPTION 'A listing holds at most 50 media items'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'media_items_listing_limit';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER media_items_listing_limit BEFORE INSERT ON media_items
        FOR EACH ROW EXECUTE FUNCTION pmtp_media_items_listing_limit()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS media_items_listing_limit ON media_items`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_media_items_listing_limit()`);
    await queryRunner.query(`DROP TABLE IF EXISTS property_images`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_property_images_rules()`);
  }
}
