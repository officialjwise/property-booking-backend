import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A listing's media and the variants derived from it. Satisfies: PROP-025 to
 * PROP-033.
 *
 * A photo's row exists before its file does (the upload intent, PROP-025),
 * records that the uploader confirmed the right to publish it (PROP-030), and
 * stays unpublished until its content is validated and its scan passes
 * (PROP-026). Only variants are served; the stored original is never
 * reachable from any public route (PROP-028).
 */
export class Media1796300000000 implements MigrationInterface {
  name = 'Media1796300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // A listing's media belong to the listing's organization, and no other.
    await queryRunner.query(
      `ALTER TABLE listings ADD CONSTRAINT listings_id_organization_key UNIQUE (id, organization_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE media_items (
        id                    uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id       uuid         NOT NULL REFERENCES organizations (id),
        listing_id            uuid         NOT NULL,
        kind                  text         NOT NULL,
        status                text         NOT NULL,
        content_type          text,
        byte_size             integer,
        storage_key           text,
        link_url              text,
        link_provider         text,
        caption               text,
        position              integer      NOT NULL DEFAULT 0,
        rejection_reason      text,
        upload_token_digest   text,
        upload_expires_at     timestamptz,
        rights_confirmed_by   uuid         NOT NULL REFERENCES users (id),
        rights_confirmed_at   timestamptz  NOT NULL,
        created_by            uuid         NOT NULL REFERENCES users (id),
        created_at            timestamptz  NOT NULL,
        updated_at            timestamptz  NOT NULL,
        uploaded_at           timestamptz,
        scanned_at            timestamptz,
        approved_at           timestamptz,
        removed_at            timestamptz,
        removed_by            uuid         REFERENCES users (id),
        removal_reason        text,
        CONSTRAINT media_items_listing_fk FOREIGN KEY (listing_id, organization_id)
          REFERENCES listings (id, organization_id),
        CONSTRAINT media_items_kind_valid CHECK (kind IN ('image', 'video_link', 'tour_link')),
        CONSTRAINT media_items_status_valid CHECK (
          status IN ('awaiting_upload', 'scanning', 'pending_review', 'approved', 'rejected')
        ),
        -- A link is a URL at a known provider; a photo is neither.
        CONSTRAINT media_items_link_shape CHECK (
          (kind = 'image') = (link_url IS NULL) AND (link_url IS NULL) = (link_provider IS NULL)
        ),
        CONSTRAINT media_items_link_https CHECK (link_url IS NULL OR link_url LIKE 'https://%'),
        CONSTRAINT media_items_image_declared CHECK (
          kind <> 'image' OR (content_type IS NOT NULL AND byte_size IS NOT NULL)
        ),
        CONSTRAINT media_items_content_type_valid CHECK (
          content_type IS NULL OR content_type IN ('image/jpeg', 'image/png')
        ),
        CONSTRAINT media_items_byte_size_positive CHECK (byte_size IS NULL OR byte_size > 0),
        -- PROP-026: a photo is approved only once its file is stored and scanned.
        CONSTRAINT media_items_approved_scanned CHECK (
          status <> 'approved' OR kind <> 'image'
          OR (storage_key IS NOT NULL AND scanned_at IS NOT NULL)
        ),
        CONSTRAINT media_items_rejection_reasoned CHECK (
          (status = 'rejected') = (rejection_reason IS NOT NULL)
        ),
        CONSTRAINT media_items_rejection_valid CHECK (
          rejection_reason IS NULL OR rejection_reason IN
            ('corrupted', 'unsupported_content', 'content_type_mismatch', 'infected', 'upload_expired')
        ),
        CONSTRAINT media_items_token_whole CHECK (
          (upload_token_digest IS NULL) = (upload_expires_at IS NULL)
        ),
        CONSTRAINT media_items_removal_reasoned CHECK ((removed_at IS NULL) = (removal_reason IS NULL)),
        CONSTRAINT media_items_caption_length CHECK (caption IS NULL OR length(caption) <= 300)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX media_items_upload_token_uniq ON media_items (upload_token_digest)
        WHERE upload_token_digest IS NOT NULL
    `);
    // The composite foreign key and every listing read lead with listing_id.
    await queryRunner.query(
      `CREATE INDEX media_items_listing_idx ON media_items (listing_id, position, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX media_items_organization_idx ON media_items (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX media_items_rights_confirmed_by_idx ON media_items (rights_confirmed_by)`,
    );
    await queryRunner.query(`CREATE INDEX media_items_created_by_idx ON media_items (created_by)`);
    await queryRunner.query(
      `CREATE INDEX media_items_removed_by_idx ON media_items (removed_by) WHERE removed_by IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE TRIGGER media_items_no_delete BEFORE DELETE ON media_items
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE media_variants (
        id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        media_id         uuid         NOT NULL REFERENCES media_items (id),
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        name             text         NOT NULL,
        content_type     text         NOT NULL,
        byte_size        integer      NOT NULL,
        storage_key      text         NOT NULL,
        created_at       timestamptz  NOT NULL,
        CONSTRAINT media_variants_name_valid CHECK (name IN ('display')),
        CONSTRAINT media_variants_content_type_valid CHECK (content_type IN ('image/jpeg', 'image/png')),
        CONSTRAINT media_variants_byte_size_positive CHECK (byte_size > 0),
        CONSTRAINT media_variants_media_name_key UNIQUE (media_id, name)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX media_variants_organization_idx ON media_variants (organization_id)`,
    );

    await queryRunner.query(`
      COMMENT ON COLUMN media_items.storage_key IS
        'Where the original, metadata stripped, is kept privately. Never served by any route. PROP-027, PROP-028.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN media_items.upload_token_digest IS
        'SHA-256 of the single-use upload token. The token itself is never stored. PROP-025.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS media_variants`);
    await queryRunner.query(`DROP TABLE IF EXISTS media_items`);
    await queryRunner.query(
      `ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_id_organization_key`,
    );
  }
}
