import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Viewings, their attendees and their travel status. Satisfies: TRK-001 to
 * TRK-015.
 *
 * A viewing is an appointment, never a reservation (TRK-004). Its slot is a
 * wall-clock start in the property's zone and a duration; the instants are
 * derived from those, and the schema refuses a row whose instants disagree
 * with its own wall clock (TRK-005).
 *
 * An attendee cannot be in two viewings at once: an exclusion constraint over
 * each person's current assignments, not an application check. One
 * responsible assignee at a time, and every assignment ever made is kept
 * (TRK-009). Travel status is a list of events that are never changed
 * (TRK-012).
 */
export class Viewings1796340000000 implements MigrationInterface {
  name = 'Viewings1796340000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE viewing_settings (
        organization_id                uuid         PRIMARY KEY REFERENCES organizations (id),
        require_two_person_attendance  boolean      NOT NULL,
        updated_at                     timestamptz  NOT NULL,
        updated_by                     uuid         REFERENCES users (id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX viewing_settings_updated_by_idx ON viewing_settings (updated_by)`,
    );

    await queryRunner.query(`
      CREATE TABLE viewings (
        id                       uuid         PRIMARY KEY,
        organization_id          uuid         NOT NULL REFERENCES organizations (id),
        listing_id               uuid         NOT NULL REFERENCES listings (id),
        property_id              uuid         NOT NULL REFERENCES properties (id),
        lead_id                  uuid         NOT NULL REFERENCES leads (id),
        conversation_id          uuid         NOT NULL REFERENCES conversations (id),
        seeker_user_id           uuid         NOT NULL REFERENCES users (id),
        status                   text         NOT NULL,
        time_zone                text         NOT NULL,
        local_start              text         NOT NULL,
        duration_minutes         integer      NOT NULL,
        starts_at                timestamptz  NOT NULL,
        ends_at                  timestamptz  NOT NULL,
        accompanied              boolean      NOT NULL,
        safety_note              text,
        assignee_user_id         uuid         REFERENCES users (id),
        second_attendee_user_id  uuid         REFERENCES users (id),
        cancellation_reason      text,
        cancellation_note        text,
        cancelled_side           text,
        cancelled_by             uuid         REFERENCES users (id),
        cancelled_at             timestamptz,
        outcome                  text,
        completed_at             timestamptz,
        created_by               uuid         NOT NULL REFERENCES users (id),
        created_at               timestamptz  NOT NULL,
        updated_at               timestamptz  NOT NULL,
        version                  integer      NOT NULL,
        CONSTRAINT viewings_status_valid CHECK (status IN (
          'requested', 'proposed', 'confirmed', 'agent_en_route', 'arrived',
          'in_progress', 'completed', 'cancelled', 'no_show'
        )),
        CONSTRAINT viewings_duration_bounded CHECK (duration_minutes BETWEEN 15 AND 240),
        -- TRK-005: a wall-clock reading on the property's clock, kept as text so
        -- no driver reads it in the server's zone; the instants are that
        -- reading in the property's zone.
        CONSTRAINT viewings_local_start_format
          CHECK (local_start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'),
        CONSTRAINT viewings_start_on_property_clock
          CHECK (starts_at = (local_start::timestamp AT TIME ZONE time_zone)),
        CONSTRAINT viewings_end_after_duration
          CHECK (ends_at = starts_at + make_interval(mins => duration_minutes)),
        CONSTRAINT viewings_safety_note_bounded
          CHECK (safety_note IS NULL OR char_length(safety_note) BETWEEN 1 AND 1000),
        CONSTRAINT viewings_second_attendee_distinct
          CHECK (second_attendee_user_id IS NULL OR second_attendee_user_id <> assignee_user_id),
        CONSTRAINT viewings_second_attendee_needs_assignee
          CHECK (second_attendee_user_id IS NULL OR assignee_user_id IS NOT NULL),
        CONSTRAINT viewings_confirmed_has_assignee CHECK (
          status IN ('requested', 'proposed', 'cancelled') OR assignee_user_id IS NOT NULL
        ),
        CONSTRAINT viewings_cancellation_complete CHECK (
          (status = 'cancelled') = (
            cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL AND cancelled_side IS NOT NULL
          )
        ),
        CONSTRAINT viewings_cancellation_reason_valid CHECK (cancellation_reason IS NULL OR cancellation_reason IN (
          'seeker_unavailable', 'agent_unavailable', 'listing_unavailable', 'safety', 'other'
        )),
        CONSTRAINT viewings_cancelled_side_valid
          CHECK (cancelled_side IS NULL OR cancelled_side IN ('seeker', 'organization')),
        CONSTRAINT viewings_cancellation_note_bounded
          CHECK (cancellation_note IS NULL OR char_length(cancellation_note) BETWEEN 1 AND 1000),
        CONSTRAINT viewings_outcome_recorded CHECK (
          (status IN ('completed', 'no_show')) = (outcome IS NOT NULL AND completed_at IS NOT NULL)
        ),
        CONSTRAINT viewings_outcome_is_status CHECK (outcome IS NULL OR outcome = status),
        CONSTRAINT viewings_version_positive CHECK (version >= 1)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX viewings_organization_idx ON viewings (organization_id, starts_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX viewings_listing_idx ON viewings (listing_id)`);
    await queryRunner.query(`CREATE INDEX viewings_property_idx ON viewings (property_id)`);
    await queryRunner.query(`CREATE INDEX viewings_lead_idx ON viewings (lead_id)`);
    await queryRunner.query(`CREATE INDEX viewings_conversation_idx ON viewings (conversation_id)`);
    await queryRunner.query(
      `CREATE INDEX viewings_seeker_idx ON viewings (seeker_user_id, starts_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX viewings_assignee_idx ON viewings (assignee_user_id)`);
    await queryRunner.query(
      `CREATE INDEX viewings_second_attendee_idx ON viewings (second_attendee_user_id)`,
    );
    await queryRunner.query(`CREATE INDEX viewings_cancelled_by_idx ON viewings (cancelled_by)`);
    await queryRunner.query(`CREATE INDEX viewings_created_by_idx ON viewings (created_by)`);
    // One open viewing per lead at a time: a different time is a proposal on
    // the open one, so two appointments for one enquiry never stand at once.
    await queryRunner.query(`
      CREATE UNIQUE INDEX viewings_one_open_per_lead ON viewings (lead_id)
        WHERE status IN ('requested', 'proposed', 'confirmed', 'agent_en_route', 'arrived',
                         'in_progress')
    `);
    await queryRunner.query(`
      CREATE TRIGGER viewings_never_deleted BEFORE DELETE ON viewings
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE viewing_assignments (
        id               uuid         PRIMARY KEY,
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        viewing_id       uuid         NOT NULL REFERENCES viewings (id),
        user_id          uuid         NOT NULL REFERENCES users (id),
        role             text         NOT NULL,
        period           tstzrange    NOT NULL,
        assigned_at      timestamptz  NOT NULL,
        assigned_by      uuid         REFERENCES users (id),
        ended_at         timestamptz,
        CONSTRAINT viewing_assignments_role_valid CHECK (role IN ('assignee', 'second_attendee')),
        CONSTRAINT viewing_assignments_period_bounded
          CHECK (NOT isempty(period) AND NOT lower_inf(period) AND NOT upper_inf(period)),
        -- An attendee's calendar: nobody attends two viewings at once.
        CONSTRAINT viewing_assignments_no_overlap EXCLUDE USING gist (
          user_id WITH =,
          period WITH &&
        ) WHERE (ended_at IS NULL)
      )
    `);
    // TRK-009: one responsible assignee, and one second attendee, at a time.
    await queryRunner.query(`
      CREATE UNIQUE INDEX viewing_assignments_one_current_per_role
        ON viewing_assignments (viewing_id, role) WHERE ended_at IS NULL
    `);
    await queryRunner.query(
      `CREATE INDEX viewing_assignments_viewing_idx ON viewing_assignments (viewing_id, assigned_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX viewing_assignments_organization_idx ON viewing_assignments (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX viewing_assignments_user_idx ON viewing_assignments (user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX viewing_assignments_assigned_by_idx ON viewing_assignments (assigned_by)`,
    );
    // History is kept whole: a row is never deleted, its facts never change,
    // and once ended it stays ended. Only a current row's period moves, when
    // the viewing it belongs to is moved.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_viewing_assignments_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'viewing assignments are history and are never deleted'
            USING ERRCODE = '0A000';
        END IF;
        IF NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
           OR NEW.viewing_id <> OLD.viewing_id OR NEW.user_id <> OLD.user_id
           OR NEW.role <> OLD.role OR NEW.assigned_at <> OLD.assigned_at
           OR NEW.assigned_by IS DISTINCT FROM OLD.assigned_by THEN
          RAISE EXCEPTION 'an assignment''s facts never change' USING ERRCODE = '0A000';
        END IF;
        IF OLD.ended_at IS NOT NULL AND (
             NEW.ended_at IS DISTINCT FROM OLD.ended_at OR NEW.period <> OLD.period) THEN
          RAISE EXCEPTION 'an ended assignment stays as it ended' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER viewing_assignments_guarded BEFORE UPDATE OR DELETE ON viewing_assignments
        FOR EACH ROW EXECUTE FUNCTION pmtp_viewing_assignments_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE viewing_travel_events (
        id                  uuid         PRIMARY KEY,
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        viewing_id          uuid         NOT NULL REFERENCES viewings (id),
        status              text         NOT NULL,
        minutes_late        integer,
        note                text,
        geofence_confirmed  boolean,
        recorded_by         uuid         NOT NULL REFERENCES users (id),
        recorded_at         timestamptz  NOT NULL,
        CONSTRAINT viewing_travel_events_status_valid CHECK (status IN (
          'on_the_way', 'running_late', 'arrived', 'viewing_started', 'viewing_finished'
        )),
        CONSTRAINT viewing_travel_events_late_has_minutes
          CHECK ((status = 'running_late') = (minutes_late IS NOT NULL)),
        CONSTRAINT viewing_travel_events_minutes_bounded
          CHECK (minutes_late IS NULL OR minutes_late BETWEEN 1 AND 180),
        CONSTRAINT viewing_travel_events_note_bounded
          CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
        -- TRK-014: the geofence is advisory, and only ever about an arrival.
        CONSTRAINT viewing_travel_events_geofence_on_arrival
          CHECK (geofence_confirmed IS NULL OR status = 'arrived')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX viewing_travel_events_viewing_idx
        ON viewing_travel_events (viewing_id, recorded_at, id)
    `);
    await queryRunner.query(
      `CREATE INDEX viewing_travel_events_organization_idx ON viewing_travel_events (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX viewing_travel_events_recorded_by_idx ON viewing_travel_events (recorded_by)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER viewing_travel_events_append_only BEFORE UPDATE OR DELETE ON viewing_travel_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS viewing_travel_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS viewing_assignments`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_viewing_assignments_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS viewings`);
    await queryRunner.query(`DROP TABLE IF EXISTS viewing_settings`);
  }
}
