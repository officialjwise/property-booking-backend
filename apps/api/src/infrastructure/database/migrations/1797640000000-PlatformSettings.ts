import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Settings and feature switches changed without a deployment. ADM-028 to
 * ADM-032.
 *
 * `setting_changes` is the whole record: a setting's value is its latest
 * applied change, or the environment's when it has none. Nothing in a row is
 * ever edited but a pending change's decision, and no row is removed
 * (`pmtp_setting_changes_guard`). The database holds:
 * - `_key_known` and `_value_valid`: only a setting the platform reads, and
 *   only a value in its range (`pmtp_setting_value_valid`). A feature switch
 *   takes `false` alone: it turns a feature off, and never on, because the
 *   environment alone turns one on;
 * - `_value_shape`: a change follows the environment, with no value, or
 *   names one;
 * - `_decided`: pending until decided, and a decision says who and when;
 * - `_versioned`, `_one_version` and the guard's version check: every
 *   applied change is the next version of its setting, 1, 2, 3, in the order
 *   they were applied, and no two share one;
 * - `_two_people`: a change that needs a second person is applied by someone
 *   other than whoever asked for it (ADM-032);
 * - `_refusal_reasoned`: a refusal says why;
 * - `_one_pending`: a setting waits for one decision at a time;
 * - `_restores_same_setting`: a change restores an earlier change of the
 *   same setting, never another's.
 *
 * A later migration that adds a setting or moves a range replaces
 * `pmtp_setting_value_valid`; rows already written are not checked again.
 */
