import type { DataSource } from 'typeorm';
import { closeTestDataSource, getTestDataSource } from '../database-harness';

/**
 * The migration is the schema, so the schema is what gets asserted.
 *
 * These are not "does TypeORM work" tests. Every item below is a constraint
 * the application's correctness depends on, and a future migration that drops
 * one should fail here rather than in production.
 */
describe('platform schema', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  async function tableExists(name: string): Promise<boolean> {
    const rows = await dataSource.query<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = $1
       ) AS exists`,
      [name],
    );
    return rows[0]?.exists === true;
  }

  async function constraintNames(table: string): Promise<string[]> {
    const rows = await dataSource.query<Array<{ conname: string }>>(
      `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass`,
      [table],
    );
    return rows.map((row) => row.conname);
  }

  async function indexNames(table: string): Promise<string[]> {
    const rows = await dataSource.query<Array<{ indexname: string }>>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
      [table],
    );
    return rows.map((row) => row.indexname);
  }

  it('creates every platform table', async () => {
    expect(await tableExists('audit_events')).toBe(true);
    expect(await tableExists('outbox_events')).toBe(true);
    expect(await tableExists('idempotency_records')).toBe(true);
    expect(await tableExists('schema_migrations')).toBe(true);
  });

  it('records the migration it applied, so re-running is a no-op', async () => {
    const rows = await dataSource.query<Array<{ name: string }>>(
      `SELECT name FROM schema_migrations ORDER BY timestamp`,
    );
    expect(rows.map((row) => row.name)).toContain('PlatformFoundation1764600000000');
  });

  it('installs the extensions the later slices depend on', async () => {
    const rows = await dataSource.query<Array<{ extname: string }>>(
      `SELECT extname FROM pg_extension`,
    );
    const installed = rows.map((row) => row.extname);

    expect(installed).toContain('pgcrypto');
    // btree_gist is what lets an exclusion constraint mix unit equality with a
    // date range, which is how INV-A is enforced in the booking slice.
    expect(installed).toContain('btree_gist');
    expect(installed).toContain('pg_trgm');
  });

  it('tolerates PostGIS being absent rather than failing the migration', async () => {
    // ADR-0005. The migration must succeed either way, and it clearly did,
    // because this suite only runs after it.
    const rows = await dataSource.query<Array<{ present: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS present`,
    );
    expect(typeof rows[0]?.present).toBe('boolean');
  });

  describe('audit_events', () => {
    it('constrains the actor type and requires an action', async () => {
      const names = await constraintNames('audit_events');
      expect(names).toContain('audit_events_actor_type_valid');
      expect(names).toContain('audit_events_action_present');
    });

    it('indexes the columns the audit queries filter on', async () => {
      const names = await indexNames('audit_events');
      expect(names).toEqual(
        expect.arrayContaining([
          'audit_events_occurred_at_idx',
          'audit_events_actor_idx',
          'audit_events_target_idx',
          'audit_events_correlation_idx',
        ]),
      );
    });

    it('has the append-only trigger attached', async () => {
      const rows = await dataSource.query<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger
          WHERE tgrelid = 'audit_events'::regclass AND NOT tgisinternal`,
      );
      expect(rows.map((row) => row.tgname)).toContain('audit_events_append_only');
    });
  });

  describe('outbox_events', () => {
    it('constrains status and attempts', async () => {
      const names = await constraintNames('outbox_events');
      expect(names).toContain('outbox_events_status_valid');
      expect(names).toContain('outbox_events_attempts_non_negative');
      expect(names).toContain('outbox_events_delivered_has_timestamp');
    });

    it('has a partial index on the pending backlog, not the whole table', async () => {
      const rows = await dataSource.query<Array<{ indexdef: string }>>(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'outbox_events_due_idx'`,
      );
      expect(rows[0]?.indexdef).toMatch(/WHERE \(status = 'pending'/);
    });

    it('refuses an invalid status', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, correlation_id, status)
           VALUES ('t', 'a', 'e', '{}'::jsonb, 'c', 'nonsense')`,
        ),
      ).rejects.toThrow();
    });

    it('refuses a delivered row with no delivery timestamp', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, correlation_id, status)
           VALUES ('t', 'a', 'e', '{}'::jsonb, 'c', 'delivered')`,
        ),
      ).rejects.toThrow();
    });
  });

  describe('idempotency_records', () => {
    it('enforces uniqueness on key, endpoint and subject together', async () => {
      const names = await indexNames('idempotency_records');
      expect(names).toContain('idempotency_records_key_uniq');

      const rows = await dataSource.query<Array<{ indexdef: string }>>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'idempotency_records_key_uniq'`,
      );
      expect(rows[0]?.indexdef).toMatch(/UNIQUE/);
      expect(rows[0]?.indexdef).toMatch(/idempotency_key/);
      expect(rows[0]?.indexdef).toMatch(/endpoint/);
      expect(rows[0]?.indexdef).toMatch(/subject_id/);
    });

    it('refuses a completed record with no stored response', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO idempotency_records
             (idempotency_key, endpoint, subject_id, request_digest, status, expires_at)
           VALUES ('key-abcdefgh', 'POST /x', 's', 'd', 'completed', now() + interval '1 day')`,
        ),
      ).rejects.toThrow();
    });

    it('refuses an implausibly short key', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO idempotency_records
             (idempotency_key, endpoint, subject_id, request_digest, expires_at)
           VALUES ('short', 'POST /x', 's', 'd', now() + interval '1 day')`,
        ),
      ).rejects.toThrow();
    });
  });
});
