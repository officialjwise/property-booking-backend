import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 slice 2 (ADR-0010): free reservations, accepted or declined by the
 * organization that listed the stay. BOOK-043 to BOOK-046.
 *
 * A booking made from a hold no longer waits for a payment. It is
 * `requested`: the hold's allocation becomes the booking's at once, so its
 * nights stay claimed, and the listing organization has until `respond_by`
 * to accept (`confirmed`) or decline (`declined`). Unanswered, it becomes
 * `expired` and its nights go back. The guest and the organization settle
 * the price between them; the platform records no money for it, and the
 * database says so: an `off_platform` booking carries no payment, no
 * capture and no refund.
 *
 * The guest-payment path (`pending_payment`, confirmed by a verified
 * payment) stays, dormant, as `collection = 'platform'`. Every booking
 * already written is one of those and keeps its state.
 *
 * INV-A: a requested reservation holds nights like a confirmed stay, so
 * ADR-0002's constraint now covers it too. The allocation layer already
 * did: a requested booking's allocation is `booked`.
 */
export class FreeReservations1796450000000 implements MigrationInterface {
  name = 'FreeReservations1796450000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Every booking so far was made on the guest-payment path. The default
    // names them; it is dropped at once, so a new row must say which it is.
    await queryRunner.query(`
      ALTER TABLE bookings
        ADD COLUMN collection          text         NOT NULL DEFAULT 'platform',
        ADD COLUMN respond_by          timestamptz,
        ADD COLUMN decided_at          timestamptz,
        ADD COLUMN decided_by_user_id  uuid         REFERENCES users (id),
        ADD COLUMN decision_reason     text
    `);

    await queryRunner.query(`ALTER TABLE bookings ALTER COLUMN collection DROP DEFAULT`);

    await queryRunner.query(
      `CREATE INDEX bookings_decided_by_user_idx ON bookings (decided_by_user_id)`,
    );

