import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cancellation policies, rate plans, tax rules and the availability calendar.
 * Satisfies: RATE-001 to RATE-005, RATE-008 to RATE-012, RATE-016 to
 * RATE-019, RATE-026 to RATE-028, BOOK-007, BOOK-008.
 *
 * A cancellation policy is a list of immutable versions: a change is a new
 * version, so a booking that captured one keeps exactly what it agreed to
 * (BOOK-007). A rate plan prices a unit's nights, and only one active plan
 * prices any night (RATE-002), by exclusion constraint. Its overrides and
 * charges are validated by the schema as well as at the edge, and every
 * amount is an integer number of minor units (RATE-013).
 *
 * `availability_days` is a unit's calendar: one row per local date, with the
 * count still to sell. The check constraint keeps that count between zero
 * and the date's capacity whatever writes it (RATE-017). A date without a
 * row is not offered (RATE-024). The count moves only with allocation rows,
 * which the next migration adds (RATE-020, ADR-0002).
 */
export class RatesAndAvailability1796380000000 implements MigrationInterface {
  name = 'RatesAndAvailability1796380000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE cancellation_policies (
        id               uuid         PRIMARY KEY,
        policy_id        uuid         NOT NULL,
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        version          integer      NOT NULL,
        name             text         NOT NULL,
        wording          text         NOT NULL,
        tiers            jsonb        NOT NULL,
        created_by       uuid         NOT NULL REFERENCES users (id),
        created_at       timestamptz  NOT NULL,
        CONSTRAINT cancellation_policies_id_organization_uniq UNIQUE (id, organization_id),
        CONSTRAINT cancellation_policies_version_uniq UNIQUE (policy_id, version),
        CONSTRAINT cancellation_policies_family
          FOREIGN KEY (policy_id, organization_id) REFERENCES cancellation_policies (id, organization_id),
        CONSTRAINT cancellation_policies_first_version_is_the_policy
          CHECK ((version = 1) = (policy_id = id)),
        CONSTRAINT cancellation_policies_version_positive CHECK (version >= 1),
        CONSTRAINT cancellation_policies_name_bounded CHECK (char_length(name) BETWEEN 1 AND 120),
        CONSTRAINT cancellation_policies_wording_bounded CHECK (char_length(wording) BETWEEN 1 AND 10000),
        CONSTRAINT cancellation_policies_tiers_valid CHECK (
          jsonb_typeof(tiers) = 'array'
          AND jsonb_array_length(tiers) BETWEEN 1 AND 10
          AND NOT jsonb_path_exists(tiers, '$[*] ? (
            @.type() != "object"
            || !(@.daysBeforeArrival.type() == "number") || !(@.refundPercent.type() == "number")
            || @.daysBeforeArrival < 0 || @.daysBeforeArrival > 730
            || @.refundPercent < 0 || @.refundPercent > 100
            || @.daysBeforeArrival.floor() != @.daysBeforeArrival
            || @.refundPercent.floor() != @.refundPercent)')
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX cancellation_policies_family_idx ON cancellation_policies (policy_id, organization_id)`,
    );

    await queryRunner.query(
      `CREATE INDEX cancellation_policies_organization_idx ON cancellation_policies (organization_id, created_at, id)`,
    );

    await queryRunner.query(
      `CREATE INDEX cancellation_policies_created_by_idx ON cancellation_policies (created_by)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER cancellation_policies_immutable BEFORE UPDATE OR DELETE ON cancellation_policies
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE rate_plans (
        id                      uuid         PRIMARY KEY,
        organization_id         uuid         NOT NULL REFERENCES organizations (id),
        unit_id                 uuid         NOT NULL REFERENCES units (id),
        name                    text         NOT NULL,
        currency                text         NOT NULL,
        base_amount_minor       bigint       NOT NULL,
        occupancy_basis         text         NOT NULL,
        cancellation_policy_id  uuid         NOT NULL,
        active_from             date         NOT NULL,
        active_until            date,
        status                  text         NOT NULL,
        overrides               jsonb        NOT NULL,
        charges                 jsonb        NOT NULL,
        version                 integer      NOT NULL,
        created_by              uuid         NOT NULL REFERENCES users (id),
        created_at              timestamptz  NOT NULL,
        updated_by              uuid         NOT NULL REFERENCES users (id),
        updated_at              timestamptz  NOT NULL,
        CONSTRAINT rate_plans_policy_of_the_organization
          FOREIGN KEY (cancellation_policy_id, organization_id)
          REFERENCES cancellation_policies (id, organization_id),
        CONSTRAINT rate_plans_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT rate_plans_base_amount_bounded CHECK (base_amount_minor BETWEEN 0 AND 100000000000),
        CONSTRAINT rate_plans_occupancy_basis_valid CHECK (occupancy_basis IN ('per_unit', 'per_guest')),
        CONSTRAINT rate_plans_status_valid CHECK (status IN ('active', 'retired')),
        CONSTRAINT rate_plans_range_valid CHECK (active_until IS NULL OR active_until > active_from),
        CONSTRAINT rate_plans_name_bounded CHECK (char_length(name) BETWEEN 1 AND 120),
        CONSTRAINT rate_plans_version_positive CHECK (version >= 1),
        CONSTRAINT rate_plans_overrides_valid CHECK (
          jsonb_typeof(overrides) = 'array'
          AND jsonb_array_length(overrides) <= 100
          AND NOT jsonb_path_exists(overrides, '$[*] ? (
            @.type() != "object"
            || !(@.kind == "date" || @.kind == "weekday" || @.kind == "season")
            || !(@.startsOn like_regex "^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
            || !(@.endsBefore like_regex "^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
            || !(@.amountMinor.type() == "number")
            || @.amountMinor < 0 || @.amountMinor > 100000000000
            || @.amountMinor.floor() != @.amountMinor)')
        ),
        CONSTRAINT rate_plans_charges_valid CHECK (
          jsonb_typeof(charges) = 'array'
          AND jsonb_array_length(charges) <= 20
          AND NOT jsonb_path_exists(charges, '$[*] ? (
            @.type() != "object"
            || !(@.code like_regex "^[a-z][a-z0-9_]{0,39}$")
            || !(@.basis == "per_stay" || @.basis == "per_night" || @.basis == "per_guest_per_night"
                 || @.basis == "percentage_of_accommodation")
            || (@.basis == "percentage_of_accommodation"
                && !(@.basisPoints.type() == "number" && @.basisPoints >= 0 && @.basisPoints <= 10000
                     && @.basisPoints.floor() == @.basisPoints && @.amountMinor.type() == "null"))
            || (@.basis != "percentage_of_accommodation"
                && !(@.amountMinor.type() == "number" && @.amountMinor >= 0 && @.amountMinor <= 100000000000
                     && @.amountMinor.floor() == @.amountMinor && @.basisPoints.type() == "null")))')
        ),
        -- RATE-002: one active plan prices a night, never two.
        CONSTRAINT rate_plans_one_active_per_night EXCLUDE USING gist (
          unit_id WITH =,
          daterange(active_from, active_until, '[)') WITH &&
        ) WHERE (status = 'active')
      )
    `);

    await queryRunner.query(
      `CREATE INDEX rate_plans_organization_idx ON rate_plans (organization_id, created_at, id)`,
    );

    await queryRunner.query(`CREATE INDEX rate_plans_unit_idx ON rate_plans (unit_id)`);

    await queryRunner.query(
      `CREATE INDEX rate_plans_policy_idx ON rate_plans (cancellation_policy_id, organization_id)`,
    );

    await queryRunner.query(`CREATE INDEX rate_plans_created_by_idx ON rate_plans (created_by)`);

    await queryRunner.query(`CREATE INDEX rate_plans_updated_by_idx ON rate_plans (updated_by)`);

    await queryRunner.query(`
      CREATE FUNCTION pmtp_rate_plans_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a rate plan is retired, never deleted' USING ERRCODE = '0A000';
        END IF;
        IF NEW.organization_id <> OLD.organization_id OR NEW.unit_id <> OLD.unit_id
           OR NEW.currency <> OLD.currency OR NEW.occupancy_basis <> OLD.occupancy_basis
           OR NEW.active_from <> OLD.active_from
           OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'a rate plan''s unit, currency, basis and start never change'
            USING ERRCODE = '0A000';
        END IF;
        IF OLD.status = 'retired' THEN
          RAISE EXCEPTION 'a retired rate plan stays retired' USING ERRCODE = '0A000';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'a rate plan change is one version' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER rate_plans_guarded BEFORE UPDATE OR DELETE ON rate_plans
        FOR EACH ROW EXECUTE FUNCTION pmtp_rate_plans_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE tax_rules (
        id            uuid         PRIMARY KEY,
        country_code  text         NOT NULL,
        name          text         NOT NULL,
        basis_points  integer      NOT NULL,
        mode          text         NOT NULL,
        base          text         NOT NULL,
        active_from   date         NOT NULL,
        active_until  date,
        created_by    uuid         NOT NULL REFERENCES users (id),
        created_at    timestamptz  NOT NULL,
        retired_by    uuid         REFERENCES users (id),
        retired_at    timestamptz,
        CONSTRAINT tax_rules_country_format CHECK (country_code ~ '^[A-Z]{2}$'),
        CONSTRAINT tax_rules_name_bounded CHECK (char_length(name) BETWEEN 1 AND 120),
        CONSTRAINT tax_rules_rate_bounded CHECK (basis_points BETWEEN 1 AND 10000),
        CONSTRAINT tax_rules_mode_valid CHECK (mode IN ('inclusive', 'additive')),
        CONSTRAINT tax_rules_base_valid CHECK (base IN ('accommodation', 'accommodation_and_charges')),
        CONSTRAINT tax_rules_range_valid CHECK (active_until IS NULL OR active_until > active_from),
        CONSTRAINT tax_rules_retirement_complete CHECK ((retired_at IS NULL) = (retired_by IS NULL))
      )
    `);

    await queryRunner.query(
      `CREATE INDEX tax_rules_country_idx ON tax_rules (country_code, active_from)`,
    );

    await queryRunner.query(`CREATE INDEX tax_rules_created_by_idx ON tax_rules (created_by)`);

    await queryRunner.query(`CREATE INDEX tax_rules_retired_by_idx ON tax_rules (retired_by)`);

    await queryRunner.query(`
      CREATE FUNCTION pmtp_tax_rules_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a tax rule is retired, never deleted' USING ERRCODE = '0A000';
        END IF;
        IF OLD.retired_at IS NOT NULL
           OR NEW.id <> OLD.id OR NEW.country_code <> OLD.country_code OR NEW.name <> OLD.name
           OR NEW.basis_points <> OLD.basis_points OR NEW.mode <> OLD.mode OR NEW.base <> OLD.base
           OR NEW.active_from <> OLD.active_from OR NEW.created_by <> OLD.created_by
           OR NEW.created_at <> OLD.created_at OR NEW.retired_at IS NULL THEN
          RAISE EXCEPTION 'a tax rule only ever gains an end date, once' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER tax_rules_guarded BEFORE UPDATE OR DELETE ON tax_rules
        FOR EACH ROW EXECUTE FUNCTION pmtp_tax_rules_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE availability_days (
        unit_id              uuid         NOT NULL REFERENCES units (id),
        date                 date         NOT NULL,
        organization_id      uuid         NOT NULL REFERENCES organizations (id),
        capacity             integer      NOT NULL,
        available_count      integer      NOT NULL,
        closed               boolean      NOT NULL,
        min_stay             smallint,
        max_stay             smallint,
        closed_to_arrival    boolean      NOT NULL,
        closed_to_departure  boolean      NOT NULL,
        updated_by           uuid         REFERENCES users (id),
        updated_at           timestamptz  NOT NULL,
        PRIMARY KEY (unit_id, date),
        CONSTRAINT availability_days_capacity_positive CHECK (capacity BETWEEN 1 AND 10000),
        -- RATE-017: never below zero, never above capacity, whatever writes the row.
        CONSTRAINT availability_days_count_within_capacity
          CHECK (available_count >= 0 AND available_count <= capacity),
        CONSTRAINT availability_days_min_stay_bounded CHECK (min_stay IS NULL OR min_stay BETWEEN 1 AND 365),
        CONSTRAINT availability_days_max_stay_bounded CHECK (max_stay IS NULL OR max_stay BETWEEN 1 AND 365),
        CONSTRAINT availability_days_stay_range_valid
          CHECK (min_stay IS NULL OR max_stay IS NULL OR max_stay >= min_stay)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX availability_days_organization_idx ON availability_days (organization_id)`,
    );

    await queryRunner.query(
      `CREATE INDEX availability_days_updated_by_idx ON availability_days (updated_by)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION pmtp_availability_days_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a maintained date is closed, never deleted' USING ERRCODE = '0A000';
        END IF;
        IF NEW.unit_id <> OLD.unit_id OR NEW.date <> OLD.date
           OR NEW.organization_id <> OLD.organization_id THEN
          RAISE EXCEPTION 'a calendar date''s unit and date never change' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER availability_days_guarded BEFORE UPDATE OR DELETE ON availability_days
        FOR EACH ROW EXECUTE FUNCTION pmtp_availability_days_guard()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS availability_days`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_availability_days_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS tax_rules`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_tax_rules_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS rate_plans`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_rate_plans_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS cancellation_policies`);
  }
}
