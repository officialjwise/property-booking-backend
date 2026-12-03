import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A person's profile photo and an organization's logo: at most one of each,
 * replaced by uploading again.
 *
 * Neither carries a transaction, so removing one deletes its row; a closed
 * account's photo is deleted with the rest of its personal data, and the
 * database refuses a photo for a closed account. A row is `approved` only
 * once its malware scan has passed; anything else is `quarantined` and is
 * served to nobody.
 *
 * Timestamped after the leads, viewings and tracking migrations being built
 * on another branch, so the two sets apply in a stable order whichever merges
 * first.
 */
export class ProfileImages1796360000000 implements MigrationInterface {
  name = 'ProfileImages1796360000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE user_photos (
        user_id       uuid         PRIMARY KEY REFERENCES users (id),
        status        text         NOT NULL,
        content_type  text         NOT NULL,
        byte_size     integer      NOT NULL,
        storage_key   text         NOT NULL,
        uploaded_at   timestamptz  NOT NULL,
        scanned_at    timestamptz,
        CONSTRAINT user_photos_status_valid CHECK (status IN ('quarantined', 'approved')),
        CONSTRAINT user_photos_content_type_valid CHECK (content_type IN ('image/jpeg', 'image/png')),
        CONSTRAINT user_photos_size_positive CHECK (byte_size > 0),
        CONSTRAINT user_photos_approved_scanned CHECK (status <> 'approved' OR scanned_at IS NOT NULL),
        CONSTRAINT user_photos_storage_key_uniq UNIQUE (storage_key)
      )
    `);
    // A closed account keeps no photo: closure deletes it, and nothing may add one after.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_user_photos_account_open() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'closed') THEN
          RAISE EXCEPTION 'A closed account has no profile photo'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'user_photos_account_open';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER user_photos_account_open BEFORE INSERT OR UPDATE ON user_photos
        FOR EACH ROW EXECUTE FUNCTION pmtp_user_photos_account_open()
    `);

    await queryRunner.query(`
      CREATE TABLE organization_logos (
        organization_id  uuid         PRIMARY KEY REFERENCES organizations (id),
        status           text         NOT NULL,
        content_type     text         NOT NULL,
        byte_size        integer      NOT NULL,
        storage_key      text         NOT NULL,
        uploaded_by      uuid         NOT NULL REFERENCES users (id),
        uploaded_at      timestamptz  NOT NULL,
        scanned_at       timestamptz,
        CONSTRAINT organization_logos_status_valid CHECK (status IN ('quarantined', 'approved')),
        CONSTRAINT organization_logos_content_type_valid CHECK (content_type IN ('image/jpeg', 'image/png')),
        CONSTRAINT organization_logos_size_positive CHECK (byte_size > 0),
        CONSTRAINT organization_logos_approved_scanned CHECK (status <> 'approved' OR scanned_at IS NOT NULL),
        CONSTRAINT organization_logos_storage_key_uniq UNIQUE (storage_key)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organization_logos_uploaded_by_idx ON organization_logos (uploaded_by)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS organization_logos`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_photos`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_user_photos_account_open()`);
  }
}
