import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Platform foundation.
 *
 * Three tables that every later slice depends on, plus the extensions and the
 * append-only guard. Written as explicit SQL rather than generated, because
 * the correctness of this project lives in constraints and a generated
 * migration will not write a partial index or a raise-on-update trigger.
 *
 * Satisfies PLT-001 to PLT-014 and DAT-002.
 */
export class PlatformFoundation1764600000000 implements MigrationInterface {
  name = 'PlatformFoundation1764600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------- extensions */

    // Required. gen_random_uuid() is core in PostgreSQL 13+, pgcrypto is kept
    // for digest() used by the idempotency request fingerprint.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

    // btree_gist lets an exclusion constraint mix an equality column with a
    // range column, which is exactly what "this unit, these dates" needs when
    // the booking slice lands. Required, not optional.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "btree_gist"`);

    // Trigram index support for listing text search.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pg_trgm"`);

    // PostGIS is optional by design: see ADR-0005. Where the extension is
    // absent the application falls back to a bounding box plus great-circle
    // query over the canonical numeric coordinates, and a parity test proves
    // the two agree. Failing to install it must not fail the migration.
    await queryRunner.query(`
      DO $$
      BEGIN
        CREATE EXTENSION IF NOT EXISTS postgis;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'PostGIS unavailable, geo falls back to the numeric path: %', SQLERRM;
      END
      $$;
    `);

    /* --------------------------------------------- append-only enforcement */

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_forbid_mutation() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Table % is append-only, % is not permitted', TG_TABLE_NAME, TG_OP
          USING ERRCODE = '0A000';
      END;
      $$;
    `);

    /* ------------------------------------------------------- audit_events */

    await queryRunner.query(`
      CREATE TABLE audit_events (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        occurred_at      timestamptz NOT NULL DEFAULT now(),
        action           text        NOT NULL,
        actor_type       text        NOT NULL,
        actor_id         uuid        NULL,
        actor_role       text        NULL,
        organization_id  uuid        NULL,
        impersonator_id  uuid        NULL,
        target_type      text        NOT NULL,
        target_id        text        NOT NULL,
        reason           text        NULL,
        correlation_id   text        NOT NULL,
        source_ip        inet        NULL,
        metadata         jsonb       NOT NULL DEFAULT '{}'::jsonb,
        CONSTRAINT audit_events_action_present CHECK (length(btrim(action)) > 0),
        CONSTRAINT audit_events_actor_type_valid
          CHECK (actor_type IN ('user', 'partner', 'system', 'support'))
      );
    `);

    await queryRunner.query(
      `CREATE INDEX audit_events_occurred_at_idx ON audit_events (occurred_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_actor_idx ON audit_events (actor_id, occurred_at DESC)
       WHERE actor_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_target_idx ON audit_events (target_type, target_id, occurred_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_organization_idx ON audit_events (organization_id, occurred_at DESC)
       WHERE organization_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_correlation_idx ON audit_events (correlation_id)`,
    );
    await queryRunner.query(`CREATE INDEX audit_events_action_idx ON audit_events (action)`);

    // ADM-005: the audit trail is not editable by anyone, including an
    // administrator and including the application's own connection.
    await queryRunner.query(`
      CREATE TRIGGER audit_events_append_only
        BEFORE UPDATE OR DELETE ON audit_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
    `);

    /* ------------------------------------------------------ outbox_events */

    await queryRunner.query(`
      CREATE TABLE outbox_events (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        aggregate_type  text        NOT NULL,
        aggregate_id    text        NOT NULL,
        event_type      text        NOT NULL,
        event_version   integer     NOT NULL DEFAULT 1,
        payload         jsonb       NOT NULL,
        correlation_id  text        NOT NULL,
        status          text        NOT NULL DEFAULT 'pending',
        attempts        integer     NOT NULL DEFAULT 0,
        available_at    timestamptz NOT NULL DEFAULT now(),
        created_at      timestamptz NOT NULL DEFAULT now(),
        delivered_at    timestamptz NULL,
        last_error      text        NULL,
        CONSTRAINT outbox_events_status_valid
          CHECK (status IN ('pending', 'delivered', 'dead')),
        CONSTRAINT outbox_events_attempts_non_negative CHECK (attempts >= 0),
        CONSTRAINT outbox_events_delivered_has_timestamp
          CHECK (status <> 'delivered' OR delivered_at IS NOT NULL)
      );
    `);

    // The relay only ever reads pending rows that are due. A partial index
    // keeps that scan proportional to the backlog, not to history.
    await queryRunner.query(`
      CREATE INDEX outbox_events_due_idx ON outbox_events (available_at, id)
      WHERE status = 'pending';
    `);
    await queryRunner.query(
      `CREATE INDEX outbox_events_aggregate_idx ON outbox_events (aggregate_type, aggregate_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX outbox_events_dead_idx ON outbox_events (created_at DESC) WHERE status = 'dead'`,
    );

    /* ------------------------------------------------ idempotency_records */

    await queryRunner.query(`
      CREATE TABLE idempotency_records (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        idempotency_key  text        NOT NULL,
        endpoint         text        NOT NULL,
        subject_id       text        NOT NULL,
        request_digest   text        NOT NULL,
        status           text        NOT NULL DEFAULT 'in_progress',
        response_status  integer     NULL,
        response_body    jsonb       NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        completed_at     timestamptz NULL,
        expires_at       timestamptz NOT NULL,
        CONSTRAINT idempotency_records_status_valid
          CHECK (status IN ('in_progress', 'completed')),
        CONSTRAINT idempotency_records_completed_has_response
          CHECK (status <> 'completed' OR (response_status IS NOT NULL AND completed_at IS NOT NULL)),
        CONSTRAINT idempotency_records_key_length CHECK (length(idempotency_key) BETWEEN 8 AND 255)
      );
    `);

    // PLT-014. The uniqueness is the mechanism: two concurrent requests with
    // the same key race to insert, exactly one wins, and the loser is told the
    // original is in progress. Scoped by subject so one caller's key cannot
    // collide with or replay another's.
    await queryRunner.query(`
      CREATE UNIQUE INDEX idempotency_records_key_uniq
      ON idempotency_records (idempotency_key, endpoint, subject_id);
    `);
    await queryRunner.query(
      `CREATE INDEX idempotency_records_expiry_idx ON idempotency_records (expires_at)`,
    );

    /* ------------------------------------------------------------ comments */

    await queryRunner.query(`
      COMMENT ON TABLE audit_events IS
        'Append-only record of every privileged and security-relevant action. ADM-004, PLT-001.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE outbox_events IS
        'Transactional outbox. Written in the same transaction as the state change it describes. PLT-006.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE idempotency_records IS
        'Request de-duplication for money and inventory mutations. PLT-013.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS idempotency_records`);
    await queryRunner.query(`DROP TABLE IF EXISTS outbox_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS audit_events`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_forbid_mutation()`);
    // Extensions are left in place: they are shared with anything else in the
    // database and dropping them is not this migration's business.
  }
}
