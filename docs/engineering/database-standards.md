# Database standards

The correctness of this system lives in the database. An application check is a
suggestion; a constraint is a guarantee that holds under concurrency, under a deployment
with two versions running, and under a bug.

PostgreSQL 16, with PostGIS where available.

## Migrations

**Hand-written SQL inside the migration class.** Generated migrations are a starting
point to read and rewrite, never something to trust. A generator will not write a partial
index, an exclusion constraint or a raise-on-update trigger, and those are exactly the
things that matter here. There is deliberately no `migration:generate` script.

```bash
pnpm make:migration AddBookingHolds   # scaffolds an empty migration and registers it
pnpm db:fresh                         # rebuild from scratch and prove it
pnpm db:revert && pnpm db:migrate     # prove `down` reverses `up`
```

Migrations run through the DataSource API rather than the TypeORM CLI, because the CLI
loads the data source with its own compiler instance that does not resolve this
workspace's path aliases. CI runs the revert-and-reapply cycle on every build.

```ts
export class AddBookingHolds1764700000000 implements MigrationInterface {
  name = 'AddBookingHolds1764700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE booking_holds (...)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS booking_holds`);
  }
}
```

Rules:

- **Forward-only.** A migration applied anywhere other than your own machine is never
  edited. Write another one.
- Register it in `migrations/index.ts`. The list is explicit so a file that moves fails
  loudly instead of disappearing from the run.
- Every migration has a working `down`. CI reverts and re-applies the latest one.
- Run on a fresh database **and** on a populated one before opening a pull request.
- A destructive change needs explicit authorization. Dropping a column with data in it is
  not a refactor.
- Deploy in two steps when a change is not backward compatible: add the new shape,
  migrate the data and switch the code, then remove the old shape in a later release.
  Two versions of the application run at once during a rolling deploy.

## Naming

| Object           | Convention                         | Example                        |
| ---------------- | ---------------------------------- | ------------------------------ |
| Table            | plural snake_case                  | `booking_holds`                |
| Column           | snake_case                         | `available_at`                 |
| Primary key      | `id`, uuid                         | `id uuid PRIMARY KEY`          |
| Foreign key      | `<singular>_id`                    | `unit_id`                      |
| Index            | `<table>_<columns>_idx`            | `bookings_unit_dates_idx`      |
| Unique index     | `<table>_<columns>_uniq`           | `idempotency_records_key_uniq` |
| Check constraint | `<table>_<rule>`                   | `outbox_events_status_valid`   |
| Exclusion        | `<table>_<rule>_excl`              | `bookings_no_overlap_excl`     |
| Timestamps       | `created_at`, `updated_at`, `*_at` | `delivered_at`                 |

Booleans are positive: `is_active`, not `is_not_disabled`.

## Types

| Use              | Type                                   | Why                                                 |
| ---------------- | -------------------------------------- | --------------------------------------------------- |
| Identifier       | `uuid`                                 | Not guessable, safe to expose, no cross-table clash |
| Money            | `bigint` minor units + `text` currency | Never `float`, never `money`                        |
| Instant          | `timestamptz`                          | Always UTC                                          |
| Calendar date    | `date`                                 | A stay date has no time zone                        |
| Time zone        | `text`, IANA identifier                | Stored on the property                              |
| Coordinates      | `numeric(9,6)` lat and lon             | Canonical. PostGIS geography is derived             |
| Enumerated value | `text` + a check constraint            | A new value is a migration, not a type rewrite      |
| Structured blob  | `jsonb`                                | Only where the shape is genuinely open              |
| Free text        | `text`                                 | `varchar(n)` buys nothing in PostgreSQL             |

Avoid a native `enum` type: adding a value requires `ALTER TYPE`, which does not run
inside every transaction and makes rollbacks awkward. A `text` column with a check
constraint gives the same safety and migrates cleanly.

## Constraints are the design

Put the rule where it cannot be bypassed.

**Non-overlap for a single unit** (INV-A):

```sql
ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap_excl
  EXCLUDE USING gist (
    unit_id WITH =,
    daterange(arrival_date, departure_date, '[)') WITH &&
  ) WHERE (status IN ('confirmed', 'in_stay'));
