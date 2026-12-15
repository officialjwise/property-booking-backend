import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `AnalyticsEventName` with its version: the closed taxonomy (ANL-001, ANL-005). */
const TAXONOMY = `'listing_published:1', 'listing_unpublished:1', 'enquiry_received:1',
  'viewing_confirmed:1', 'booking_requested:1', 'booking_accepted:1', 'booking_declined:1',
  'booking_expired:1'`;

/**
 * Phase 8 slice 5: referrals (PRT-015 to PRT-022, INV-E6) and analytics
 * (ANL-001 to ANL-010).
 *
 * - `partner_referral_terms`: what each partner's agreement counts as a
 *   conversion, numbered in order and never changed (PRT-019).
 * - `referral_arrivals`: every arrival by a correctly signed link, counted
 *   or excluded with its rule (PRT-017, PRT-022). Append-only, but for the
 *   one change a claim makes: binding the arrival to the person, once.
 * - `referral_attributions`: a conversion credited to a partner. One
 *   conversion is credited once at most, whatever races (INV-E6), and only
 *   from a counted arrival of that partner's, claimed by then, within its
 *   window, under the terms in force, which it records (PRT-018, PRT-019).
 * - `analytics_subjects`: a random pseudonym for each person analytics has
 *   seen (ANL-003). Events carry the pseudonym; this table alone links it
 *   to an account, so removing a row leaves that person's events
 *   anonymous (ANL-023).
 * - `analytics_events`: the derived events, append-only. Their name and
 *   version must be in the taxonomy, and their identity is derived from
 *   what they record, so a repeated delivery records nothing new (ANL-006).
 */
export class ReferralsAndAnalytics1797400000000 implements MigrationInterface {
  name = 'ReferralsAndAnalytics1797400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* --------------------------------------------------------------- terms */
    await queryRunner.query(`
      CREATE TABLE partner_referral_terms (
        partner_id uuid NOT NULL REFERENCES partners (id),
        version integer NOT NULL,
        conversion_kind text NOT NULL,
        approved_by uuid NOT NULL REFERENCES users (id),
        approved_at timestamptz NOT NULL,
        PRIMARY KEY (partner_id, version),
        CONSTRAINT partner_referral_terms_kind_valid
          CHECK (conversion_kind IN ('enquiry', 'viewing', 'booking'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX partner_referral_terms_approved_by_idx ON partner_referral_terms (approved_by)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION pmtp_partner_referral_terms_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        last_version integer;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'referral terms are a record and never change: approve a new version'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_referral_terms_immutable';
        END IF;
        PERFORM 1 FROM partners WHERE id = NEW.partner_id FOR NO KEY UPDATE;
        SELECT max(version) INTO last_version
          FROM partner_referral_terms WHERE partner_id = NEW.partner_id;
        IF NEW.version <> coalesce(last_version, 0) + 1 THEN
          RAISE EXCEPTION 'referral terms are numbered after the last version approved'
            USING ERRCODE = '23514', CONSTRAINT = 'partner_referral_terms_in_order';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_referral_terms_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON partner_referral_terms
        FOR EACH ROW EXECUTE FUNCTION pmtp_partner_referral_terms_guard()
    `);

