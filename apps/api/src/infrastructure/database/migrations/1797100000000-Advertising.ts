import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 8 slice 2: advertising (ADS-008 to ADS-019).
 *
 * **The hard budget cap (ADS-014) is the database's.** A campaign carries its
 * budget and what it has spent. A delivery is a row in `ad_deliveries`, and
 * the only way spend moves:
 *
 * - `pmtp_ad_deliveries_charge` runs before every delivery is written. It
 *   locks the campaign row, prices the delivery from the campaign (never
 *   from the caller), and adds the charge to `spent_minor` in place.
 * - `ad_campaigns_spend_within_budget` refuses any spend above the budget.
 *   Deliveries racing for the last of a budget queue on the campaign's row
 *   lock, and each meets the spend the one before it committed: the first
 *   that would overspend is refused, and so is every one after it.
 * - `pmtp_ad_campaigns_guard` refuses spend changed any other way: written
 *   directly, or lowered. A delivery is never edited or deleted.
 *
 * So spend stops at the cap. It never overspends and reconciles afterwards.
 *
 * **Prices come from the rate card (ADS-008 to ADS-010).** A placement is
 * one of three defined slots. The platform prices each per currency and
 * charge unit, at a fixed price; there is no auction. A campaign targets one
 * to three placements under one budget. `ad_campaign_placements` holds the
 * rate each was created under, and a composite foreign key makes its price
 * that rate's price; a placement the campaign does not target has no row,
 * so nothing delivers there. Every delivery records the pricing model and
 * the unit price in force where it was served.
 *
 * **Billing posts to the ledger (ADS-017).** Advertising is billed after
 * delivery, never prepaid, so the platform holds no advertiser's money
 * (PAY-001). A bill gathers a campaign's unbilled charged deliveries and
 * posts `advertising_billed`: the organization's receivable up, platform
 * revenue earned. `ad_campaign_bills_reconciled` checks at commit that a
 * bill equals its deliveries and its posting; a delivery is billed once.
 *
 * **Targeting names places only (ADS-018).** A campaign may be limited to
 * localities, held as text that may not read as a coordinate. There is no
 * column for anything about a person.
 *
 * Timestamped in the block reserved for phase 8 slice 2 (1797100000000 up).
 */
export class Advertising1797100000000 implements MigrationInterface {
  name = 'Advertising1797100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------- ledger */
    // What an organization owes the platform for advertising it was billed
    // for and has not yet paid. Owned by the organization, like a supplier
    // account: the only two account types that name one.
    await queryRunner.query(`
      ALTER TABLE ledger_accounts
        DROP CONSTRAINT ledger_accounts_type_valid,
        ADD CONSTRAINT ledger_accounts_type_valid CHECK (type IN (
          'provider_clearing', 'platform_revenue', 'tax_collected', 'supplier_liability',
          'guest_prepayment_liability', 'refunds_payable', 'chargebacks', 'write_offs',
          'payouts_in_transit', 'currency_conversion', 'organization_receivable'
        )),
        DROP CONSTRAINT ledger_accounts_owner_valid,
        ADD CONSTRAINT ledger_accounts_owner_valid CHECK (
          (type IN ('supplier_liability', 'organization_receivable')) = (organization_id IS NOT NULL)
        )
    `);

