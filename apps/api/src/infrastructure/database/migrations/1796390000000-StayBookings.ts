import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quotes, holds, inventory allocations, bookings, and the payment records the
 * sandbox provider writes. Satisfies: BOOK-001 to BOOK-042, RATE-020,
 * RATE-031, INV-A1 to INV-A7.
 *
 * The three steps keep three different promises. A quote is a price and is
 * immutable (RATE-031). A hold is inventory set aside for a few minutes, and
 * once ended it is never revived (BOOK-013). A booking is the stay, and is
 * confirmed only on a payment verified for its total.
 *
 * INV-A lives here, in three layers, each enough alone:
 *
 *  1. `inventory_allocations` is the consumption record (RATE-020). Its
 *     trigger takes one of every night from `availability_days` with the
 *     conditional decrement of ADR-0002, or refuses the row; releasing gives
 *     the nights back. No caller can allocate without consuming.
 *  2. `inventory_allocations_no_overlap`: a single unit's live allocations
 *     never overlap, held or booked.
 *  3. `bookings_no_overlap_excl`, ADR-0002's constraint: a single unit is
 *     never confirmed to two overlapping stays.
 *
 * Whether a unit is single is the database's reading of its capacity, set by
 * trigger on insert; a caller cannot opt a row out of the constraints.
 */
