import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 8 slice 1: storefronts (ADS-001 to ADS-006).
 *
 * **Visibility is not stored.** No column says a storefront is public.
 * Whether it is public is computed on every read from the publish gate's
 * organization conditions, so a suspension or a lapsed verification hides
 * it at once, and so does a direct write to either.
 *
 * **Slugs (ADS-005).** `storefront_slugs` keeps every claim of a slug and
 * its release. A claim holds the slug from `claimed_at` until it is
 * released, and for a fixed cooling-off period after that. While it is
 * held, no other organization can claim the same slug.
 *
 * - The exclusion constraint `storefront_slugs_cooling_off` enforces this,
 *   whoever writes the row.
 * - The release and the reservation are stamped with the database's own
 *   clock by `pmtp_storefront_slugs_guard`. A caller cannot date a claim,
 *   backdate a release or shorten a reservation.
 * - A released claim is never edited or deleted.
 * - The organization that released a slug may take it back inside the
 *   period: the constraint compares holders, and that one is the same.
 *
 * **Branding is moderated before publication (ADS-003).**
 * - `storefront_assets` holds the only branding types there are, `logo` and
 *   `banner`. Each is a JPEG or PNG, immutable once stored.
 * - A revision may name only a scanned asset of its own storefront, of the
 *   matching kind.
 * - A revision is born `submitted`. Only a person other than the submitter
 *   can approve it, which in practice means a moderator.
 * - The public page reads the latest approved revision, and nothing else.
 *
 * **The content standard (ADS-006, `[GATE-LEGAL]`).**
 * - `storefront_content_standards` is versioned like the offer-acceptance
 *   notice. The words are the rules on claims about price, yield,
 *   guaranteed return and legal status; the phrases are screened at
 *   submission.
 * - The migration ships a marked placeholder. Production refuses it at
 *   boot, and counsel's wording goes in as a new version with no code
 *   change.
 * - The version name and the placeholder flag must agree, so a placeholder
 *   cannot be passed off under a reviewed name.
 *
 * Timestamped in the block reserved for phase 8 (1797000000000 upward), so
 * it applies after phase 7's slices whichever merges first.
 */