    /* ------------------------------------------------- ad_placement_rates */
    // The rate card: a fixed price per placement, currency and charge unit,
    // in force from an instant. Never edited: a new price is a new row.
    await queryRunner.query(`
      CREATE TABLE ad_placement_rates (
        id              uuid         PRIMARY KEY,
        placement       text         NOT NULL,
        currency        text         NOT NULL REFERENCES currencies (code),
        charge_unit     text         NOT NULL,
        price_minor     bigint       NOT NULL,
        effective_from  timestamptz  NOT NULL,
        reason          text         NOT NULL,
        created_by      uuid         NOT NULL REFERENCES users (id),
        created_at      timestamptz  NOT NULL,
        CONSTRAINT ad_placement_rates_placement_valid
          CHECK (placement IN ('search_result', 'homepage_feature', 'locality_feature')),
        CONSTRAINT ad_placement_rates_unit_valid CHECK (charge_unit IN ('impression', 'click')),
        CONSTRAINT ad_placement_rates_price_valid
          CHECK (price_minor > 0 AND price_minor <= 9000000000000000),
        CONSTRAINT ad_placement_rates_reason_bounded CHECK (char_length(reason) BETWEEN 1 AND 500),
        CONSTRAINT ad_placement_rates_effective_uniq
          UNIQUE (placement, currency, charge_unit, effective_from),
        -- The target of the campaigns' composite foreign key: a campaign's
        -- price is its rate's price.
        CONSTRAINT ad_placement_rates_terms_uniq
          UNIQUE (id, placement, currency, charge_unit, price_minor)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_placement_rates_currency_idx ON ad_placement_rates (currency)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_placement_rates_created_by_idx ON ad_placement_rates (created_by)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER ad_placement_rates_append_only BEFORE UPDATE OR DELETE ON ad_placement_rates
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ------------------------------------------------------- ad_campaigns */
    await queryRunner.query(`
      CREATE TABLE ad_campaigns (
        id                 uuid         PRIMARY KEY,
        organization_id    uuid         NOT NULL REFERENCES organizations (id),
        listing_id         uuid         NOT NULL REFERENCES listings (id),
        name               text         NOT NULL,
        objective          text         NOT NULL,
        placements         text[]       NOT NULL,
        pricing_model      text         NOT NULL,
        charge_unit        text         NOT NULL,
        currency           text         NOT NULL REFERENCES currencies (code),
        budget_minor       bigint       NOT NULL,
        spent_minor        bigint       NOT NULL DEFAULT 0,
        target_localities  text[]       NOT NULL DEFAULT '{}',
        starts_at          timestamptz  NOT NULL,
        ends_at            timestamptz  NOT NULL,
        state              text         NOT NULL,
        version            integer      NOT NULL DEFAULT 1,
        created_by         uuid         NOT NULL REFERENCES users (id),
        created_at         timestamptz  NOT NULL,
        updated_at         timestamptz  NOT NULL,
        ended_at           timestamptz,
        -- ADS-014: the hard cap. Nothing spends past the budget, whoever writes.
        CONSTRAINT ad_campaigns_spend_within_budget
          CHECK (spent_minor >= 0 AND spent_minor <= budget_minor),
        CONSTRAINT ad_campaigns_budget_valid
          CHECK (budget_minor > 0 AND budget_minor <= 9000000000000000),
        -- ADS-010: a fixed price, from the rate card. There is no auction.
        CONSTRAINT ad_campaigns_pricing_valid CHECK (pricing_model = 'fixed_price'),
        -- ADS-008, ADS-009: one to three of the defined slots. Each is priced
        -- once in ad_campaign_placements, which ad_campaigns_placements_priced
        -- checks at commit, so a slot named twice is refused there.
        CONSTRAINT ad_campaigns_placements_valid CHECK (
          cardinality(placements) BETWEEN 1 AND 3
          AND placements <@ ARRAY['search_result', 'homepage_feature', 'locality_feature']::text[]
        ),
        -- The target of the placements' composite foreign key.
        CONSTRAINT ad_campaigns_terms_uniq UNIQUE (id, organization_id, currency, charge_unit),
        CONSTRAINT ad_campaigns_objective_valid CHECK (objective IN ('reach', 'traffic')),
        -- Reach is bought by the impression, traffic by the click.
        CONSTRAINT ad_campaigns_objective_unit
          CHECK ((objective = 'reach') = (charge_unit = 'impression')),
        CONSTRAINT ad_campaigns_name_bounded CHECK (char_length(name) BETWEEN 1 AND 120),
        CONSTRAINT ad_campaigns_schedule_valid CHECK (ends_at > starts_at),
        CONSTRAINT ad_campaigns_state_valid CHECK (state IN ('active', 'paused', 'ended')),
        CONSTRAINT ad_campaigns_ended_consistent CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
        CONSTRAINT ad_campaigns_version_positive CHECK (version > 0),
        -- ADS-018: places, never points. At most 20, each a name: nothing
        -- that reads as a latitude or longitude.
        CONSTRAINT ad_campaigns_targets_bounded
          CHECK (cardinality(target_localities) <= 20),
        CONSTRAINT ad_campaigns_targets_are_places CHECK (
          array_to_string(target_localities, '|') !~ '[0-9]+[.,][0-9]+'
          AND array_position(target_localities, '') IS NULL
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_organization_idx ON ad_campaigns (organization_id, created_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX ad_campaigns_listing_idx ON ad_campaigns (listing_id)`);
    await queryRunner.query(`CREATE INDEX ad_campaigns_currency_idx ON ad_campaigns (currency)`);
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_created_by_idx ON ad_campaigns (created_by)`,
    );
    // What can deliver now: the candidates every surface reads.
    await queryRunner.query(`
      CREATE INDEX ad_campaigns_deliverable_idx ON ad_campaigns (starts_at, ends_at)
        WHERE state = 'active'
    `);

    // A campaign promotes a listing of its own organization; its terms never
    // change; its spend moves only by a delivery, and only up; an ended
    // campaign stays ended; nothing is deleted.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_campaigns_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'An advertising campaign is never deleted'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_never_deleted';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NOT EXISTS (
            SELECT 1 FROM listings
             WHERE id = NEW.listing_id AND organization_id = NEW.organization_id
          ) THEN
            RAISE EXCEPTION 'A campaign promotes a listing of its own organization'
              USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_own_listing';
          END IF;
          IF NEW.spent_minor <> 0 THEN
            RAISE EXCEPTION 'A campaign is born having spent nothing'
              USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_spend_by_delivery_only';
          END IF;
          RETURN NEW;
        END IF;
        -- Spend moves only inside pmtp_ad_deliveries_charge, one trigger
        -- deeper than any statement a caller writes, and never down.
        IF NEW.spent_minor IS DISTINCT FROM OLD.spent_minor
           AND (pg_trigger_depth() < 2 OR NEW.spent_minor < OLD.spent_minor) THEN
          RAISE EXCEPTION 'A campaign''s spend changes only by a delivery'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_spend_by_delivery_only';
        END IF;
        IF (NEW.organization_id, NEW.listing_id, NEW.objective, NEW.placements, NEW.pricing_model,
            NEW.charge_unit, NEW.currency, NEW.target_localities, NEW.starts_at, NEW.ends_at,
            NEW.created_by, NEW.created_at)
           IS DISTINCT FROM
           (OLD.organization_id, OLD.listing_id, OLD.objective, OLD.placements, OLD.pricing_model,
            OLD.charge_unit, OLD.currency, OLD.target_localities, OLD.starts_at, OLD.ends_at,
            OLD.created_by, OLD.created_at) THEN
          RAISE EXCEPTION 'A campaign''s terms never change'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_terms_fixed';
        END IF;
        IF OLD.state = 'ended' AND (
             NEW.state <> 'ended' OR NEW.budget_minor <> OLD.budget_minor
             OR NEW.name <> OLD.name OR NEW.ended_at IS DISTINCT FROM OLD.ended_at) THEN
          RAISE EXCEPTION 'An ended campaign stays as it ended'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_ended_final';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_campaigns_guard BEFORE INSERT OR UPDATE OR DELETE ON ad_campaigns
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_campaigns_guard()
    `);

    /* --------------------------------------------- ad_campaign_placements */
    // ADS-008 to ADS-010: each slot a campaign targets, at the rate card's
    // price when it was created. Written with the campaign and never after.
    await queryRunner.query(`
      CREATE TABLE ad_campaign_placements (
        campaign_id       uuid    NOT NULL,
        organization_id   uuid    NOT NULL REFERENCES organizations (id),
        placement         text    NOT NULL,
        currency          text    NOT NULL,
        charge_unit       text    NOT NULL,
        rate_id           uuid    NOT NULL,
        unit_price_minor  bigint  NOT NULL,
        CONSTRAINT ad_campaign_placements_pkey PRIMARY KEY (campaign_id, placement),
        CONSTRAINT ad_campaign_placements_campaign_terms
          FOREIGN KEY (campaign_id, organization_id, currency, charge_unit)
          REFERENCES ad_campaigns (id, organization_id, currency, charge_unit),
        CONSTRAINT ad_campaign_placements_rate_terms
          FOREIGN KEY (rate_id, placement, currency, charge_unit, unit_price_minor)
          REFERENCES ad_placement_rates (id, placement, currency, charge_unit, price_minor)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX ad_campaign_placements_campaign_terms_idx
        ON ad_campaign_placements (campaign_id, organization_id, currency, charge_unit)
    `);
    await queryRunner.query(`
      CREATE INDEX ad_campaign_placements_rate_idx
        ON ad_campaign_placements (rate_id, placement, currency, charge_unit, unit_price_minor)
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaign_placements_organization_idx ON ad_campaign_placements (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_campaign_placements_placement_idx ON ad_campaign_placements (placement, campaign_id)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER ad_campaign_placements_append_only
        BEFORE UPDATE OR DELETE ON ad_campaign_placements
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    // Only a slot the campaign names is priced for it.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_campaign_placements_targeted() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM ad_campaigns
           WHERE id = NEW.campaign_id AND NEW.placement = ANY (placements)
        ) THEN
          RAISE EXCEPTION 'A campaign is priced only for the placements it names'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaign_placements_targeted';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_campaign_placements_targeted BEFORE INSERT ON ad_campaign_placements
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_campaign_placements_targeted()
    `);
    // At commit, a new campaign is priced for exactly the placements it
    // names, each once. Rows cannot be added later: the names are fixed, and
    // each is priced at most once.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_campaigns_placements_priced() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT coalesce(array_agg(placement ORDER BY placement), '{}')
              FROM ad_campaign_placements WHERE campaign_id = NEW.id)
           IS DISTINCT FROM
           (SELECT coalesce(array_agg(name ORDER BY name), '{}') FROM unnest(NEW.placements) AS name)
        THEN
          RAISE EXCEPTION 'A campaign is priced once for each placement it names'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_placements_priced';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER ad_campaigns_placements_priced AFTER INSERT ON ad_campaigns
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_campaigns_placements_priced()
    `);

    /* -------------------------------------------------- ad_campaign_bills */
    await queryRunner.query(`
      CREATE TABLE ad_campaign_bills (
        id                  uuid         PRIMARY KEY,
        campaign_id         uuid         NOT NULL REFERENCES ad_campaigns (id),
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        currency            text         NOT NULL REFERENCES currencies (code),
        amount_minor        bigint       NOT NULL,
        delivery_count      integer      NOT NULL,
        first_delivered_at  timestamptz  NOT NULL,
        last_delivered_at   timestamptz  NOT NULL,
        posting_id          uuid         NOT NULL REFERENCES ledger_postings (id),
        billed_at           timestamptz  NOT NULL,
        CONSTRAINT ad_campaign_bills_amount_positive CHECK (amount_minor > 0),
        CONSTRAINT ad_campaign_bills_count_positive CHECK (delivery_count > 0),
        CONSTRAINT ad_campaign_bills_period_ordered
          CHECK (last_delivered_at >= first_delivered_at),
        CONSTRAINT ad_campaign_bills_posting_uniq UNIQUE (posting_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaign_bills_campaign_idx ON ad_campaign_bills (campaign_id, billed_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_campaign_bills_organization_idx ON ad_campaign_bills (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_campaign_bills_currency_idx ON ad_campaign_bills (currency)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER ad_campaign_bills_append_only BEFORE UPDATE OR DELETE ON ad_campaign_bills
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ------------------------------------------------------ ad_deliveries */
    await queryRunner.query(`
      CREATE TABLE ad_deliveries (
        id                uuid         PRIMARY KEY,
        campaign_id       uuid         NOT NULL REFERENCES ad_campaigns (id),
        organization_id   uuid         NOT NULL REFERENCES organizations (id),
        listing_id        uuid         NOT NULL REFERENCES listings (id),
        placement         text         NOT NULL,
        kind              text         NOT NULL,
        impression_id     uuid         REFERENCES ad_deliveries (id),
        pricing_model     text         NOT NULL,
        unit_price_minor  bigint       NOT NULL,
        charged_minor     bigint       NOT NULL,
        currency          text         NOT NULL REFERENCES currencies (code),
        viewer_digest     text,
        dedup_bucket      bigint,
        delivered_at      timestamptz  NOT NULL,
        bill_id           uuid         REFERENCES ad_campaign_bills (id),
        CONSTRAINT ad_deliveries_kind_valid CHECK (kind IN ('impression', 'click')),
        CONSTRAINT ad_deliveries_click_names_impression
          CHECK ((kind = 'click') = (impression_id IS NOT NULL)),
        -- ADS-015: an impression is counted once per viewer per window.
        CONSTRAINT ad_deliveries_impression_deduplicated CHECK (
          (kind = 'impression') = (viewer_digest IS NOT NULL AND dedup_bucket IS NOT NULL)
        ),
        CONSTRAINT ad_deliveries_digest_bounded
          CHECK (viewer_digest IS NULL OR char_length(viewer_digest) = 32),
        -- ADS-010: the model in force, on every delivery.
        CONSTRAINT ad_deliveries_pricing_valid CHECK (pricing_model = 'fixed_price'),
        CONSTRAINT ad_deliveries_charge_valid
          CHECK (charged_minor = 0 OR charged_minor = unit_price_minor),
        CONSTRAINT ad_deliveries_bill_charged CHECK (bill_id IS NULL OR charged_minor > 0),
        -- Delivered only where the campaign is priced.
        CONSTRAINT ad_deliveries_placement_targeted FOREIGN KEY (campaign_id, placement)
          REFERENCES ad_campaign_placements (campaign_id, placement)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_deliveries_campaign_idx ON ad_deliveries (campaign_id, kind, delivered_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_deliveries_organization_idx ON ad_deliveries (organization_id)`,
    );
    await queryRunner.query(`CREATE INDEX ad_deliveries_listing_idx ON ad_deliveries (listing_id)`);
    await queryRunner.query(
      `CREATE INDEX ad_deliveries_placement_idx ON ad_deliveries (campaign_id, placement)`,
    );
    await queryRunner.query(`CREATE INDEX ad_deliveries_currency_idx ON ad_deliveries (currency)`);
    await queryRunner.query(`CREATE INDEX ad_deliveries_bill_idx ON ad_deliveries (bill_id)`);
    await queryRunner.query(
      `CREATE INDEX ad_deliveries_impression_idx ON ad_deliveries (impression_id)`,
    );
    // ADS-015: one click per impression; one impression per viewer, campaign
    // and window. The trigger refuses a duplicate first, under the
    // campaign's lock and before charging; these are the backstop.
    await queryRunner.query(`
      CREATE UNIQUE INDEX ad_deliveries_one_click_per_impression ON ad_deliveries (impression_id)
        WHERE kind = 'click'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX ad_deliveries_impression_once_per_window
        ON ad_deliveries (campaign_id, viewer_digest, dedup_bucket) WHERE kind = 'impression'
    `);
    // What the billing job reads: charged and not yet billed.
    await queryRunner.query(`
      CREATE INDEX ad_deliveries_unbilled_idx ON ad_deliveries (campaign_id, delivered_at)
        WHERE bill_id IS NULL AND charged_minor > 0
    `);

    // ADS-014, ADS-010, ADS-015. Every delivery is priced from its campaign,
    // under the campaign's row lock, and its charge added to the spend in
    // place: ad_campaigns_spend_within_budget refuses the first that would
    // pass the budget. A duplicate is refused before anything is charged.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_deliveries_charge() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        campaign record;
        impression record;
        price bigint;
      BEGIN
        IF NEW.kind = 'click' THEN
          SELECT campaign_id, kind, placement INTO impression
            FROM ad_deliveries WHERE id = NEW.impression_id;
          IF NOT FOUND OR impression.kind <> 'impression' THEN
            RAISE EXCEPTION 'A click names an impression'
              USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_click_names_impression';
          END IF;
          NEW.campaign_id := impression.campaign_id;
          NEW.placement := impression.placement;
        END IF;

        -- Locks in the order every change to an organization's campaigns
        -- takes them: the organization, then the campaign (lockOrganization
        -- first, ADR-0008's convention), so a delivery never deadlocks a
        -- change. The organization and the listing are only key-shared, as
        -- this row's foreign keys would share them anyway at the end of the
        -- statement; deliveries share them with each other. The campaign is
        -- locked FOR NO KEY UPDATE: deliveries queue on it, and a bill's
        -- foreign key can still key-share it without waiting.
        PERFORM 1 FROM organizations o JOIN ad_campaigns c ON c.organization_id = o.id
          WHERE c.id = NEW.campaign_id FOR KEY SHARE OF o;
        PERFORM 1 FROM listings l JOIN ad_campaigns c ON c.listing_id = l.id
          WHERE c.id = NEW.campaign_id FOR KEY SHARE OF l;
        SELECT * INTO campaign FROM ad_campaigns WHERE id = NEW.campaign_id FOR NO KEY UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'No such campaign'
            USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'ad_deliveries_campaign_id_fkey';
        END IF;

        IF campaign.state <> 'active' THEN
          RAISE EXCEPTION 'Only an active campaign delivers'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_campaign_active';
        END IF;
        IF NEW.delivered_at < campaign.starts_at OR NEW.delivered_at >= campaign.ends_at THEN
          RAISE EXCEPTION 'A campaign delivers only within its schedule'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_within_schedule';
        END IF;
        SELECT unit_price_minor INTO price FROM ad_campaign_placements
         WHERE campaign_id = NEW.campaign_id AND placement = NEW.placement;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'A campaign delivers only where it is priced'
            USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'ad_deliveries_placement_targeted';
        END IF;
        -- ADS-013's floor in the database: a published listing of an active
        -- organization. The live gate (fee standing, takedowns) is read by
        -- the caller at the instant it serves.
        IF NOT EXISTS (
          SELECT 1 FROM listings l JOIN organizations o ON o.id = l.organization_id
           WHERE l.id = campaign.listing_id AND l.status = 'published' AND o.status = 'active'
        ) THEN
          RAISE EXCEPTION 'Only a published listing of an active organization is promoted'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_listing_published';
        END IF;
        -- Delivery stops when the budget left cannot pay for one more unit
        -- here, whichever unit is charged: an impression of a campaign that
        -- could not pay for its click is not served.
        IF campaign.budget_minor - campaign.spent_minor < price THEN
          RAISE EXCEPTION 'The campaign''s budget is spent'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaigns_spend_within_budget';
        END IF;

        -- A duplicate is refused after every other refusal, so a campaign
        -- that cannot deliver is not shown again even to a viewer it has
        -- already counted; and before anything is charged. Read under the
        -- campaign's lock, with this statement's fresh snapshot, so it sees
        -- a duplicate committed while it waited. The unique indexes behind
        -- it are the backstop.
        IF NEW.kind = 'click' AND EXISTS (
             SELECT 1 FROM ad_deliveries WHERE impression_id = NEW.impression_id AND kind = 'click') THEN
          RAISE EXCEPTION 'That impression''s click is already counted'
            USING ERRCODE = 'unique_violation', CONSTRAINT = 'ad_deliveries_one_click_per_impression';
        END IF;
        IF NEW.kind = 'impression' AND EXISTS (
             SELECT 1 FROM ad_deliveries
              WHERE campaign_id = NEW.campaign_id AND kind = 'impression'
                AND viewer_digest = NEW.viewer_digest AND dedup_bucket = NEW.dedup_bucket) THEN
          RAISE EXCEPTION 'That viewer''s impression is already counted in this window'
            USING ERRCODE = 'unique_violation', CONSTRAINT = 'ad_deliveries_impression_once_per_window';
        END IF;

        NEW.organization_id := campaign.organization_id;
        NEW.listing_id := campaign.listing_id;
        NEW.pricing_model := campaign.pricing_model;
        NEW.unit_price_minor := price;
        NEW.currency := campaign.currency;
        NEW.charged_minor := CASE WHEN NEW.kind = campaign.charge_unit THEN price ELSE 0 END;
        NEW.bill_id := NULL;

        IF NEW.charged_minor > 0 THEN
          UPDATE ad_campaigns SET spent_minor = spent_minor + NEW.charged_minor
           WHERE id = NEW.campaign_id;
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_deliveries_charge BEFORE INSERT ON ad_deliveries
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_deliveries_charge()
    `);

    // A delivery is never deleted, and never changed but once: when it is
    // billed, to a bill of its own campaign.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_deliveries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'A delivery is never deleted'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_append_only';
        END IF;
        IF OLD.bill_id IS NOT NULL OR NEW.bill_id IS NULL
           OR (NEW.id, NEW.campaign_id, NEW.organization_id, NEW.listing_id, NEW.placement,
               NEW.kind, NEW.impression_id, NEW.pricing_model, NEW.unit_price_minor,
               NEW.charged_minor, NEW.currency, NEW.viewer_digest, NEW.dedup_bucket,
               NEW.delivered_at)
              IS DISTINCT FROM
              (OLD.id, OLD.campaign_id, OLD.organization_id, OLD.listing_id, OLD.placement,
               OLD.kind, OLD.impression_id, OLD.pricing_model, OLD.unit_price_minor,
               OLD.charged_minor, OLD.currency, OLD.viewer_digest, OLD.dedup_bucket,
               OLD.delivered_at) THEN
          RAISE EXCEPTION 'A delivery changes only once, when it is billed'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_append_only';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM ad_campaign_bills WHERE id = NEW.bill_id AND campaign_id = NEW.campaign_id
        ) THEN
          RAISE EXCEPTION 'A delivery is billed to a bill of its own campaign'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_deliveries_billed_to_own_campaign';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_deliveries_guard BEFORE UPDATE OR DELETE ON ad_deliveries
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_deliveries_guard()
    `);

    // ADS-017: at commit, a bill is exactly its deliveries, and its posting
    // is exactly the bill: the organization's receivable up and platform
    // revenue earned, by the bill's amount, in its currency.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_ad_campaign_bills_reconciled() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        billed   bigint;
        counted  integer;
        posting  record;
      BEGIN
        SELECT coalesce(sum(charged_minor), 0), count(*) INTO billed, counted
          FROM ad_deliveries WHERE bill_id = NEW.id;
        IF billed <> NEW.amount_minor OR counted <> NEW.delivery_count THEN
          RAISE EXCEPTION 'A bill is exactly the deliveries billed to it'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaign_bills_reconciled';
        END IF;
        SELECT kind, currency, source_type, source_id INTO posting
          FROM ledger_postings WHERE id = NEW.posting_id;
        IF posting.kind <> 'advertising_billed' OR posting.currency <> NEW.currency
           OR posting.source_type <> 'ad_campaign_bill' OR posting.source_id <> NEW.id::text
           OR NOT EXISTS (
             SELECT 1 FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = NEW.posting_id AND a.type = 'organization_receivable'
                AND a.organization_id = NEW.organization_id AND l.amount_minor = NEW.amount_minor)
           OR NOT EXISTS (
             SELECT 1 FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = NEW.posting_id AND a.type = 'platform_revenue'
                AND l.amount_minor = -NEW.amount_minor) THEN
          RAISE EXCEPTION 'A bill''s posting is the bill'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ad_campaign_bills_reconciled';
        END IF;
        RETURN NULL;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER ad_campaign_bills_reconciled AFTER INSERT ON ad_campaign_bills
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_ad_campaign_bills_reconciled()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ad_deliveries`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_deliveries_guard()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_deliveries_charge()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_campaign_bills`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_campaign_bills_reconciled()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_campaign_placements`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_campaign_placements_targeted()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_campaigns`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_campaigns_placements_priced()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_ad_campaigns_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_placement_rates`);
    // The old constraints refuse a receivable account, so this fails while
    // any exists rather than drop a posting.
    await queryRunner.query(`
      ALTER TABLE ledger_accounts
        DROP CONSTRAINT ledger_accounts_owner_valid,
        ADD CONSTRAINT ledger_accounts_owner_valid
          CHECK ((type = 'supplier_liability') = (organization_id IS NOT NULL)),
        DROP CONSTRAINT ledger_accounts_type_valid,
        ADD CONSTRAINT ledger_accounts_type_valid CHECK (type IN (
          'provider_clearing', 'platform_revenue', 'tax_collected', 'supplier_liability',
          'guest_prepayment_liability', 'refunds_payable', 'chargebacks', 'write_offs',
          'payouts_in_transit', 'currency_conversion'
        ))
    `);
  }
}