export class StayBookings1796390000000 implements MigrationInterface {
  name = 'StayBookings1796390000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE stay_quotes (
        id                          uuid         PRIMARY KEY,
        guest_user_id               uuid         NOT NULL REFERENCES users (id),
        listing_id                  uuid         NOT NULL REFERENCES listings (id),
        unit_id                     uuid         NOT NULL REFERENCES units (id),
        rate_plan_id                uuid         NOT NULL REFERENCES rate_plans (id),
        rate_plan_version           integer      NOT NULL,
        cancellation_policy_id      uuid         NOT NULL REFERENCES cancellation_policies (id),
        arrival_date                date         NOT NULL,
        departure_date              date         NOT NULL,
        guests                      smallint     NOT NULL,
        currency                    text         NOT NULL,
        total_minor                 bigint       NOT NULL,
        snapshot                    jsonb        NOT NULL,
        created_at                  timestamptz  NOT NULL,
        expires_at                  timestamptz  NOT NULL,
        CONSTRAINT stay_quotes_stay_valid
          CHECK (departure_date > arrival_date AND departure_date - arrival_date <= 365),
        CONSTRAINT stay_quotes_guests_positive CHECK (guests BETWEEN 1 AND 100),
        CONSTRAINT stay_quotes_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT stay_quotes_total_bounded CHECK (total_minor BETWEEN 0 AND 9000000000000000),
        CONSTRAINT stay_quotes_expiry_after_creation CHECK (expires_at > created_at),
        -- RATE-031: the snapshot states the total the row does, in the row's currency.
        CONSTRAINT stay_quotes_snapshot_agrees CHECK (
          jsonb_typeof(snapshot) = 'object'
          AND (snapshot #>> '{total,amountMinor}')::bigint = total_minor
          AND snapshot #>> '{total,currency}' = currency
          AND snapshot ->> 'arrival' = arrival_date::text
          AND snapshot ->> 'departure' = departure_date::text
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX stay_quotes_guest_idx ON stay_quotes (guest_user_id, created_at)`,
    );

    await queryRunner.query(`CREATE INDEX stay_quotes_listing_idx ON stay_quotes (listing_id)`);

    await queryRunner.query(`CREATE INDEX stay_quotes_unit_idx ON stay_quotes (unit_id)`);

    await queryRunner.query(`CREATE INDEX stay_quotes_rate_plan_idx ON stay_quotes (rate_plan_id)`);

    await queryRunner.query(
      `CREATE INDEX stay_quotes_policy_idx ON stay_quotes (cancellation_policy_id)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER stay_quotes_immutable BEFORE UPDATE OR DELETE ON stay_quotes
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE stay_holds (
        id              uuid         PRIMARY KEY,
        quote_id        uuid         NOT NULL REFERENCES stay_quotes (id),
        guest_user_id   uuid         NOT NULL REFERENCES users (id),
        listing_id      uuid         NOT NULL REFERENCES listings (id),
        unit_id         uuid         NOT NULL REFERENCES units (id),
        arrival_date    date         NOT NULL,
        departure_date  date         NOT NULL,
        status          text         NOT NULL,
        created_at      timestamptz  NOT NULL,
        expires_at      timestamptz  NOT NULL,
        ended_at        timestamptz,
        -- A quote is held once. Another hold needs another quote.
        CONSTRAINT stay_holds_one_per_quote UNIQUE (quote_id),
        CONSTRAINT stay_holds_status_valid
          CHECK (status IN ('active', 'converted', 'released', 'expired')),
        CONSTRAINT stay_holds_ended_when_not_active CHECK ((status = 'active') = (ended_at IS NULL)),
        CONSTRAINT stay_holds_stay_valid CHECK (departure_date > arrival_date),
        CONSTRAINT stay_holds_expiry_after_creation CHECK (expires_at > created_at)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX stay_holds_guest_active_idx ON stay_holds (guest_user_id) WHERE status = 'active'`,
    );

    await queryRunner.query(
      `CREATE INDEX stay_holds_guest_idx ON stay_holds (guest_user_id, created_at)`,
    );

    await queryRunner.query(`CREATE INDEX stay_holds_listing_idx ON stay_holds (listing_id)`);

    await queryRunner.query(
      `CREATE INDEX stay_holds_unit_idx ON stay_holds (unit_id, status, expires_at)`,
    );

    await queryRunner.query(
      `CREATE INDEX stay_holds_due_idx ON stay_holds (expires_at) WHERE status = 'active'`,
    );

    // BOOK-013: a hold that has ended never becomes active again, and its facts never change.
    await queryRunner.query(`
      CREATE FUNCTION pmtp_stay_holds_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'a hold ends, it is never deleted' USING ERRCODE = '0A000';
        END IF;
        IF OLD.status <> 'active' THEN
          RAISE EXCEPTION 'an ended hold is never revived' USING ERRCODE = '0A000';
        END IF;
        IF NEW.id <> OLD.id OR NEW.quote_id <> OLD.quote_id OR NEW.guest_user_id <> OLD.guest_user_id
           OR NEW.listing_id <> OLD.listing_id OR NEW.unit_id <> OLD.unit_id
           OR NEW.arrival_date <> OLD.arrival_date OR NEW.departure_date <> OLD.departure_date
           OR NEW.created_at <> OLD.created_at OR NEW.expires_at <> OLD.expires_at THEN
          RAISE EXCEPTION 'a hold''s facts never change, and it is never extended' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER stay_holds_guarded BEFORE UPDATE OR DELETE ON stay_holds
        FOR EACH ROW EXECUTE FUNCTION pmtp_stay_holds_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE bookings (
        id                    uuid         PRIMARY KEY,
        reference             text         NOT NULL,
        organization_id       uuid         NOT NULL REFERENCES organizations (id),
        host_organization_id  uuid         NOT NULL REFERENCES organizations (id),
        listing_id            uuid         NOT NULL REFERENCES listings (id),
        property_id           uuid         NOT NULL REFERENCES properties (id),
        unit_id               uuid         NOT NULL REFERENCES units (id),
        guest_user_id         uuid         NOT NULL REFERENCES users (id),
        hold_id               uuid         NOT NULL REFERENCES stay_holds (id),
        quote_id              uuid         NOT NULL REFERENCES stay_quotes (id),
        status                text         NOT NULL,
        exclusive             boolean      NOT NULL,
        arrival_date          date         NOT NULL,
        departure_date        date         NOT NULL,
        guests                smallint     NOT NULL,
        time_zone             text         NOT NULL,
        currency              text         NOT NULL,
        total_minor           bigint       NOT NULL,
        paid_minor            bigint       NOT NULL,
        refunded_minor        bigint       NOT NULL,
        payment_state         text         NOT NULL,
        price_snapshot        jsonb        NOT NULL,
        listing_title         text         NOT NULL,
        confirmed_at          timestamptz,
        cancelled_at          timestamptz,
        cancelled_by          text,
        cancelled_by_user_id  uuid         REFERENCES users (id),
        cancellation_reason   text,
        cancelled_on          date,
        created_at            timestamptz  NOT NULL,
        updated_at            timestamptz  NOT NULL,
        version               integer      NOT NULL,
        CONSTRAINT bookings_reference_uniq UNIQUE (reference),
        -- BOOK-023: one booking per hold.
        CONSTRAINT bookings_one_per_hold UNIQUE (hold_id),
        -- BOOK-022: Crockford's alphabet, no I, L, O or U.
        CONSTRAINT bookings_reference_format
          CHECK (reference ~ '^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
        CONSTRAINT bookings_status_valid CHECK (status IN (
          'pending_payment', 'confirmed', 'in_stay', 'completed', 'cancelled_by_guest',
          'cancelled_by_host', 'cancelled_by_platform', 'no_show', 'disputed'
        )),
        CONSTRAINT bookings_payment_state_valid CHECK (payment_state IN (
          'awaiting_payment', 'processing', 'paid', 'failed', 'not_taken'
        )),
        CONSTRAINT bookings_stay_valid
          CHECK (departure_date > arrival_date AND departure_date - arrival_date <= 365),
        CONSTRAINT bookings_guests_positive CHECK (guests BETWEEN 1 AND 100),
        CONSTRAINT bookings_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT bookings_amounts_valid CHECK (
          total_minor BETWEEN 0 AND 9000000000000000
          AND paid_minor >= 0 AND refunded_minor >= 0 AND refunded_minor <= paid_minor
        ),
        -- INV-B: confirmed only on money verified for it.
        CONSTRAINT bookings_confirmed_is_paid CHECK (
          status NOT IN ('confirmed', 'in_stay', 'completed', 'no_show')
          OR (payment_state = 'paid' AND confirmed_at IS NOT NULL)
        ),
        CONSTRAINT bookings_cancellation_complete CHECK (
          (status IN ('cancelled_by_guest', 'cancelled_by_host', 'cancelled_by_platform')) = (
            cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancellation_reason IS NOT NULL
            AND cancelled_on IS NOT NULL
          )
        ),
        CONSTRAINT bookings_cancelled_by_valid CHECK (
          cancelled_by IS NULL OR cancelled_by IN ('guest', 'organization', 'platform', 'system')
        ),
        CONSTRAINT bookings_cancellation_reason_bounded
          CHECK (cancellation_reason IS NULL OR char_length(cancellation_reason) BETWEEN 1 AND 500),
        CONSTRAINT bookings_snapshot_agrees CHECK (
          jsonb_typeof(price_snapshot) = 'object'
          AND (price_snapshot #>> '{total,amountMinor}')::bigint = total_minor
          AND price_snapshot #>> '{total,currency}' = currency
          AND price_snapshot ->> 'arrival' = arrival_date::text
          AND price_snapshot ->> 'departure' = departure_date::text
        ),
        CONSTRAINT bookings_version_positive CHECK (version >= 1),
        -- ADR-0002, INV-A: a single unit is never confirmed to two overlapping
        -- stays. The half-open range lets a departure and an arrival share a
        -- date; the predicate stops a cancelled or ended booking blocking dates.
        -- exclusive is set by the database from the unit (capacity 1), never by
        -- the caller: a pool's bookings overlap by design and are bounded by
        -- availability_days instead.
        CONSTRAINT bookings_no_overlap_excl EXCLUDE USING gist (
          unit_id WITH =,
          daterange(arrival_date, departure_date, '[)') WITH &&
        ) WHERE (exclusive AND status IN ('confirmed', 'in_stay'))
      )
    `);

    await queryRunner.query(
      `CREATE INDEX bookings_organization_idx ON bookings (organization_id, created_at, id)`,
    );

    await queryRunner.query(
      `CREATE INDEX bookings_host_organization_idx ON bookings (host_organization_id, created_at, id)`,
    );

    await queryRunner.query(`CREATE INDEX bookings_listing_idx ON bookings (listing_id)`);

    await queryRunner.query(`CREATE INDEX bookings_property_idx ON bookings (property_id)`);

    await queryRunner.query(`CREATE INDEX bookings_unit_idx ON bookings (unit_id, arrival_date)`);

    await queryRunner.query(
      `CREATE INDEX bookings_guest_idx ON bookings (guest_user_id, created_at, id)`,
    );

    await queryRunner.query(`CREATE INDEX bookings_quote_idx ON bookings (quote_id)`);

    await queryRunner.query(
      `CREATE INDEX bookings_cancelled_by_user_idx ON bookings (cancelled_by_user_id)`,
    );

    await queryRunner.query(`
      CREATE FUNCTION pmtp_bookings_guard() RETURNS trigger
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
        -- BOOK-025: every change is exactly one version, so a stale write is refused.
        IF NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'a booking change is exactly one version' USING ERRCODE = '0A000';
        END IF;
        IF OLD.status IN ('completed', 'cancelled_by_guest', 'cancelled_by_host',
                          'cancelled_by_platform', 'no_show') THEN
          RAISE EXCEPTION 'an ended booking stays as it ended' USING ERRCODE = '0A000';
        END IF;
        -- BOOK-024: the only moves there are.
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

    await queryRunner.query(`
      CREATE TRIGGER bookings_guarded BEFORE INSERT OR UPDATE OR DELETE ON bookings
        FOR EACH ROW EXECUTE FUNCTION pmtp_bookings_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE inventory_allocations (
        id                 uuid         PRIMARY KEY,
        unit_id            uuid         NOT NULL REFERENCES units (id),
        stay               daterange    NOT NULL,
        exclusive          boolean      NOT NULL,
        status             text         NOT NULL,
        hold_id            uuid         REFERENCES stay_holds (id),
        booking_id         uuid         REFERENCES bookings (id),
        channel_reference  text,
        created_at         timestamptz  NOT NULL,
        released_at        timestamptz,
        CONSTRAINT inventory_allocations_status_valid CHECK (status IN ('held', 'booked', 'released')),
        CONSTRAINT inventory_allocations_stay_bounded CHECK (
          NOT isempty(stay) AND NOT lower_inf(stay) AND NOT upper_inf(stay)
          AND lower_inc(stay) AND NOT upper_inc(stay) AND upper(stay) - lower(stay) <= 365
        ),
        CONSTRAINT inventory_allocations_one_source CHECK (
          (hold_id IS NOT NULL) <> (channel_reference IS NOT NULL)
        ),
        CONSTRAINT inventory_allocations_channel_reference_bounded
          CHECK (channel_reference IS NULL OR char_length(channel_reference) BETWEEN 1 AND 200),
        CONSTRAINT inventory_allocations_booked_names_booking
          CHECK (status <> 'booked' OR booking_id IS NOT NULL OR channel_reference IS NOT NULL),
        CONSTRAINT inventory_allocations_released_when CHECK ((status = 'released') = (released_at IS NOT NULL)),
        CONSTRAINT inventory_allocations_one_per_hold UNIQUE (hold_id),
        CONSTRAINT inventory_allocations_one_per_channel_booking UNIQUE (channel_reference),
        -- INV-A, ADR-0002: what a single unit has given to one stay, it gives to
        -- no other, whether held or booked. exclusive is the database's reading
        -- of the unit's capacity, never the caller's.
        CONSTRAINT inventory_allocations_no_overlap EXCLUDE USING gist (
          unit_id WITH =,
          stay WITH &&
        ) WHERE (exclusive AND status <> 'released')
      )
    `);

    await queryRunner.query(
      `CREATE INDEX inventory_allocations_unit_idx ON inventory_allocations (unit_id, status)`,
    );

    await queryRunner.query(
      `CREATE INDEX inventory_allocations_booking_idx ON inventory_allocations (booking_id)`,
    );

    // RATE-020: an allocation row is the consumption record, and the count on
    // availability_days moves with it here, in the database, whoever writes
    // the row: a hold, a booking, an amendment or a channel. Allocating takes one
    // of every night or none (the conditional decrement of ADR-0002); releasing
    // gives every night back; moving a stay takes the new nights before giving
    // back the old (BOOK-030); a released allocation is never revived (BOOK-013).
    await queryRunner.query(`
      CREATE FUNCTION pmtp_inventory_allocations_guard() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        wanted  date[];
        given   date[];
        taken   integer;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'an allocation is released, never deleted' USING ERRCODE = '0A000';
        END IF;
        IF TG_OP = 'INSERT' THEN
          NEW.exclusive := (SELECT capacity = 1 FROM units WHERE id = NEW.unit_id);
          IF NEW.status = 'released' THEN
            RAISE EXCEPTION 'an allocation starts held or booked' USING ERRCODE = '0A000';
          END IF;
          wanted := ARRAY(SELECT generate_series(lower(NEW.stay), upper(NEW.stay) - 1, interval '1 day')::date);
        ELSE
          IF OLD.status = 'released' THEN
            RAISE EXCEPTION 'a released allocation is never revived' USING ERRCODE = '0A000';
          END IF;
          IF NEW.id <> OLD.id OR NEW.unit_id <> OLD.unit_id OR NEW.exclusive <> OLD.exclusive
             OR NEW.hold_id IS DISTINCT FROM OLD.hold_id
             OR NEW.channel_reference IS DISTINCT FROM OLD.channel_reference
             OR NEW.created_at <> OLD.created_at
             OR (OLD.booking_id IS NOT NULL AND NEW.booking_id IS DISTINCT FROM OLD.booking_id) THEN
            RAISE EXCEPTION 'an allocation''s unit and source never change' USING ERRCODE = '0A000';
          END IF;
          IF OLD.status = 'booked' AND NEW.status = 'held' THEN
            RAISE EXCEPTION 'a booked allocation is never held again' USING ERRCODE = '0A000';
          END IF;
          IF NEW.status = 'released' THEN
            IF NEW.stay <> OLD.stay THEN
              RAISE EXCEPTION 'a stay is moved or released, not both' USING ERRCODE = '0A000';
            END IF;
            UPDATE availability_days SET available_count = available_count + 1
             WHERE unit_id = OLD.unit_id AND date >= lower(OLD.stay) AND date < upper(OLD.stay);
            RETURN NEW;
          END IF;
          IF NEW.stay = OLD.stay THEN
            RETURN NEW;
          END IF;
          wanted := ARRAY(
            SELECT d::date FROM generate_series(lower(NEW.stay), upper(NEW.stay) - 1, interval '1 day') AS d
            WHERE NOT (d::date <@ OLD.stay)
          );
          given := ARRAY(
            SELECT d::date FROM generate_series(lower(OLD.stay), upper(OLD.stay) - 1, interval '1 day') AS d
            WHERE NOT (d::date <@ NEW.stay)
          );
        END IF;

        IF cardinality(wanted) > 0 THEN
          UPDATE availability_days SET available_count = available_count - 1
           WHERE unit_id = NEW.unit_id AND date = ANY (wanted) AND NOT closed AND available_count > 0;
          GET DIAGNOSTICS taken = ROW_COUNT;
          IF taken <> cardinality(wanted) THEN
            RAISE EXCEPTION 'the unit has nothing left to give for every night asked for'
              USING ERRCODE = '23P01', CONSTRAINT = 'inventory_allocations_within_availability';
          END IF;
        END IF;
        IF cardinality(given) > 0 THEN
          UPDATE availability_days SET available_count = available_count + 1
           WHERE unit_id = OLD.unit_id AND date = ANY (given);
        END IF;
        RETURN NEW;
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER inventory_allocations_guarded BEFORE INSERT OR UPDATE OR DELETE ON inventory_allocations
        FOR EACH ROW EXECUTE FUNCTION pmtp_inventory_allocations_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE booking_events (
        id               uuid         PRIMARY KEY,
        booking_id       uuid         NOT NULL REFERENCES bookings (id),
        booking_version  integer      NOT NULL,
        type             text         NOT NULL,
        from_status      text,
        to_status        text         NOT NULL,
        actor            text         NOT NULL,
        actor_user_id    uuid         REFERENCES users (id),
        reason           text         NOT NULL,
        details          jsonb        NOT NULL,
        occurred_at      timestamptz  NOT NULL,
        -- BOOK-025: one event per version: two writers of one version cannot both land.
        CONSTRAINT booking_events_one_per_version UNIQUE (booking_id, booking_version),
        CONSTRAINT booking_events_type_valid CHECK (type IN (
          'created', 'confirmed', 'amended', 'cancelled', 'stay_started', 'stay_completed', 'no_show'
        )),
        CONSTRAINT booking_events_actor_valid CHECK (actor IN (
          'guest', 'organization', 'platform', 'system', 'payment_provider'
        )),
        CONSTRAINT booking_events_reason_bounded CHECK (char_length(reason) BETWEEN 1 AND 500)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX booking_events_actor_user_idx ON booking_events (actor_user_id)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER booking_events_append_only BEFORE UPDATE OR DELETE ON booking_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE payment_intents (
        id                  uuid         PRIMARY KEY,
        booking_id          uuid         NOT NULL REFERENCES bookings (id),
        provider            text         NOT NULL,
        provider_reference  text         NOT NULL,
        amount_minor        bigint       NOT NULL,
        currency            text         NOT NULL,
        status              text         NOT NULL,
        created_at          timestamptz  NOT NULL,
        updated_at          timestamptz  NOT NULL,
        CONSTRAINT payment_intents_reference_uniq UNIQUE (provider, provider_reference),
        CONSTRAINT payment_intents_one_per_booking UNIQUE (booking_id),
        CONSTRAINT payment_intents_status_valid CHECK (status IN (
          'created', 'processing', 'requires_action', 'succeeded', 'failed', 'expired'
        )),
        CONSTRAINT payment_intents_amount_positive CHECK (amount_minor > 0),
        CONSTRAINT payment_intents_currency_format CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE payment_events (
        id                 uuid         PRIMARY KEY,
        provider           text         NOT NULL,
        provider_event_id  text         NOT NULL,
        type               text         NOT NULL,
        provider_reference text         NOT NULL,
        amount_minor       bigint       NOT NULL,
        currency           text         NOT NULL,
        occurred_at        timestamptz  NOT NULL,
        received_at        timestamptz  NOT NULL,
        booking_id         uuid         REFERENCES bookings (id),
        outcome            text         NOT NULL,
        -- A delivery repeated is the same event: it has one effect.
        CONSTRAINT payment_events_once UNIQUE (provider, provider_event_id),
        CONSTRAINT payment_events_type_valid
          CHECK (type IN ('payment.processing', 'payment.succeeded', 'payment.failed')),
        CONSTRAINT payment_events_outcome_valid CHECK (outcome IN (
          'confirmed', 'recorded', 'reconciliation', 'ignored'
        ))
      )
    `);

    await queryRunner.query(
      `CREATE INDEX payment_events_booking_idx ON payment_events (booking_id)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE refunds (
        id                uuid         PRIMARY KEY,
        booking_id        uuid         NOT NULL REFERENCES bookings (id),
        booking_event_id  uuid         NOT NULL REFERENCES booking_events (id),
        amount_minor      bigint       NOT NULL,
        currency          text         NOT NULL,
        status            text         NOT NULL,
        created_at        timestamptz  NOT NULL,
        -- One refund for one cancellation or amendment, however often it is retried.
        CONSTRAINT refunds_one_per_event UNIQUE (booking_event_id),
        CONSTRAINT refunds_amount_positive CHECK (amount_minor > 0),
        CONSTRAINT refunds_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT refunds_status_valid CHECK (status IN (
          'requested', 'processing', 'settled', 'failed', 'manual_settlement_required'
        ))
      )
    `);

    await queryRunner.query(`CREATE INDEX refunds_booking_idx ON refunds (booking_id)`);

    await queryRunner.query(`
      CREATE TABLE reconciliation_items (
        id                uuid         PRIMARY KEY,
        reason            text         NOT NULL,
        booking_id        uuid         REFERENCES bookings (id),
        hold_id           uuid         REFERENCES stay_holds (id),
        payment_event_id  uuid         REFERENCES payment_events (id),
        amount_minor      bigint,
        currency          text,
        note              text         NOT NULL,
        created_at        timestamptz  NOT NULL,
        CONSTRAINT reconciliation_items_reason_valid CHECK (reason IN (
          'payment_after_hold_ended', 'restriction_failed_at_confirmation', 'amount_mismatch',
          'payment_for_ended_booking', 'cancelled_with_uncertain_payment'
        )),
        CONSTRAINT reconciliation_items_amount_complete
          CHECK ((amount_minor IS NULL) = (currency IS NULL)),
        CONSTRAINT reconciliation_items_note_bounded CHECK (char_length(note) BETWEEN 1 AND 500)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX reconciliation_items_created_idx ON reconciliation_items (created_at, id)`,
    );

    await queryRunner.query(
      `CREATE INDEX reconciliation_items_booking_idx ON reconciliation_items (booking_id)`,
    );

    await queryRunner.query(
      `CREATE INDEX reconciliation_items_hold_idx ON reconciliation_items (hold_id)`,
    );

    await queryRunner.query(
      `CREATE INDEX reconciliation_items_payment_event_idx ON reconciliation_items (payment_event_id)`,
    );

    await queryRunner.query(`
      CREATE TRIGGER reconciliation_items_append_only BEFORE UPDATE OR DELETE ON reconciliation_items
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS reconciliation_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS refunds`);
    await queryRunner.query(`DROP TABLE IF EXISTS payment_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS payment_intents`);
    await queryRunner.query(`DROP TABLE IF EXISTS booking_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS inventory_allocations`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_inventory_allocations_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS bookings`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_bookings_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS stay_holds`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_stay_holds_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS stay_quotes`);
  }
}