export class Storefronts1797000000000 implements MigrationInterface {
  name = 'Storefronts1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------ storefront_content_standards */
    await queryRunner.query(`
      CREATE TABLE storefront_content_standards (
        version           text         PRIMARY KEY,
        text              text         NOT NULL,
        screened_phrases  text[]       NOT NULL,
        is_placeholder    boolean      NOT NULL,
        created_at        timestamptz  NOT NULL,
        created_by        uuid         REFERENCES users (id),
        CONSTRAINT storefront_content_standards_version_format
          CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$'),
        CONSTRAINT storefront_content_standards_placeholder_named
          CHECK (is_placeholder = (version LIKE 'placeholder%')),
        CONSTRAINT storefront_content_standards_text_bounded
          CHECK (char_length(text) BETWEEN 20 AND 8000),
        CONSTRAINT storefront_content_standards_phrases_bounded
          CHECK (cardinality(screened_phrases) BETWEEN 1 AND 200)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX storefront_content_standards_created_by_idx ON storefront_content_standards (created_by)`,
    );
    // A version's words never change: new words are a new version (ADS-006).
    await queryRunner.query(`
      CREATE TRIGGER storefront_content_standards_append_only
        BEFORE UPDATE OR DELETE ON storefront_content_standards
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    // The placeholder, clearly marked. The environment schema refuses a
    // placeholder version in production.
    await queryRunner.query(`
      INSERT INTO storefront_content_standards (version, text, screened_phrases, is_placeholder, created_at)
      VALUES (
        'placeholder-2026-12',
        '[PLACEHOLDER WORDING: NOT REVIEWED BY COUNSEL. DO NOT SHOW TO A REAL USER.] '
          || 'A storefront may describe the organization and the services it offers. It may not '
          || 'claim a price, rental yield or return on investment, may not promise or guarantee '
          || 'any return, appreciation or income, and may not state or imply the legal status of '
          || 'a title or a property, unless the claim can be substantiated to the platform on '
          || 'request. It may not imply that the platform endorses, recommends or is affiliated '
          || 'with the organization. Moderators refuse content that does.',
        ARRAY[
          'guaranteed return', 'guaranteed returns', 'guaranteed yield', 'guaranteed income',
          'guaranteed rent', 'guaranteed rental', 'guaranteed profit', 'guaranteed appreciation',
          'risk-free', 'risk free', 'no risk', 'zero risk', 'assured return', 'assured returns',
          'fixed return', 'high yield', 'rental yield', 'roi', 'return on investment',
          'will appreciate', 'double your money', 'cheapest', 'lowest price', 'best price',
          'below market value', 'title guaranteed', 'guaranteed title', 'clean title',
          'litigation-free', 'litigation free', 'free of litigation', 'indisputable title',
          'legally cleared', 'government approved', 'fully legal'
        ],
        true,
        now()
      )
    `);

    /* ---------------------------------------------------------- storefronts */
    // One per organization. It holds nothing that changes: its slug, its
    // assets and its content are rows of their own.
    await queryRunner.query(`
      CREATE TABLE storefronts (
        organization_id  uuid         PRIMARY KEY REFERENCES organizations (id),
        created_by       uuid         NOT NULL REFERENCES users (id),
        created_at       timestamptz  NOT NULL
      )
    `);
    await queryRunner.query(`CREATE INDEX storefronts_created_by_idx ON storefronts (created_by)`);
    await queryRunner.query(`
      CREATE TRIGGER storefronts_immutable BEFORE UPDATE OR DELETE ON storefronts
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ----------------------------------------------------- storefront_slugs */
    // ADS-005. The cooling-off period, in hours so that no time zone or
    // daylight-saving rule can lengthen or shorten it: 90 days.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_storefront_slug_cooling_off() RETURNS interval
      LANGUAGE sql IMMUTABLE AS $$ SELECT interval '2160 hours' $$
    `);
    await queryRunner.query(`
      CREATE TABLE storefront_slugs (
        id               uuid         PRIMARY KEY,
        slug             text         NOT NULL,
        organization_id  uuid         NOT NULL REFERENCES storefronts (organization_id),
        claimed_by       uuid         NOT NULL REFERENCES users (id),
        claimed_at       timestamptz  NOT NULL DEFAULT now(),
        released_by      uuid         REFERENCES users (id),
        released_at      timestamptz,
        reserved_until   timestamptz,
        CONSTRAINT storefront_slugs_format
          CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 60),
        CONSTRAINT storefront_slugs_release_complete CHECK (
          (released_at IS NULL) = (released_by IS NULL)
          AND (released_at IS NULL) = (reserved_until IS NULL)
        ),
        CONSTRAINT storefront_slugs_release_after_claim
          CHECK (released_at IS NULL OR released_at >= claimed_at),
        CONSTRAINT storefront_slugs_cooling_off EXCLUDE USING gist (
          slug WITH =,
          organization_id WITH <>,
          tstzrange(claimed_at, reserved_until, '[)') WITH &&
        )
      )
    `);
    // One holder at a time, and one current slug per storefront.
    await queryRunner.query(
      `CREATE UNIQUE INDEX storefront_slugs_held_uniq ON storefront_slugs (slug) WHERE released_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX storefront_slugs_current_uniq ON storefront_slugs (organization_id) WHERE released_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_slugs_organization_idx ON storefront_slugs (organization_id, claimed_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_slugs_claimed_by_idx ON storefront_slugs (claimed_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_slugs_released_by_idx ON storefront_slugs (released_by) WHERE released_by IS NOT NULL`,
    );
    // The database's clock dates every claim and release, and fixes the
    // reservation from it. A claim changes once, by its release, and never
    // after.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_storefront_slugs_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL
             OR NEW.reserved_until IS NOT NULL THEN
            RAISE EXCEPTION 'A slug is claimed unreleased'
              USING ERRCODE = '23514', CONSTRAINT = 'storefront_slugs_claimed_unreleased';
          END IF;
          NEW.claimed_at := now();
          RETURN NEW;
        END IF;
        IF OLD.released_at IS NOT NULL
           OR NEW.id IS DISTINCT FROM OLD.id
           OR NEW.slug IS DISTINCT FROM OLD.slug
           OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.claimed_by IS DISTINCT FROM OLD.claimed_by
           OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
           OR NEW.released_by IS NULL THEN
          RAISE EXCEPTION 'A slug claim changes only by its release, once'
            USING ERRCODE = '23514', CONSTRAINT = 'storefront_slugs_release_only';
        END IF;
        NEW.released_at := now();
        NEW.reserved_until := now() + pmtp_storefront_slug_cooling_off();
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER storefront_slugs_guard BEFORE INSERT OR UPDATE ON storefront_slugs
        FOR EACH ROW EXECUTE FUNCTION pmtp_storefront_slugs_guard()
    `);
    await queryRunner.query(`
      CREATE TRIGGER storefront_slugs_no_delete BEFORE DELETE ON storefront_slugs
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ---------------------------------------------------- storefront_assets */
    await queryRunner.query(`
      CREATE TABLE storefront_assets (
        id               uuid         PRIMARY KEY,
        organization_id  uuid         NOT NULL REFERENCES storefronts (organization_id),
        kind             text         NOT NULL,
        status           text         NOT NULL,
        content_type     text         NOT NULL,
        byte_size        integer      NOT NULL,
        storage_key      text         NOT NULL,
        uploaded_by      uuid         NOT NULL REFERENCES users (id),
        uploaded_at      timestamptz  NOT NULL,
        scanned_at       timestamptz,
        CONSTRAINT storefront_assets_kind_valid CHECK (kind IN ('logo', 'banner')),
        CONSTRAINT storefront_assets_status_valid CHECK (status IN ('quarantined', 'approved')),
        CONSTRAINT storefront_assets_content_type_valid
          CHECK (content_type IN ('image/jpeg', 'image/png')),
        CONSTRAINT storefront_assets_size_positive CHECK (byte_size > 0),
        CONSTRAINT storefront_assets_approved_scanned
          CHECK (status <> 'approved' OR scanned_at IS NOT NULL),
        CONSTRAINT storefront_assets_storage_key_uniq UNIQUE (storage_key)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX storefront_assets_organization_idx ON storefront_assets (organization_id, uploaded_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_assets_uploaded_by_idx ON storefront_assets (uploaded_by)`,
    );
    // What a moderator approved is what is shown: an asset never changes.
    await queryRunner.query(`
      CREATE TRIGGER storefront_assets_immutable BEFORE UPDATE OR DELETE ON storefront_assets
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ------------------------------------------------- storefront_revisions */
    await queryRunner.query(`
      CREATE TABLE storefront_revisions (
        id                         uuid         PRIMARY KEY,
        organization_id            uuid         NOT NULL REFERENCES storefronts (organization_id),
        version                    integer      NOT NULL,
        status                     text         NOT NULL,
        tagline                    text,
        about                      text,
        accent_colour              text,
        logo_asset_id              uuid         REFERENCES storefront_assets (id),
        banner_asset_id            uuid         REFERENCES storefront_assets (id),
        content_standard_version   text         NOT NULL
                                                REFERENCES storefront_content_standards (version),
        submitted_by               uuid         NOT NULL REFERENCES users (id),
        submitted_at               timestamptz  NOT NULL,
        decided_by                 uuid         REFERENCES users (id),
        decided_at                 timestamptz,
        decision_reason            text,
        CONSTRAINT storefront_revisions_version_uniq UNIQUE (organization_id, version),
        CONSTRAINT storefront_revisions_version_positive CHECK (version > 0),
        CONSTRAINT storefront_revisions_status_valid
          CHECK (status IN ('submitted', 'approved', 'rejected', 'superseded')),
        CONSTRAINT storefront_revisions_tagline_bounded
          CHECK (tagline IS NULL OR char_length(tagline) BETWEEN 1 AND 120),
        CONSTRAINT storefront_revisions_about_bounded
          CHECK (about IS NULL OR char_length(about) BETWEEN 1 AND 2000),
        CONSTRAINT storefront_revisions_accent_colour_format
          CHECK (accent_colour IS NULL OR accent_colour ~ '^#[0-9a-f]{6}$'),
        CONSTRAINT storefront_revisions_decision_complete CHECK (
          (status IN ('approved', 'rejected')) = (
            decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_reason IS NOT NULL
          )
        ),
        CONSTRAINT storefront_revisions_reason_bounded
          CHECK (decision_reason IS NULL OR char_length(decision_reason) BETWEEN 3 AND 1000),
        CONSTRAINT storefront_revisions_decided_by_another
          CHECK (decided_by IS NULL OR decided_by <> submitted_by),
        CONSTRAINT storefront_revisions_decided_after_submission
          CHECK (decided_at IS NULL OR decided_at >= submitted_at)
      )
    `);
    // At most one revision waiting per storefront; the queue reads them oldest first.
    await queryRunner.query(
      `CREATE UNIQUE INDEX storefront_revisions_one_pending ON storefront_revisions (organization_id) WHERE status = 'submitted'`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_queue_idx ON storefront_revisions (submitted_at, id) WHERE status = 'submitted'`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_approved_idx ON storefront_revisions (organization_id, version DESC) WHERE status = 'approved'`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_logo_idx ON storefront_revisions (logo_asset_id) WHERE logo_asset_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_banner_idx ON storefront_revisions (banner_asset_id) WHERE banner_asset_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_standard_idx ON storefront_revisions (content_standard_version)`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_submitted_by_idx ON storefront_revisions (submitted_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX storefront_revisions_decided_by_idx ON storefront_revisions (decided_by) WHERE decided_by IS NOT NULL`,
    );
    // ADS-003: a revision is born waiting for review, names only scanned
    // assets of its own storefront of the right kind, and changes once:
    // decided or superseded. Its content never changes.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_storefront_revisions_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'submitted' THEN
            RAISE EXCEPTION 'A storefront revision is born waiting for review'
              USING ERRCODE = '23514', CONSTRAINT = 'storefront_revisions_born_submitted';
          END IF;
          IF (NEW.logo_asset_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM storefront_assets
                 WHERE id = NEW.logo_asset_id AND organization_id = NEW.organization_id
                   AND kind = 'logo' AND status = 'approved'))
             OR (NEW.banner_asset_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM storefront_assets
                 WHERE id = NEW.banner_asset_id AND organization_id = NEW.organization_id
                   AND kind = 'banner' AND status = 'approved')) THEN
            RAISE EXCEPTION 'A storefront revision names only its own scanned assets, by kind'
              USING ERRCODE = '23514', CONSTRAINT = 'storefront_revisions_assets_approved';
          END IF;
          RETURN NEW;
        END IF;
        IF OLD.status <> 'submitted'
           OR NEW.status NOT IN ('approved', 'rejected', 'superseded')
           OR NEW.id IS DISTINCT FROM OLD.id
           OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.version IS DISTINCT FROM OLD.version
           OR NEW.tagline IS DISTINCT FROM OLD.tagline
           OR NEW.about IS DISTINCT FROM OLD.about
           OR NEW.accent_colour IS DISTINCT FROM OLD.accent_colour
           OR NEW.logo_asset_id IS DISTINCT FROM OLD.logo_asset_id
           OR NEW.banner_asset_id IS DISTINCT FROM OLD.banner_asset_id
           OR NEW.content_standard_version IS DISTINCT FROM OLD.content_standard_version
           OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
           OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
          RAISE EXCEPTION 'A storefront revision is decided or superseded once, and its content never changes'
            USING ERRCODE = '23514', CONSTRAINT = 'storefront_revisions_decided_once';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER storefront_revisions_guard BEFORE INSERT OR UPDATE ON storefront_revisions
        FOR EACH ROW EXECUTE FUNCTION pmtp_storefront_revisions_guard()
    `);
    await queryRunner.query(`
      CREATE TRIGGER storefront_revisions_no_delete BEFORE DELETE ON storefront_revisions
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS storefront_revisions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_storefront_revisions_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS storefront_assets`);
    await queryRunner.query(`DROP TABLE IF EXISTS storefront_slugs`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_storefront_slugs_guard()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_storefront_slug_cooling_off()`);
    await queryRunner.query(`DROP TABLE IF EXISTS storefronts`);
    await queryRunner.query(`DROP TABLE IF EXISTS storefront_content_standards`);
  }
}