```

`btree_gist` is what allows the equality column beside the range column. The partial
`WHERE` means a cancelled booking stops blocking the dates.

**Capacity for a pooled unit** (INV-A):

```sql
ALTER TABLE availability_days
  ADD CONSTRAINT availability_days_count_in_range
  CHECK (available_count >= 0 AND available_count <= capacity);
```

The decrement is a single conditional `UPDATE ... WHERE available_count > 0`, so two
concurrent claims cannot both succeed.

**Idempotency** (PLT-014): a unique index on `(idempotency_key, endpoint, subject_id)`.
The uniqueness _is_ the mechanism, not a guard around one.

**Append-only** (ADM-005): a `BEFORE UPDATE OR DELETE` trigger that raises. The audit
trail is not editable by anyone, including the application's own connection.

Also: every foreign key has an index; every money column has a sign check where a
negative value is meaningless; every status column has a check listing its values.

## Indexes

- Index every foreign key. PostgreSQL does not do it for you, and an un-indexed foreign
  key turns a parent delete into a sequential scan.
- Composite index column order follows the query: equality columns first, then range.
- Use a partial index when queries only ever touch a slice. The outbox relay reads
  pending rows, so the index covers pending rows.
- Add an index with a query that needs it, not speculatively. Every index costs write
  throughput.
- Check a new index with `EXPLAIN (ANALYZE, BUFFERS)` against realistic data volume
  before claiming it helps.

## Transactions and concurrency

- A use-case that changes state takes an `EntityManager`, so its write, its audit entry
  and its outbox event commit together or not at all.
- Default isolation is `READ COMMITTED`.
- Use `SERIALIZABLE` where correctness depends on no other transaction interleaving, and
  retry `40001` and `40P01` with jittered backoff. `runSerializableWithRetry` does this.
- Never hold a transaction open across a network call to a third party.
- Claim work with `FOR UPDATE SKIP LOCKED` so several workers do not block each other.
- A query that writes and returns rows is wrapped in a CTE ending in a `SELECT`. A
  top-level `UPDATE ... RETURNING` comes back from the driver as `[rows, count]`, which is
  easy to iterate by accident.
- `statement_timeout` is 60 seconds and `idle_in_transaction_session_timeout` is 30. A
  statement still running after a minute is not going to end well.

## Deletion and retention

- Nothing that has carried a transaction is hard-deleted. Archive and anonymise.
- Financial records are retained for the statutory period regardless of a deletion
  request, and the retained set is documented.
- Retention is enforced by scheduled jobs whose runs are recorded with counts. A purge
  that fails silently is a compliance breach, so repeated failure is an incident.
- Raw location samples are the exception that is genuinely hard-deleted, on a 24-hour
  schedule (INV-C9).

## Geospatial

Coordinates are canonical `numeric` latitude and longitude. Where PostGIS exists, a
`geography(Point, 4326)` column and a GIST index are maintained from them, and search
takes the indexed path. Where it does not, search falls back to a bounding box plus a
great-circle distance over the numeric columns.

One interface, two implementations, chosen by a capability probe at boot, with a parity
test asserting both return the same rows for the same fixture. See ADR-0005.

## Reviewing a migration

Read every line and ask:

1. Does it run on an empty database and on a populated one?
2. Is every new foreign key indexed?
3. Is every business rule that must always hold expressed as a constraint?
4. Does `down` actually reverse it?
5. Will it lock a large table? `CREATE INDEX CONCURRENTLY` outside a transaction if so.
6. Is it backward compatible with the currently deployed code, or is it staged?
7. Does any new column holding personal data appear in the data inventory with a
   retention period?