    // The expiry sweep's work list: requests still waiting, by deadline.
    await queryRunner.query(
      `CREATE INDEX bookings_requested_due_idx ON bookings (respond_by) WHERE status = 'requested'`,
    );

    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_status_valid`);

    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_status_valid CHECK (status IN (
        'pending_payment', 'requested', 'confirmed', 'in_stay', 'completed', 'cancelled_by_guest',
        'cancelled_by_host', 'cancelled_by_platform', 'no_show', 'disputed', 'declined', 'expired'
      ))
    `);

    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_collection_valid
        CHECK (collection IN ('platform', 'off_platform'))
    `);

    // Waiting for a payment is the guest-payment path's alone; a request and
    // its answers are a free reservation's alone.
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_collection_states CHECK (
        (status NOT IN ('requested', 'declined', 'expired') OR collection = 'off_platform')
        AND (status <> 'pending_payment' OR collection = 'platform')
      )
    `);

    // ADR-0010: the platform takes no money for a free reservation, so it
    // records none: nothing paid, nothing refunded, no payment to wait on.
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_off_platform_takes_no_money CHECK (
        collection = 'platform'
        OR (payment_state = 'not_taken' AND paid_minor = 0 AND refunded_minor = 0)
      )
    `);

    // INV-B, unchanged for the guest-payment path: confirmed only on money
    // verified for it. A free reservation is confirmed by its acceptance,
    // and carries no money for the check to be about.
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_confirmed_is_paid`);

    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_confirmed_is_paid CHECK (
        status NOT IN ('confirmed', 'in_stay', 'completed', 'no_show')
        OR (confirmed_at IS NOT NULL AND (payment_state = 'paid' OR collection = 'off_platform'))
      )
    `);

    // BOOK-045: every free reservation has a deadline, after it was made.
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_respond_by_when_off_platform CHECK (
        (collection = 'off_platform') = (respond_by IS NOT NULL)
        AND (respond_by IS NULL OR respond_by > created_at)
      )
    `);

    // BOOK-044: an answer says when; a decline says why; a request still
    // waiting has no answer.
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_decision_consistent CHECK (
        (status NOT IN ('declined', 'expired') OR decided_at IS NOT NULL)
        AND (status <> 'requested' OR (decided_at IS NULL AND decided_by_user_id IS NULL))
        AND ((decision_reason IS NOT NULL) = (status = 'declined'))
      )
    `);

    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_decision_reason_bounded
        CHECK (decision_reason IS NULL OR char_length(decision_reason) BETWEEN 1 AND 500)
    `);

    // ADR-0002, INV-A: a requested reservation holds its nights as a
    // confirmed stay does, so a single unit is never requested and
    // confirmed, or requested twice, for overlapping nights. The rebuilt
    // constraint keeps its name, so every refusal is still recognised by it.
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_no_overlap_excl`);

    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap_excl EXCLUDE USING gist (
        unit_id WITH =,
        daterange(arrival_date, departure_date, '[)') WITH &&
      ) WHERE (exclusive AND status IN ('requested', 'confirmed', 'in_stay'))
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_bookings_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a booking is never deleted' USING ERRCODE = '0A000';
        END IF;
        IF TG_OP = 'INSERT' THEN
          NEW.exclusive := (SELECT capacity = 1 FROM units WHERE id = NEW.unit_id);
          IF NEW.version <> 1 OR NOT (
               (NEW.collection = 'platform' AND NEW.status = 'pending_payment')
            OR (NEW.collection = 'off_platform' AND NEW.status = 'requested')
          ) THEN
            RAISE EXCEPTION 'a booking starts waiting for its payment or requested, at version 1'
              USING ERRCODE = '0A000';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.reference <> OLD.reference
           OR NEW.organization_id <> OLD.organization_id
           OR NEW.host_organization_id <> OLD.host_organization_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.property_id <> OLD.property_id
           OR NEW.unit_id <> OLD.unit_id OR NEW.guest_user_id <> OLD.guest_user_id
           OR NEW.hold_id <> OLD.hold_id OR NEW.quote_id <> OLD.quote_id
           OR NEW.exclusive <> OLD.exclusive OR NEW.time_zone <> OLD.time_zone
           OR NEW.currency <> OLD.currency OR NEW.created_at <> OLD.created_at
           OR NEW.collection <> OLD.collection
           OR NEW.respond_by IS DISTINCT FROM OLD.respond_by THEN
          RAISE EXCEPTION 'a booking''s parties, unit, currency, collection and deadline never change'
            USING ERRCODE = '0A000';
        END IF;
        -- BOOK-025: every change is exactly one version, so a stale write is refused.
        IF NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'a booking change is exactly one version' USING ERRCODE = '0A000';
        END IF;
        IF OLD.status IN ('completed', 'cancelled_by_guest', 'cancelled_by_host',
                          'cancelled_by_platform', 'no_show', 'declined', 'expired') THEN
          RAISE EXCEPTION 'an ended booking stays as it ended' USING ERRCODE = '0A000';
        END IF;
        -- BOOK-024, BOOK-044, BOOK-045: the only moves there are. A request is
        -- accepted, declined, lapses or is withdrawn; the listing organization
        -- answers it by declining, never by cancelling.
        IF NEW.status <> OLD.status AND NOT (
             (OLD.status = 'pending_payment' AND NEW.status IN (
                'confirmed', 'cancelled_by_guest', 'cancelled_by_host', 'cancelled_by_platform'))
          OR (OLD.status = 'requested' AND NEW.status IN (
                'confirmed', 'declined', 'expired', 'cancelled_by_guest', 'cancelled_by_platform'))
          OR (OLD.status = 'confirmed' AND NEW.status IN (
                'in_stay', 'no_show', 'cancelled_by_guest', 'cancelled_by_host', 'cancelled_by_platform'))
          OR (OLD.status = 'in_stay' AND NEW.status = 'completed')
        ) THEN
          RAISE EXCEPTION 'a booking does not move from % to %', OLD.status, NEW.status
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`ALTER TABLE booking_events DROP CONSTRAINT booking_events_type_valid`);

    await queryRunner.query(`
      ALTER TABLE booking_events ADD CONSTRAINT booking_events_type_valid CHECK (type IN (
        'created', 'confirmed', 'amended', 'cancelled', 'stay_started', 'stay_completed', 'no_show',
        'accepted', 'declined', 'expired'
      ))
    `);
  }

  /**
   * Back to the guest-payment schema. Refused by the restored constraints
   * if any free reservation exists: a booking that has carried a stay is
   * never deleted to make a rollback fit.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE booking_events DROP CONSTRAINT booking_events_type_valid`);
    await queryRunner.query(`
      ALTER TABLE booking_events ADD CONSTRAINT booking_events_type_valid CHECK (type IN (
        'created', 'confirmed', 'amended', 'cancelled', 'stay_started', 'stay_completed', 'no_show'
      ))
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_bookings_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a booking is never deleted' USING ERRCODE = '0A000';
        END IF;
        IF TG_OP = 'INSERT' THEN
          NEW.exclusive := (SELECT capacity = 1 FROM units WHERE id = NEW.unit_id);
          IF NEW.status <> 'pending_payment' OR NEW.version <> 1 THEN
            RAISE EXCEPTION 'a booking starts pending payment, at version 1' USING ERRCODE = '0A000';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.reference <> OLD.reference
           OR NEW.organization_id <> OLD.organization_id
           OR NEW.host_organization_id <> OLD.host_organization_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.property_id <> OLD.property_id
           OR NEW.unit_id <> OLD.unit_id OR NEW.guest_user_id <> OLD.guest_user_id
           OR NEW.hold_id <> OLD.hold_id OR NEW.quote_id <> OLD.quote_id
           OR NEW.exclusive <> OLD.exclusive OR NEW.time_zone <> OLD.time_zone
           OR NEW.currency <> OLD.currency OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'a booking''s parties, unit and currency never change' USING ERRCODE = '0A000';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'a booking change is exactly one version' USING ERRCODE = '0A000';
        END IF;
        IF OLD.status IN ('completed', 'cancelled_by_guest', 'cancelled_by_host',
                          'cancelled_by_platform', 'no_show') THEN
          RAISE EXCEPTION 'an ended booking stays as it ended' USING ERRCODE = '0A000';
        END IF;
        IF NEW.status <> OLD.status AND NOT (
             (OLD.status = 'pending_payment' AND NEW.status IN (
                'confirmed', 'cancelled_by_guest', 'cancelled_by_host', 'cancelled_by_platform'))
          OR (OLD.status = 'confirmed' AND NEW.status IN (
                'in_stay', 'no_show', 'cancelled_by_guest', 'cancelled_by_host', 'cancelled_by_platform'))
          OR (OLD.status = 'in_stay' AND NEW.status = 'completed')
        ) THEN
          RAISE EXCEPTION 'a booking does not move from % to %', OLD.status, NEW.status
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_no_overlap_excl`);
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap_excl EXCLUDE USING gist (
        unit_id WITH =,
        daterange(arrival_date, departure_date, '[)') WITH &&
      ) WHERE (exclusive AND status IN ('confirmed', 'in_stay'))
    `);
    await queryRunner.query(
      `ALTER TABLE bookings DROP CONSTRAINT bookings_decision_reason_bounded`,
    );
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_decision_consistent`);
    await queryRunner.query(
      `ALTER TABLE bookings DROP CONSTRAINT bookings_respond_by_when_off_platform`,
    );
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_confirmed_is_paid`);
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_confirmed_is_paid CHECK (
        status NOT IN ('confirmed', 'in_stay', 'completed', 'no_show')
        OR (payment_state = 'paid' AND confirmed_at IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `ALTER TABLE bookings DROP CONSTRAINT bookings_off_platform_takes_no_money`,
    );
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_collection_states`);
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_collection_valid`);
    await queryRunner.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_status_valid`);
    await queryRunner.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_status_valid CHECK (status IN (
        'pending_payment', 'confirmed', 'in_stay', 'completed', 'cancelled_by_guest',
        'cancelled_by_host', 'cancelled_by_platform', 'no_show', 'disputed'
      ))
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS bookings_requested_due_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS bookings_decided_by_user_idx`);
    await queryRunner.query(`
      ALTER TABLE bookings
        DROP COLUMN decision_reason,
        DROP COLUMN decided_by_user_id,
        DROP COLUMN decided_at,
        DROP COLUMN respond_by,
        DROP COLUMN collection
    `);
  }
}