export class PlatformSettings1797640000000 implements MigrationInterface {
  name = 'PlatformSettings1797640000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION pmtp_setting_whole_number_between(value jsonb, low numeric, high numeric)
        RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN jsonb_typeof(value) = 'number'
            THEN value::numeric = trunc(value::numeric) AND value::numeric BETWEEN low AND high
          ELSE false
        END
      $$
    `);
    await queryRunner.query(`
      CREATE FUNCTION pmtp_setting_value_valid(setting_key text, value jsonb)
        RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE setting_key
          WHEN 'reservations.response_hours'
            THEN pmtp_setting_whole_number_between(value, 1, 168)
          WHEN 'bookings.hold_ttl_seconds'
            THEN pmtp_setting_whole_number_between(value, 60, 3600)
          WHEN 'bookings.hold_limit_per_guest'
            THEN pmtp_setting_whole_number_between(value, 1, 20)
          WHEN 'leads.first_response_minutes'
            THEN pmtp_setting_whole_number_between(value, 5, 10080)
          WHEN 'search.promoted_max_percent'
            THEN pmtp_setting_whole_number_between(value, 0, 50)
          WHEN 'subscriptions.baseline_staff_seats'
            THEN jsonb_typeof(value) = 'null'
                 OR pmtp_setting_whole_number_between(value, 1, 100000)
          WHEN 'tracking.raw_retention_hours'
            THEN pmtp_setting_whole_number_between(value, 1, 24)
          WHEN 'features.referral_tracking' THEN value = 'false'::jsonb
          WHEN 'features.partner_feed' THEN value = 'false'::jsonb
          WHEN 'features.channel_sync' THEN value = 'false'::jsonb
          ELSE false
        END
      $$
    `);

    await queryRunner.query(`
      CREATE TABLE setting_changes (
        id                      uuid        PRIMARY KEY,
        setting_key             text        NOT NULL,
        value                   jsonb       NULL,
        follows_environment     boolean     NOT NULL,
        restores_change_id      uuid        NULL,
        reason                  text        NOT NULL,
        requested_by            uuid        NOT NULL REFERENCES users (id),
        requested_at            timestamptz NOT NULL,
        second_person_required  boolean     NOT NULL,
        state                   text        NOT NULL,
        decided_by              uuid        NULL REFERENCES users (id),
        decided_at              timestamptz NULL,
        decision_reason         text        NULL,
        version                 integer     NULL,
        CONSTRAINT setting_changes_key_known
          CHECK (setting_key IN (
            'reservations.response_hours', 'bookings.hold_ttl_seconds',
            'bookings.hold_limit_per_guest', 'leads.first_response_minutes',
            'search.promoted_max_percent', 'subscriptions.baseline_staff_seats',
            'tracking.raw_retention_hours', 'features.referral_tracking',
            'features.partner_feed', 'features.channel_sync'
          )),
        CONSTRAINT setting_changes_value_shape
          CHECK (follows_environment = (value IS NULL)),
        CONSTRAINT setting_changes_value_valid
          CHECK (follows_environment OR pmtp_setting_value_valid(setting_key, value)),
        CONSTRAINT setting_changes_state_valid
          CHECK (state IN ('pending', 'applied', 'refused')),
        CONSTRAINT setting_changes_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        CONSTRAINT setting_changes_decided
          CHECK (
            (state = 'pending') = (decided_at IS NULL)
            AND (decided_at IS NULL) = (decided_by IS NULL)
            AND (decided_at IS NULL OR decided_at >= requested_at)
          ),
        CONSTRAINT setting_changes_versioned
          CHECK ((state = 'applied') = (version IS NOT NULL) AND (version IS NULL OR version >= 1)),
        CONSTRAINT setting_changes_two_people
          CHECK (state <> 'applied' OR NOT second_person_required OR decided_by <> requested_by),
        CONSTRAINT setting_changes_refusal_reasoned
          CHECK (
            (decision_reason IS NULL OR char_length(btrim(decision_reason)) BETWEEN 3 AND 500)
            AND (state <> 'refused' OR decision_reason IS NOT NULL)
          ),
        CONSTRAINT setting_changes_restores_another
          CHECK (restores_change_id IS NULL OR restores_change_id <> id),
        CONSTRAINT setting_changes_id_key UNIQUE (id, setting_key),
        CONSTRAINT setting_changes_one_version UNIQUE (setting_key, version),
        CONSTRAINT setting_changes_restores_same_setting
          FOREIGN KEY (restores_change_id, setting_key) REFERENCES setting_changes (id, setting_key)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX setting_changes_one_pending ON setting_changes (setting_key)
        WHERE state = 'pending'
    `);
    await queryRunner.query(
      `CREATE INDEX setting_changes_history_idx ON setting_changes (setting_key, requested_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX setting_changes_queue_idx ON setting_changes (state, requested_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX setting_changes_requested_by_idx ON setting_changes (requested_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX setting_changes_decided_by_idx ON setting_changes (decided_by) WHERE decided_by IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX setting_changes_restores_idx ON setting_changes (restores_change_id) WHERE restores_change_id IS NOT NULL`,
    );

    // Append-only but for the one decision a pending change takes; and an
    // applied change is its setting's next version. Two applied at once both
    // count the same versions here, and `_one_version` refuses the second.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_setting_changes_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        next_version integer;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Table setting_changes is append-only, DELETE is not permitted'
            USING ERRCODE = '0A000';
        END IF;
        IF TG_OP = 'UPDATE' AND (
          OLD.state <> 'pending'
          OR NEW.state = 'pending'
          OR (NEW.id, NEW.setting_key, NEW.value, NEW.follows_environment, NEW.restores_change_id,
              NEW.reason, NEW.requested_by, NEW.requested_at, NEW.second_person_required)
             IS DISTINCT FROM
             (OLD.id, OLD.setting_key, OLD.value, OLD.follows_environment, OLD.restores_change_id,
              OLD.reason, OLD.requested_by, OLD.requested_at, OLD.second_person_required)
        ) THEN
          RAISE EXCEPTION 'Table setting_changes is append-only: a pending change is decided once, and nothing else in it changes'
            USING ERRCODE = '0A000';
        END IF;
        IF NEW.state = 'applied' THEN
          SELECT coalesce(max(version), 0) + 1 INTO next_version
            FROM setting_changes
           WHERE setting_key = NEW.setting_key AND state = 'applied';
          IF NEW.version IS DISTINCT FROM next_version THEN
            RAISE EXCEPTION 'setting_changes_version_in_order: % is version %, not %',
              NEW.setting_key, next_version, NEW.version
              USING ERRCODE = '23514', CONSTRAINT = 'setting_changes_version_in_order';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER setting_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON setting_changes
        FOR EACH ROW EXECUTE FUNCTION pmtp_setting_changes_guard()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS setting_changes`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_setting_changes_guard()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_setting_value_valid(text, jsonb)`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS pmtp_setting_whole_number_between(jsonb, numeric, numeric)`,
    );
  }
}
