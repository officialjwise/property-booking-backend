# ADR-0002: Booking consistency is enforced by the database

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** BOOK-010, BOOK-011, BOOK-026, INV-A

## Context

Two guests must never be confirmed into the same unit for overlapping dates. This is the
failure that cannot be apologised away: someone arrives in a different country, at night,
to a room that is occupied.

The naive implementation checks availability and then writes. Between those two
statements another request does the same thing, and both succeed. The window is
milliseconds wide and opens reliably under exactly the load that matters: the last
available room on a popular date.

Two inventory shapes exist. A single unit is available or it is not. A pool of identical
units has an integer capacity per date.

## Options

**Application-level locking.** A mutex in process memory fails the moment a second
instance runs.

**A distributed lock in Redis.** Correct only while Redis is correct. Redlock has known
failure modes under partition and clock skew, and the platform's own rule says Redis is
never the source of truth for inventory. A lock that can be wrong is worse than no lock,
because it is trusted.

**Optimistic concurrency with a version column.** Works for a single row. Inventory is a
range across many date rows, and a version check does not express "no overlapping range".

**Database constraints.** The engine refuses the write. It holds under any application
bug, any number of instances, any deployment topology, and during a rolling deploy with
two versions running.

## Decision

Correctness lives in PostgreSQL.

**Single units** use an exclusion constraint, which needs `btree_gist` to mix the
equality column with the range column:

```sql
ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap_excl
  EXCLUDE USING gist (
    unit_id WITH =,
    daterange(arrival_date, departure_date, '[)') WITH &&
  ) WHERE (exclusive AND status IN ('requested', 'confirmed', 'in_stay'));
```

The half-open range is deliberate: a departure on the 10th does not collide with an
arrival on the 10th. The partial `WHERE` means a cancelled booking stops blocking dates.

**The `exclusive` predicate is load-bearing and was added when phase 6 implemented
this.** Without it the constraint applies to every unit, including a pooled one, and
forbids exactly the overlapping stays a ten-room unit exists to sell. A pooled unit is
bounded by the night counts below instead, which is a database constraint too, so INV-A
holds by a different mechanism rather than a weaker one.

`exclusive` is set by a trigger from the unit's capacity, never by the caller, and a
second trigger refuses any later change to it. So it cannot drift from the capacity it
describes, which is what would otherwise turn this predicate into a way to opt out of
the constraint.

Do not remove the predicate to make the constraint match an earlier draft of this ADR.
The draft was wrong.

**`requested` joined the status list on 2026-12-11** (phase 7 slice 2,
`FreeReservations1796450000000`). Under ADR-0010 a guest no longer pays to confirm. A
booking made from a hold is a free request: it keeps the hold's nights while the listing
organization decides, for up to 24 hours, then is accepted, declined or expires. A
request holds nights just as a confirmed stay does, so it belongs inside the constraint.
Before, two unpaid bookings could overlap at this layer, and only their confirmations
raced. Now the race happens at the request itself. The allocation layers already counted
a request, because its allocation is `booked`. This constraint now agrees with them.

The decision is unchanged, so the status is unchanged: correctness lives in PostgreSQL,
by this exclusion constraint for single units and by the counted decrement for pools.
This note records the predicate. The evidence is in
`docs/requirements/evidence/phase-07-payments-and-ledger.md`, slice 2:
`reservation-inventory.spec.ts` proves this layer alone, at a barrier and by forced
interleaving, on requests.

**Pooled units** use an atomic conditional decrement against a check constraint:

```sql
UPDATE availability_days
   SET available_count = available_count - 1
 WHERE unit_id = $1 AND date = $2 AND available_count > 0;
```

Zero rows affected means sold out. The check constraint
`available_count >= 0 AND available_count <= capacity` makes a negative count impossible
even if the predicate is ever wrong.

**Holds** take the same allocation in the same transaction, so a hold and a booking
compete through one mechanism rather than two.

**Expiry** is belt and braces. A reaper releases expired holds on a schedule, and the
allocation check at the next competing request also treats a lapsed hold as released. A
stalled worker cannot block inventory indefinitely. Since ADR-0010, a request past its
response deadline is ended the same way, by its own sweeper or by the next request that
wants its nights, whichever comes first.

Transactions that must not interleave run `SERIALIZABLE` and retry `40001` and `40P01`
with jittered backoff.

## Consequences

**Good.** Overselling is impossible rather than unlikely. The guarantee survives bugs,
restarts and rolling deploys. A constraint violation surfaces as a specific, retryable
`409` through the exception filter.

**Bad.** Ties the project to PostgreSQL, which ADR notes as acceptable: the alternative
databases under consideration offer no equivalent. Exclusion constraints are unfamiliar
to many engineers and need the comment they carry. `SERIALIZABLE` retries add tail
latency under contention, which is why only the paths that need it use it.

**Evidence required.** INV-A1 through INV-A7. Concurrency tests run against a real engine
in the integration suite; an in-memory substitute cannot refuse an overlapping booking
and so cannot prove anything.