    /* ------------------------------------------------------------ arrivals */
    await queryRunner.query(`
      CREATE TABLE referral_arrivals (
        id uuid PRIMARY KEY,
        partner_id uuid NOT NULL REFERENCES partners (id),
        target_kind text NOT NULL,
        target text NOT NULL,
        campaign text,
        arrived_at timestamptz NOT NULL,
        window_days smallint NOT NULL,
        expires_at timestamptz NOT NULL,
        exclusion text,
        token_hash text,
        user_id uuid REFERENCES users (id),
        claimed_at timestamptz,
        CONSTRAINT referral_arrivals_target_valid CHECK (
          target_kind IN ('listing', 'search', 'storefront')
          AND length(target) BETWEEN 1 AND 500
        ),
        CONSTRAINT referral_arrivals_campaign_valid
          CHECK (campaign IS NULL OR campaign ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
        CONSTRAINT referral_arrivals_window_valid CHECK (
          window_days BETWEEN 1 AND 90
          AND expires_at = arrived_at + make_interval(days => window_days)
        ),
        CONSTRAINT referral_arrivals_exclusion_valid
          CHECK (exclusion IS NULL OR exclusion IN ('bot', 'internal', 'self_referral')),
        -- An excluded arrival can be credited nothing, so it has no token to claim.
        CONSTRAINT referral_arrivals_token_valid CHECK (
          token_hash IS NULL OR (exclusion IS NULL AND token_hash ~ '^[0-9a-f]{64}$')
        ),
        CONSTRAINT referral_arrivals_claim_complete
          CHECK ((user_id IS NULL) = (claimed_at IS NULL) AND (claimed_at IS NULL OR claimed_at >= arrived_at)),
        CONSTRAINT referral_arrivals_token_once UNIQUE (token_hash)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX referral_arrivals_partner_idx ON referral_arrivals (partner_id, arrived_at)`,
    );
    // Last touch: a person's counted arrivals, newest first.
    await queryRunner.query(`
      CREATE INDEX referral_arrivals_user_idx ON referral_arrivals (user_id, arrived_at DESC)
    `);
    // Nothing changes but the one claim: user and claimed_at, from unset, once.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_referral_arrivals_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an arrival is a record and is never deleted'
            USING ERRCODE = '23514', CONSTRAINT = 'referral_arrivals_append_only';
        END IF;
        IF OLD.user_id IS NOT NULL
           OR NEW.user_id IS NULL
           OR (NEW.id, NEW.partner_id, NEW.target_kind, NEW.target, NEW.campaign, NEW.arrived_at,
               NEW.window_days, NEW.expires_at, NEW.exclusion, NEW.token_hash)
              IS DISTINCT FROM
              (OLD.id, OLD.partner_id, OLD.target_kind, OLD.target, OLD.campaign, OLD.arrived_at,
               OLD.window_days, OLD.expires_at, OLD.exclusion, OLD.token_hash) THEN
          RAISE EXCEPTION 'an arrival changes only once, when it is claimed'
            USING ERRCODE = '23514', CONSTRAINT = 'referral_arrivals_claimed_once';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER referral_arrivals_guarded
        BEFORE UPDATE OR DELETE ON referral_arrivals
        FOR EACH ROW EXECUTE FUNCTION pmtp_referral_arrivals_guard()
    `);

    /* -------------------------------------------------------- attributions */
    await queryRunner.query(`
      CREATE TABLE referral_attributions (
        id uuid PRIMARY KEY,
        conversion_kind text NOT NULL,
        conversion_id uuid NOT NULL,
        converted_at timestamptz NOT NULL,
        arrival_id uuid NOT NULL REFERENCES referral_arrivals (id),
        partner_id uuid NOT NULL,
        terms_version integer NOT NULL,
        attributed_at timestamptz NOT NULL,
        CONSTRAINT referral_attributions_kind_valid
          CHECK (conversion_kind IN ('enquiry', 'viewing', 'booking')),
        -- INV-E6: one conversion, one partner at most, whatever races.
        CONSTRAINT referral_attributions_once UNIQUE (conversion_kind, conversion_id),
        CONSTRAINT referral_attributions_terms_fk FOREIGN KEY (partner_id, terms_version)
          REFERENCES partner_referral_terms (partner_id, version)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX referral_attributions_arrival_idx ON referral_attributions (arrival_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX referral_attributions_partner_idx
        ON referral_attributions (partner_id, terms_version, converted_at)
    `);
    // Only from a counted, claimed arrival of that partner's, within its
    // window, under terms that count this kind. Never changed.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_referral_attributions_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        arrival referral_arrivals%ROWTYPE;
        counted_kind text;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          RAISE EXCEPTION 'an attribution is a record and never changes'
            USING ERRCODE = '23514', CONSTRAINT = 'referral_attributions_append_only';
        END IF;
        SELECT * INTO arrival FROM referral_arrivals WHERE id = NEW.arrival_id;
        IF arrival.partner_id IS DISTINCT FROM NEW.partner_id
           OR arrival.exclusion IS NOT NULL
           OR arrival.claimed_at IS NULL
           OR arrival.claimed_at > NEW.converted_at
           OR NEW.converted_at <= arrival.arrived_at
           OR NEW.converted_at > arrival.expires_at THEN
          RAISE EXCEPTION 'a conversion is credited only from a counted arrival of the partner, claimed by then and within its window'
            USING ERRCODE = '23514', CONSTRAINT = 'referral_attributions_from_arrival';
        END IF;
        SELECT conversion_kind INTO counted_kind FROM partner_referral_terms
         WHERE partner_id = NEW.partner_id AND version = NEW.terms_version;
        IF counted_kind IS DISTINCT FROM NEW.conversion_kind THEN
          RAISE EXCEPTION 'the partner''s terms do not count this kind of conversion'
            USING ERRCODE = '23514', CONSTRAINT = 'referral_attributions_terms_count';
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER referral_attributions_guarded
        BEFORE INSERT OR UPDATE OR DELETE ON referral_attributions
        FOR EACH ROW EXECUTE FUNCTION pmtp_referral_attributions_guard()
    `);

    /* ------------------------------------------------------------ analytics */
    await queryRunner.query(`
      CREATE TABLE analytics_subjects (
        user_id uuid PRIMARY KEY REFERENCES users (id),
        pseudonym uuid NOT NULL,
        created_at timestamptz NOT NULL,
        CONSTRAINT analytics_subjects_pseudonym_once UNIQUE (pseudonym)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE analytics_events (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        version smallint NOT NULL,
        occurred_at timestamptz NOT NULL,
        recorded_at timestamptz NOT NULL,
        source_event_id uuid NOT NULL,
        correlation_id text NOT NULL,
        subject_kind text NOT NULL,
        subject_pseudonym uuid,
        organization_id uuid NOT NULL REFERENCES organizations (id),
        properties jsonb NOT NULL,
        CONSTRAINT analytics_events_in_taxonomy CHECK (name || ':' || version IN (${TAXONOMY})),
        CONSTRAINT analytics_events_subject_valid CHECK (
          subject_kind IN ('user', 'organization', 'system')
          AND (subject_kind = 'user') = (subject_pseudonym IS NOT NULL)
        ),
        CONSTRAINT analytics_events_properties_object CHECK (jsonb_typeof(properties) = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX analytics_events_organization_idx
        ON analytics_events (organization_id, name, occurred_at)
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_analytics_events_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'analytics events are append-only'
          USING ERRCODE = '23514', CONSTRAINT = 'analytics_events_append_only';
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER analytics_events_append_only
        BEFORE UPDATE OR DELETE ON analytics_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_analytics_events_append_only()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Development only. Arrivals, attributions and analytics events are
    // records: down refuses while any exists, rather than lose them.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM partner_referral_terms)
           OR EXISTS (SELECT 1 FROM referral_arrivals)
           OR EXISTS (SELECT 1 FROM analytics_events) THEN
          RAISE EXCEPTION 'Cannot revert ReferralsAndAnalytics1797400000000 while referral or analytics records exist. Records are never dropped to revert a migration; revert on a database without them.'
            USING ERRCODE = '55000';
        END IF;
      END $$
    `);
    await queryRunner.query(`
      DROP TABLE analytics_events;
      DROP FUNCTION pmtp_analytics_events_append_only();
      DROP TABLE analytics_subjects;
      DROP TABLE referral_attributions;
      DROP FUNCTION pmtp_referral_attributions_guard();
      DROP TABLE referral_arrivals;
      DROP FUNCTION pmtp_referral_arrivals_guard();
      DROP TABLE partner_referral_terms;
      DROP FUNCTION pmtp_partner_referral_terms_guard();
    `);
  }
}
